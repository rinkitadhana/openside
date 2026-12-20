/**
 * Editor export: renders an Edit to one MP4 on the export worker.
 *
 * HOW
 * 1. The shared render plan (editor-shared/timeline.ts) turns the edit into
 *    "pieces": kept stretches of the take whose layout doesn't change, in
 *    whole frames, each with its tile rectangles from the same layout code the
 *    browser preview draws with - so the export matches the preview.
 * 2. Pieces are grouped into chunks (<= ~60 s, <= 30 pieces). Each chunk is one
 *    ffmpeg run that seeks every input it needs, cuts + scales + places each
 *    tile, and encodes H.264 with identical settings. Small graphs stay fast
 *    and reliable (huge single filter graphs fall over), and chunks run in
 *    parallel.
 * 3. Audio is built once for the whole video, sample-exact: each track is
 *    decoded to raw PCM in Node, only the kept samples are written (silence
 *    where a speaker hadn't joined yet), then the tracks are mixed and
 *    loudness-normalized in one ffmpeg pass. No clicks at chunk joins, and
 *    video and audio cut at the same frame-aligned instants so they can't
 *    drift apart.
 * 4. The chunks are joined with a stream copy and muxed with the audio.
 *
 * Inputs are read straight from R2 over presigned URLs (ffmpeg seeks with
 * range requests), so a 4K master is never copied to local disk.
 */

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { prisma } from "../db/index.ts";
import {
	CAPTION_MAX_CHARS,
	type CaptionCue,
	buildCaptionCues,
	correctedWord,
	placeCaptionWords,
} from "../editor-shared/captions.ts";
import {
	NO_AUDIBLE_EXPORT_AUDIO,
	hasRetainedTrackAudio,
	isAudibleTrack,
} from "../editor-shared/exportAudio.ts";
import {
	type AudioExportFormat,
	EXPORT_CONTENT_TYPE,
} from "../editor-shared/exportFormats.ts";
import {
	layerAnchor,
	layerBox,
	layerFontSize,
} from "../editor-shared/layers.ts";
import { type Tile, fitRect, unitScale } from "../editor-shared/layout.ts";
import { ASPECT_SIZE } from "../editor-shared/layout.ts";
import {
	type RenderPiece,
	type RenderPlan,
	buildRenderPlan,
	frameToMs,
	planTimeMapper,
} from "../editor-shared/timeline.ts";
import type { EditLayer, EditState } from "../editor-shared/types.ts";
import { buildAss } from "../lib/captions-ass.ts";
import { ffmpegPath, withThreadLimit } from "../lib/ffmpeg-path.ts";
import { runFfmpeg } from "../lib/ffmpeg-run.ts";
import { evenDim, probeMedia } from "../lib/video-geometry.ts";
import { escapeFilterPath, watermarkFontPath } from "../lib/watermark-font.ts";
import { editorAssetKey } from "./editor-assets-service.ts";
import {
	type TrackSource,
	loadTakeSources,
	parseEditState,
} from "./editor-service.ts";
import {
	deleteObjects,
	downloadObjectToFile,
	presignGet,
	putFileObject,
} from "./storage-service.ts";
import { loadTakeWords } from "./transcription-service.ts";

const CHUNK_MAX_SECONDS = 60;
/** Each tile of each piece opens its own input (see renderChunk), so this also
 *  bounds how many files one ffmpeg run opens. */
const CHUNK_MAX_PIECES = 12;
/** A jump in the take longer than this starts a new chunk, so a chunk never
 *  decodes minutes of cut-away footage just to skip it. */
const CHUNK_MAX_GAP_SECONDS = 5;
const CHUNK_CONCURRENCY = Math.max(
	1,
	Number(process.env.EXPORT_CHUNK_CONCURRENCY) || 2,
);
const SAMPLE_RATE = 48000;
const URL_TTL_SECONDS = 12 * 60 * 60;
const CHUNK_TIMEOUT_MS = 60 * 60 * 1000;
const MUX_TIMEOUT_MS = 60 * 60 * 1000;
/** Rendering progress share of the whole export (audio + mux get the rest). */
const VIDEO_SHARE = 0.85;
const AUDIO_SHARE = 0.1;

const CRF: Record<number, number> = { 720: 22, 1080: 21, 2160: 20 };

const HTTP_INPUT_FLAGS = [
	"-reconnect",
	"1",
	"-reconnect_on_network_error",
	"1",
	"-reconnect_delay_max",
	"5",
];

interface Input {
	track: TrackSource;
	url: string;
	/** Where to read audio from (see TrackSource.audioKey). */
	audioUrl: string;
	/** Source video size (probed). */
	width: number;
	height: number;
}

interface Chunk {
	pieces: RenderPiece[];
	frames: number;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function renderExport(
	exportId: string,
	{ finalAttempt = true }: { finalAttempt?: boolean } = {},
): Promise<void> {
	const row = await prisma.editExport.findUnique({
		where: { id: exportId },
		select: {
			id: true,
			status: true,
			format: true,
			quality: true,
			normalizeAudio: true,
			watermark: true,
			state: true,
			edit: { select: { id: true, recordingSessionId: true, state: true } },
		},
	});
	if (!row || row.status === "READY" || row.status === "CANCELED") return;

	// Claim it, unless it was canceled in the meantime.
	const claimed = await prisma.editExport.updateMany({
		where: {
			id: exportId,
			OR: [
				{ status: { in: ["QUEUED", "RENDERING"] } },
				{ status: "FAILED", startedAt: { not: null } },
			],
		},
		data: {
			status: "RENDERING",
			progress: 0,
			startedAt: new Date(),
			error: null,
		},
	});
	if (claimed.count === 0) return;

	const dir = await mkdtemp(path.join(tmpdir(), "openside-export-"));
	try {
		const edit = parseEditState(row.state ?? row.edit.state);
		if (!edit) throw new Error("The saved edit could not be read.");
		const take = await loadTakeSources(row.edit.recordingSessionId);
		if (!take || take.tracks.length === 0) {
			throw new Error("The recording has no finished tracks.");
		}

		const base = ASPECT_SIZE[edit.canvas.aspect];
		const quality = row.quality ?? 1080;
		const scale = quality / 1080;
		const size = {
			width: evenDim(Math.round(base.w * scale)),
			height: evenDim(Math.round(base.h * scale)),
		};
		const plan = buildRenderPlan(
			edit,
			take.tracks,
			take.durationMs,
			take.fps,
			size,
		);
		if (plan.totalFrames === 0) {
			throw new Error("Nothing is left after the cuts.");
		}

		const timings: Record<string, number> = {};
		let phaseStart = Date.now();
		const phase = (name: string) => {
			timings[name] = Date.now() - phaseStart;
			phaseStart = Date.now();
		};
		const audioOnly = row.format !== "mp4";
		const inputs = await resolveInputs(
			audioOnly
				? take.tracks.filter((track) =>
						hasRetainedTrackAudio(plan, edit, track),
					)
				: take.tracks,
			dir,
			audioOnly,
		);
		const setProgress = progressReporter(exportId);
		const outPath = path.join(dir, `export.${row.format}`);
		let chunkCount = 0;
		if (row.format !== "mp4") {
			await stopIfCanceled(exportId);
			await setProgress(0.1);
			const layerInputs = await prepareLayerInputs(
				dir,
				take.sessionId,
				plan,
				true,
			);
			await stopIfCanceled(exportId);
			await setProgress(0.2);
			await renderAudio({
				dir,
				plan,
				edit,
				inputs,
				layerInputs,
				format: row.format,
				normalize: row.normalizeAudio,
				output: outPath,
				beforeInput: () => stopIfCanceled(exportId),
				onInputPrepared: (fraction) => setProgress(0.2 + fraction * 0.55),
			});
			await setProgress(0.95);
			phase("audio");
		} else {
			const chunks = planChunks(plan);
			chunkCount = chunks.length;

			// Video: chunks in parallel.
			const chunkFiles: string[] = chunks.map((_, i) =>
				path.join(dir, `chunk-${String(i).padStart(4, "0")}.mp4`),
			);
			const helpers = await prepareHelpers(dir, edit, plan, inputs);
			const layerInputs = await prepareLayerInputs(dir, take.sessionId, plan);

			// Captions from the transcript, timed on the plan's exact frames.
			let cues: CaptionCue[] = [];
			if (edit.captions.enabled) {
				const words = await loadTakeWords(take.sessionId, take.tracks);
				cues = buildCaptionCues(
					placeCaptionWords(
						words.map((word) => correctedWord(word, edit.wordCorrections)),
						take.tracks,
						edit.tracks,
					),
					planTimeMapper(plan),
					CAPTION_MAX_CHARS[edit.canvas.aspect],
				);
			}
			const chunkStartFrames: number[] = [];
			chunks.reduce((frames, chunk) => {
				chunkStartFrames.push(frames);
				return frames + chunk.frames;
			}, 0);
			let done = 0;
			await runPool(chunks, CHUNK_CONCURRENCY, async (chunk, i) => {
				await stopIfCanceled(exportId);
				let captionsFile: string | undefined;
				if (cues.length > 0) {
					const fromMs = frameToMs(chunkStartFrames[i] ?? 0, plan.fps);
					const ass = buildAss({
						cues,
						fromMs,
						toMs: fromMs + frameToMs(chunk.frames, plan.fps),
						settings: edit.captions,
						width: plan.width,
						height: plan.height,
					});
					if (ass) {
						captionsFile = path.join(dir, `captions-${i}.ass`);
						await writeFile(captionsFile, ass);
					}
				}
				await renderChunk({
					captionsFile,
					chunk,
					plan,
					edit,
					inputs,
					helpers,
					layerInputs,
					quality,
					watermark: row.watermark,
					output: chunkFiles[i] as string,
				});
				done += 1;
				await setProgress((done / chunks.length) * VIDEO_SHARE);
			});
			phase("video");

			// Audio: one continuous pass.
			await stopIfCanceled(exportId);
			const audioPath = path.join(dir, "audio.m4a");
			await renderAudio({
				dir,
				plan,
				edit,
				inputs,
				layerInputs,
				normalize: row.normalizeAudio,
				output: audioPath,
			});
			await setProgress(VIDEO_SHARE + AUDIO_SHARE);
			phase("audio");

			// Join + mux.
			const listPath = path.join(dir, "chunks.txt");
			await writeFile(
				listPath,
				chunkFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"),
			);
			await runFfmpeg(
				[
					"-y",
					"-v",
					"error",
					"-f",
					"concat",
					"-safe",
					"0",
					"-i",
					listPath,
					"-i",
					audioPath,
					"-map",
					"0:v:0",
					"-map",
					"1:a:0",
					"-c",
					"copy",
					"-movflags",
					"+faststart",
					outPath,
				],
				MUX_TIMEOUT_MS,
			);

			phase("mux");
		}

		const probe = audioOnly ? null : await probeMedia(outPath);
		const fileSize = (await stat(outPath)).size;
		const ownerPrefix = take.spaceId
			? `spaces/${take.spaceId}`
			: `screen/${take.userId}`;
		const outputKey = `${ownerPrefix}/sessions/${take.sessionId}/edits/${row.edit.id}/exports/${exportId}.${row.format}`;
		await stopIfCanceled(exportId);
		await putFileObject(outputKey, outPath, EXPORT_CONTENT_TYPE[row.format]);

		const finished = await prisma.editExport.updateMany({
			where: { id: exportId, status: "RENDERING" },
			data: {
				status: "READY",
				progress: 1,
				outputKey,
				width: probe ? (probe.size?.width ?? size.width) : null,
				height: probe ? (probe.size?.height ?? size.height) : null,
				durationMs:
					probe?.durationMs ??
					Math.round(frameToMs(plan.totalFrames, plan.fps)),
				fileSize: BigInt(fileSize),
				finishedAt: new Date(),
			},
		});
		if (finished.count === 0) {
			// Canceled while uploading: don't keep a file nobody will list.
			await deleteObjects([outputKey]).catch(() => undefined);
			throw new ExportCanceledError();
		}
		console.log(
			`[Export] ${exportId} ready (${row.format}): ${plan.pieces.length} pieces in ${chunkCount} video chunks, ${(fileSize / 1e6).toFixed(1)} MB`,
			timings,
		);
	} catch (error) {
		if (error instanceof ExportCanceledError) {
			console.log(`[Export] ${exportId} canceled`);
			return;
		}
		console.error(`[Export] ${exportId} failed:`, error);
		if (!finalAttempt) throw error;
		await prisma.editExport
			.updateMany({
				where: { id: exportId, status: "RENDERING" },
				data: {
					status: "FAILED",
					error: (error instanceof Error ? error.message : String(error)).slice(
						0,
						2000,
					),
					finishedAt: new Date(),
				},
			})
			.catch(() => undefined);
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}

class ExportCanceledError extends Error {
	constructor() {
		super("Export canceled");
	}
}

/** Checked between steps: a canceled render stops at the next chunk. */
async function stopIfCanceled(exportId: string): Promise<void> {
	const row = await prisma.editExport.findUnique({
		where: { id: exportId },
		select: { status: true },
	});
	if (!row || row.status === "CANCELED") throw new ExportCanceledError();
}

function progressReporter(exportId: string) {
	let last = 0;
	return async (value: number) => {
		// Every chunk bumps updatedAt too, which is how a stuck render is spotted.
		if (value - last < 0.01 && value < 1) return;
		last = value;
		await prisma.editExport
			.update({ where: { id: exportId }, data: { progress: value } })
			.catch(() => undefined);
	};
}

async function runPool<T>(
	items: T[],
	limit: number,
	work: (item: T, index: number) => Promise<void>,
): Promise<void> {
	let next = 0;
	const workers = Array.from(
		{ length: Math.min(limit, items.length) },
		async () => {
			while (next < items.length) {
				const index = next++;
				await work(items[index] as T, index);
			}
		},
	);
	await Promise.all(workers);
}

/**
 * Up to this many bytes of masters are copied to local disk first: every piece
 * reopens and seeks its inputs, which is far quicker on a local file than over
 * HTTP. Bigger takes (long 4K) stream from R2 with range requests instead.
 */
const LOCAL_COPY_LIMIT_BYTES =
	Number(process.env.EXPORT_LOCAL_COPY_LIMIT_BYTES) || 8 * 1024 ** 3;

async function resolveInputs(
	tracks: TrackSource[],
	dir: string,
	audioOnly: boolean,
): Promise<Map<string, Input>> {
	// The audio file counts too when it isn't the master itself (a WAV).
	const totalBytes = tracks.reduce(
		(sum, t) =>
			sum +
			Number(t.fileSize ?? 0) +
			(t.audioKey !== t.masterKey ? Number(t.fileSize ?? 0) / 4 : 0),
		0,
	);
	// Audio-only exports read the needed audio packets via ranged source URLs.
	const copyLocally =
		!audioOnly && totalBytes > 0 && totalBytes <= LOCAL_COPY_LIMIT_BYTES;
	const fetchFile = async (key: string, name: string) => {
		if (!copyLocally) {
			return presignGet(key, { expiresInSeconds: URL_TTL_SECONDS });
		}
		const file = path.join(dir, `${name}${path.extname(key)}`);
		await downloadObjectToFile(key, file);
		return file;
	};
	const inputs = new Map<string, Input>();
	await Promise.all(
		tracks.map(async (track, i) => {
			const url = await fetchFile(track.masterKey, `master-${i}`);
			const audioUrl =
				track.hasAudio && track.audioKey !== track.masterKey
					? await fetchFile(track.audioKey, `audio-${i}`)
					: url;
			let width = track.width ?? 0;
			let height = track.height ?? 0;
			let hasAudio = track.hasAudio;
			if (track.hasVideo) {
				// The stored size can lag a re-encode; the file header can't.
				const probe = await probeMedia(url).catch(() => null);
				if (probe?.size) {
					width = probe.size.width;
					height = probe.size.height;
				}
				if (probe?.hasVideo && audioUrl === url) hasAudio = probe.hasAudio;
			}
			inputs.set(track.id, {
				track: { ...track, hasAudio },
				url,
				audioUrl,
				width,
				height,
			});
		}),
	);
	return inputs;
}

const inputFlags = (url: string) =>
	/^https?:/.test(url) ? HTTP_INPUT_FLAGS : [];

// ---------------------------------------------------------------------------
// Chunk planning
// ---------------------------------------------------------------------------

export function planChunks(plan: RenderPlan): Chunk[] {
	const maxFrames = Math.round(CHUNK_MAX_SECONDS * plan.fps);
	const maxGap = Math.round(CHUNK_MAX_GAP_SECONDS * plan.fps);

	// Split overlong pieces so every chunk stays bounded.
	const pieces: RenderPiece[] = [];
	for (const piece of plan.pieces) {
		for (let f = piece.startFrame; f < piece.endFrame; f += maxFrames) {
			pieces.push({
				...piece,
				startFrame: f,
				endFrame: Math.min(piece.endFrame, f + maxFrames),
			});
		}
	}

	const chunks: Chunk[] = [];
	let current: Chunk | null = null;
	for (const piece of pieces) {
		const frames = piece.endFrame - piece.startFrame;
		const last = current?.pieces[current.pieces.length - 1];
		const fits =
			current &&
			last &&
			current.frames + frames <= maxFrames &&
			current.pieces.length < CHUNK_MAX_PIECES &&
			piece.startFrame - last.endFrame <= maxGap;
		if (!current || !fits) {
			current = { pieces: [], frames: 0 };
			chunks.push(current);
		}
		current.pieces.push(piece);
		current.frames += frames;
	}
	return chunks;
}

// ---------------------------------------------------------------------------
// Static helpers (masks, name files)
// ---------------------------------------------------------------------------

interface Helpers {
	/** Rounded-corner alpha masks by "WxH". */
	masks: Map<string, string>;
	/** One text file per track name (drawtext reads it - no escaping games). */
	names: Map<string, string>;
}

const roundTile = (tile: Tile) => ({
	x: Math.round(tile.x),
	y: Math.round(tile.y),
	w: evenDim(Math.round(tile.w)),
	h: evenDim(Math.round(tile.h)),
});

async function prepareHelpers(
	dir: string,
	edit: EditState,
	plan: RenderPlan,
	inputs: Map<string, Input>,
): Promise<Helpers> {
	const helpers: Helpers = { masks: new Map(), names: new Map() };
	const radius = Math.round(
		edit.canvas.radius * unitScale(plan.width, plan.height),
	);

	if (radius > 0) {
		const sizes = new Set<string>();
		for (const piece of plan.pieces) {
			for (const tile of piece.tiles) {
				const { w, h } = roundTile(tile);
				sizes.add(`${w}x${h}`);
			}
		}
		for (const key of sizes) {
			const [w, h] = key.split("x").map(Number) as [number, number];
			const r = Math.min(radius, Math.floor(Math.min(w, h) / 2));
			const file = path.join(dir, `mask-${key}.png`);
			// White inside the rounded rectangle, black outside.
			const expr = `if(lte(hypot(max(abs(X-(W-1)/2)-(W/2-${r}),0),max(abs(Y-(H-1)/2)-(H/2-${r}),0)),${r}),255,0)`;
			await runFfmpeg([
				"-y",
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				`color=c=black:s=${key}:d=1`,
				"-vf",
				`format=gray,geq=lum='${expr}'`,
				"-frames:v",
				"1",
				file,
			]);
			helpers.masks.set(key, file);
		}
	}

	if (edit.canvas.showNames && watermarkFontPath) {
		for (const [id, input] of inputs) {
			const file = path.join(dir, `name-${helpers.names.size}.txt`);
			await writeFile(file, input.track.name);
			helpers.names.set(id, file);
		}
	}
	return helpers;
}

// ---------------------------------------------------------------------------
// Video chunks
// ---------------------------------------------------------------------------

const hexColor = (hex: string) => `0x${hex.replace("#", "")}`;
const sec = (ms: number) => (ms / 1000).toFixed(4);

interface LayerInput {
	file: string;
	width: number;
	height: number;
	durationMs: number;
}

async function prepareLayerInputs(
	dir: string,
	sessionId: string,
	plan: RenderPlan,
	audioOnly = false,
) {
	const layers = new Map(
		plan.pieces.flatMap((piece) =>
			piece.layers.map((layer) => [layer.id, layer] as const),
		),
	);
	const inputs = new Map<string, LayerInput>();
	const selected = [...layers.values()].filter(
		(layer) => !audioOnly || (layer.kind === "music" && layer.volume > 0),
	);
	await runPool(selected, 3, async (layer) => {
		const file = path.join(dir, `layer-${layer.id}`);
		if (layer.kind === "text") {
			await writeFile(file, layer.text);
			inputs.set(layer.id, { file, width: 0, height: 0, durationMs: 0 });
			return;
		}
		const key = await editorAssetKey(sessionId, layer.assetId);
		if (!key) throw new Error("An editor media file could not be found.");
		await downloadObjectToFile(key, file);
		const media = await probeMedia(file);
		if (layer.kind === "music" ? !media.hasAudio : !media.size) {
			throw new Error(`Couldn't read ${layer.name}.`);
		}
		inputs.set(layer.id, {
			file,
			width: media.size?.width ?? 0,
			height: media.size?.height ?? 0,
			durationMs: media.durationMs ?? 0,
		});
	});
	return inputs;
}

export async function renderChunk(params: {
	/** This chunk's captions (ASS, timed from the chunk's start). */
	captionsFile?: string;
	chunk: Chunk;
	plan: RenderPlan;
	edit: EditState;
	inputs: Map<string, Input>;
	helpers: Helpers;
	layerInputs: Map<string, LayerInput>;
	quality: number;
	watermark: boolean;
	output: string;
}): Promise<void> {
	const { chunk, plan, edit, inputs, helpers, layerInputs } = params;
	const fps = plan.fps;
	const W = plan.width;
	const H = plan.height;
	const unit = unitScale(W, H);

	const args: string[] = ["-y", "-v", "error"];
	const filters: string[] = [];
	let inputIndex = 0;

	// WHY ONE INPUT PER TILE: concat consumes its pieces one after another. If
	// pieces shared one decoded stream (split), every later piece's frames
	// would queue in memory until its turn - gigabytes per chunk. With its own
	// input, seeked exactly to the piece, ffmpeg only reads an input when the
	// piece that needs it is being drawn.
	const pieceLabels: string[] = [];
	chunk.pieces.forEach((piece, p) => {
		const frames = piece.endFrame - piece.startFrame;
		const startMs = frameToMs(piece.startFrame, fps);
		const pieceSeconds = frames / fps;
		let canvas = `bg${p}`;
		filters.push(
			`color=c=${hexColor(edit.canvas.background)}:s=${W}x${H}:r=${fps},trim=end_frame=${frames},format=yuv420p[${canvas}]`,
		);

		piece.tiles.forEach((tile, t) => {
			const input = inputs.get(tile.trackId);
			if (!input) return;
			const box = roundTile(tile);
			const fit = fitRect(input.width || box.w, input.height || box.h, {
				...tile,
				x: 0,
				y: 0,
				w: box.w,
				h: box.h,
			});

			const seekMs = Math.max(
				0,
				startMs + (piece.trackShifts[tile.trackId] ?? -input.track.offsetMs),
			);
			args.push(
				...inputFlags(input.url),
				"-ss",
				sec(seekMs),
				"-t",
				(pieceSeconds + 1).toFixed(4),
				"-i",
				input.url,
			);
			const videoIndex = inputIndex++;

			const crop = `crop=${Math.max(2, Math.round(fit.sw))}:${Math.max(2, Math.round(fit.sh))}:${Math.round(fit.sx)}:${Math.round(fit.sy)}`;
			const steps = [
				"setpts=PTS-STARTPTS",
				crop,
				`scale=${evenDim(Math.round(fit.dw))}:${evenDim(Math.round(fit.dh))}`,
				"setsar=1",
				`fps=${fps}`,
				// A file can end a frame early; hold its last frame to fill the piece.
				"tpad=stop_mode=clone:stop_duration=2",
				`trim=end_frame=${frames}`,
				"format=yuva420p",
			];
			if (tile.fit === "contain") {
				// Letterbox inside the tile on a soft dark panel (as the preview).
				steps.push(
					`pad=${box.w}:${box.h}:${Math.round(fit.dx)}:${Math.round(fit.dy)}:color=black@0.35`,
				);
			}
			let layer = `t${p}_${t}`;
			filters.push(`[${videoIndex}:v]${steps.join(",")}[${layer}]`);

			const mask = helpers.masks.get(`${box.w}x${box.h}`);
			if (mask) {
				args.push(
					"-loop",
					"1",
					"-framerate",
					String(fps),
					"-t",
					(pieceSeconds + 1).toFixed(4),
					"-i",
					mask,
				);
				const maskIndex = inputIndex++;
				const masked = `k${p}_${t}`;
				filters.push(
					`[${maskIndex}:v]format=gray[mk${p}_${t}];[${layer}][mk${p}_${t}]alphamerge=shortest=1[${masked}]`,
				);
				layer = masked;
			}

			const next = `c${p}_${t}`;
			filters.push(
				`[${canvas}][${layer}]overlay=${box.x}:${box.y}:shortest=1:format=yuv420[${next}]`,
			);
			canvas = next;

			const nameFile = helpers.names.get(tile.trackId);
			if (nameFile && watermarkFontPath) {
				const fontPx = Math.round(26 * unit);
				const pad = Math.round(10 * unit);
				const named = `n${p}_${t}`;
				filters.push(
					`[${canvas}]drawtext=fontfile=${escapeFilterPath(watermarkFontPath)}:textfile=${escapeFilterPath(nameFile)}:fontsize=${fontPx}:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=${pad}:x=${box.x + Math.round(16 * unit) + pad}:y=${box.y + box.h - Math.round(16 * unit) - pad - fontPx}[${named}]`,
				);
				canvas = named;
			}
		});
		piece.layers.forEach((layer, i) => {
			const input = layerInputs.get(layer.id);
			if (!input || layer.kind === "music") return;
			const out = `layerout${p}_${i}`;
			if (layer.kind === "text") {
				if (!watermarkFontPath)
					throw new Error("The editor overlay font is unavailable.");
				const fontSize = layerFontSize(layer.size, W, H, layer.text);
				const { x, y, ax, ay } = layerAnchor(layer.position, W, H);
				filters.push(
					`[${canvas}]drawtext=fontfile=${escapeFilterPath(watermarkFontPath)}:textfile=${escapeFilterPath(input.file)}:expansion=none:fontsize=${fontSize}:fontcolor=white:borderw=${Math.max(1, Math.round(fontSize / 24))}:bordercolor=black:x=${x}-text_w*${ax}:y=${y}-text_h*${ay}[${out}]`,
				);
			} else {
				const box = layerBox(layer, W, H, input.width, input.height);
				const seek = Math.max(
					0,
					Math.min(startMs - layer.startMs, input.durationMs - 1000 / fps),
				);
				if (layer.kind === "video") args.push("-ss", sec(seek));
				args.push("-i", input.file);
				const layerLabel = `layerin${p}_${i}`;
				filters.push(
					`[${inputIndex++}:v]setpts=PTS-STARTPTS,scale=${box.w}:${box.h},format=rgba,fps=${fps},tpad=stop_mode=clone:stop_duration=${pieceSeconds + 1},trim=end_frame=${frames}[${layerLabel}]`,
				);
				filters.push(
					`[${canvas}][${layerLabel}]overlay=x=${box.x}:y=${box.y}:shortest=1[${out}]`,
				);
			}
			canvas = out;
		});
		pieceLabels.push(canvas);
	});

	const joined =
		pieceLabels.length > 1
			? `${pieceLabels.map((l) => `[${l}]`).join("")}concat=n=${pieceLabels.length}:v=1:a=0`
			: `[${pieceLabels[0]}]null`;
	const finish = [
		"format=yuv420p",
		...(params.captionsFile
			? [
					`ass=${escapeFilterPath(params.captionsFile)}${
						watermarkFontPath
							? `:fontsdir=${escapeFilterPath(path.dirname(watermarkFontPath))}`
							: ""
					}`,
				]
			: []),
		...(params.watermark && watermarkFontPath
			? [
					`drawtext=fontfile=${escapeFilterPath(watermarkFontPath)}:text='openside.pro':x=w-tw-${Math.round(28 * unit)}:y=h-th-${Math.round(24 * unit)}:fontsize=${Math.round(44 * unit)}:fontcolor=white:borderw=2:bordercolor=black@0.6:box=1:boxcolor=black@0.45:boxborderw=${Math.round(16 * unit)}`,
				]
			: []),
	];
	filters.push(`${joined},${finish.join(",")}[out]`);

	const gop = String(Math.round(fps * 2));
	args.push(
		"-filter_complex",
		filters.join(";"),
		"-map",
		"[out]",
		"-an",
		"-c:v",
		"libx264",
		"-preset",
		"veryfast",
		"-crf",
		String(CRF[params.quality] ?? 21),
		"-pix_fmt",
		"yuv420p",
		"-r",
		String(fps),
		"-g",
		gop,
		"-video_track_timescale",
		"90000",
		params.output,
	);
	await runFfmpeg(withThreadLimit(args), CHUNK_TIMEOUT_MS);
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

/**
 * Write one track's kept audio as raw mono PCM on the OUTPUT timeline:
 * exactly `plan.totalFrames` frames worth of samples, silence wherever the
 * track has no audio (before the speaker joined, after they left).
 */
async function writeTrackAudio(
	input: Input,
	plan: RenderPlan,
	file: string,
	/** Where the audio file's t=0 sits on the take's timeline. */
	audioOffsetMs: number,
): Promise<void> {
	const samplesPerFrame = SAMPLE_RATE / plan.fps;
	// Kept ranges in take samples, merged where contiguous.
	const ranges: [number, number][] = [];
	for (const piece of plan.pieces) {
		const a = Math.round(piece.startFrame * samplesPerFrame);
		const b = Math.round(piece.endFrame * samplesPerFrame);
		const prev = ranges[ranges.length - 1];
		if (prev && prev[1] === a) prev[1] = b;
		else ranges.push([a, b]);
	}
	const offset = Math.round((audioOffsetMs / 1000) * SAMPLE_RATE);

	const out = createWriteStream(file);
	const write = (buf: Buffer) =>
		new Promise<void>((resolve, reject) => {
			if (buf.length === 0) return resolve();
			out.write(buf, (error) => (error ? reject(error) : resolve()));
		});
	const silence = async (samples: number) => {
		const block = Buffer.alloc(Math.min(samples, SAMPLE_RATE) * 2);
		let left = samples;
		while (left > 0) {
			const n = Math.min(left, block.length / 2);
			await write(n * 2 === block.length ? block : block.subarray(0, n * 2));
			left -= n;
		}
	};

	let rangeIndex = 0;
	/** Take-time sample the next decoded sample belongs to. */
	let cursor = offset;

	// Kept audio before the track starts is silence.
	while (rangeIndex < ranges.length) {
		const [a, b] = ranges[rangeIndex] as [number, number];
		if (b <= offset) {
			await silence(b - a);
			rangeIndex += 1;
			continue;
		}
		if (a < offset) await silence(offset - a);
		break;
	}

	const proc = spawn(
		ffmpegPath,
		withThreadLimit([
			"-v",
			"error",
			...inputFlags(input.audioUrl),
			"-i",
			input.audioUrl,
			"-vn",
			"-ac",
			"1",
			"-ar",
			String(SAMPLE_RATE),
			"-f",
			"s16le",
			"pipe:1",
		]),
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	let stderr = "";
	proc.stderr.on("data", (d) => {
		stderr = (stderr + d.toString()).slice(-4000);
	});
	const exited = new Promise<number | null>((resolve, reject) => {
		proc.on("error", reject);
		proc.on("close", resolve);
	});

	let carry: Buffer | null = null;
	for await (const data of proc.stdout as AsyncIterable<Buffer>) {
		const buf: Buffer = carry ? Buffer.concat([carry, data]) : data;
		const usable = buf.length - (buf.length % 2);
		carry = usable < buf.length ? buf.subarray(usable) : null;
		const count = usable / 2;
		const chunkStart = cursor;
		const chunkEnd = cursor + count;
		while (rangeIndex < ranges.length) {
			const [a, b] = ranges[rangeIndex] as [number, number];
			if (a >= chunkEnd) break;
			const from = Math.max(a, chunkStart);
			const to = Math.min(b, chunkEnd);
			if (to > from) {
				await write(
					buf.subarray((from - chunkStart) * 2, (to - chunkStart) * 2),
				);
			}
			if (b <= chunkEnd) rangeIndex += 1;
			else break;
		}
		cursor = chunkEnd;
		if (rangeIndex >= ranges.length) {
			// Everything kept is written; stop decoding the rest.
			proc.kill("SIGKILL");
			break;
		}
	}
	const code = await exited;
	if (code !== 0 && rangeIndex < ranges.length && code !== null) {
		throw new Error(`audio decode failed (${code}): ${stderr}`);
	}

	// Kept audio after the track ended is silence.
	while (rangeIndex < ranges.length) {
		const [a, b] = ranges[rangeIndex] as [number, number];
		await silence(b - Math.max(a, cursor));
		cursor = Math.max(cursor, b);
		rangeIndex += 1;
	}
	await new Promise<void>((resolve, reject) =>
		out.end((error?: Error | null) => (error ? reject(error) : resolve())),
	);
}

// ---------------------------------------------------------------------------
// WAV ↔ video sync
// ---------------------------------------------------------------------------

/** Envelope resolution: one value per ms. */
async function writeTimedAudio(
	url: string,
	plan: RenderPlan,
	file: string,
	inputTime: (piece: RenderPiece) => number | null,
): Promise<void> {
	const decoded = `${file}.source`;
	await runFfmpeg([
		"-y",
		"-v",
		"error",
		...inputFlags(url),
		"-i",
		url,
		"-vn",
		"-ac",
		"1",
		"-ar",
		String(SAMPLE_RATE),
		"-f",
		"s16le",
		decoded,
	]);
	const source = await open(decoded, "r");
	try {
		let outputFrames = 0;
		const rate = SAMPLE_RATE / plan.fps;
		async function* buffers() {
			for (const piece of plan.pieces) {
				const startSample = Math.round(outputFrames * rate);
				outputFrames += piece.endFrame - piece.startFrame;
				let remaining = Math.round(outputFrames * rate) - startSample;
				const at = inputTime(piece);
				let position =
					at === null ? null : Math.round((at * SAMPLE_RATE) / 1000);
				while (remaining > 0) {
					const samples = Math.min(remaining, SAMPLE_RATE);
					const block = Buffer.alloc(samples * 2);
					if (position !== null) {
						const padding = Math.min(samples, Math.max(0, -position));
						const bytes = (samples - padding) * 2;
						if (bytes > 0) {
							await source.read(
								block,
								padding * 2,
								bytes,
								Math.max(0, position) * 2,
							);
						}
						position += samples;
					}
					remaining -= samples;
					yield block;
				}
			}
		}
		await pipeline(Readable.from(buffers()), createWriteStream(file));
	} finally {
		await source.close();
		await rm(decoded, { force: true });
	}
}

const ENV_RATE = 1000;
const ENV_DECODE_RATE = 16000;
const SYNC_WINDOW_SECONDS = 120;
const SYNC_SEARCH_MS = 500;
/** Below this match quality the measurement is noise (mostly silence). */
const SYNC_MIN_CORRELATION = 0.5;

async function loudnessEnvelope(
	url: string,
	startSeconds: number,
	seconds: number,
): Promise<Float32Array> {
	const proc = spawn(
		ffmpegPath,
		withThreadLimit([
			"-v",
			"error",
			...inputFlags(url),
			"-ss",
			startSeconds.toFixed(3),
			"-t",
			seconds.toFixed(3),
			"-i",
			url,
			"-vn",
			"-ac",
			"1",
			"-ar",
			String(ENV_DECODE_RATE),
			"-f",
			"s16le",
			"pipe:1",
		]),
		{ stdio: ["ignore", "pipe", "ignore"] },
	);
	const chunks: Buffer[] = [];
	for await (const chunk of proc.stdout as AsyncIterable<Buffer>) {
		chunks.push(chunk);
	}
	const pcm = Buffer.concat(chunks);
	const per = ENV_DECODE_RATE / ENV_RATE;
	const env = new Float32Array(Math.floor(pcm.length / 2 / per));
	for (let i = 0; i < env.length; i++) {
		let peak = 0;
		for (let k = 0; k < per; k++) {
			const v = Math.abs(pcm.readInt16LE((i * per + k) * 2));
			if (v > peak) peak = v;
		}
		env[i] = peak;
	}
	return env;
}

/** Pearson correlation of a[i] with b[i + lag]. */
function correlationAt(a: Float32Array, b: Float32Array, lag: number): number {
	let n = 0;
	let sa = 0;
	let sb = 0;
	let saa = 0;
	let sbb = 0;
	let sab = 0;
	for (let i = 0; i < a.length; i++) {
		const j = i + lag;
		if (j < 0 || j >= b.length) continue;
		const x = a[i] as number;
		const y = b[j] as number;
		n++;
		sa += x;
		sb += y;
		saa += x * x;
		sbb += y * y;
		sab += x * y;
	}
	if (n < 1000) return 0;
	const cov = sab - (sa * sb) / n;
	const va = saa - (sa * sa) / n;
	const vb = sbb - (sb * sb) / n;
	return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
}

/**
 * The lossless mic WAV and the master's audio come from different capture
 * paths (raw PCM vs the recorder that also records the picture), and the WAV
 * typically lands a few tens of ms early. The master's audio is the one in
 * sync with the video, so measure the WAV against it and return the WAV's
 * corrected take offset. Falls back to the stored offset when the two can't
 * be matched confidently.
 */
async function syncedWavOffsetMs(input: Input): Promise<number> {
	const { offsetMs, audioOffsetMs } = input.track;
	try {
		// Take time where both files have audio.
		const startMs = Math.max(offsetMs, audioOffsetMs);
		const [master, wav] = await Promise.all([
			loudnessEnvelope(
				input.url,
				(startMs - offsetMs) / 1000,
				SYNC_WINDOW_SECONDS,
			),
			loudnessEnvelope(
				input.audioUrl,
				(startMs - audioOffsetMs) / 1000,
				SYNC_WINDOW_SECONDS,
			),
		]);
		let bestLag = 0;
		let best = -1;
		for (let lag = -SYNC_SEARCH_MS; lag <= SYNC_SEARCH_MS; lag++) {
			const score = correlationAt(master, wav, lag);
			if (score > best) {
				best = score;
				bestLag = lag;
			}
		}
		console.log(
			`[Export] WAV sync for ${input.track.id}: ${-bestLag} ms (r=${best.toFixed(2)})`,
		);
		if (best < SYNC_MIN_CORRELATION) return audioOffsetMs;
		// wav[t + lag] matches master[t]: the WAV runs `lag` ms ahead.
		return audioOffsetMs - bestLag;
	} catch (error) {
		console.warn(
			`[Export] WAV sync check failed for ${input.track.id}:`,
			error,
		);
		return audioOffsetMs;
	}
}

export async function renderAudio(params: {
	dir: string;
	plan: RenderPlan;
	edit: EditState;
	inputs: Map<string, Input>;
	layerInputs: Map<string, LayerInput>;
	format?: AudioExportFormat;
	normalize: boolean;
	output: string;
	beforeInput?: () => Promise<void>;
	onInputPrepared?: (fraction: number) => Promise<void>;
}): Promise<void> {
	const { dir, plan, edit, inputs, layerInputs, format } = params;
	const totalSeconds = plan.totalFrames / plan.fps;
	const audible = [...inputs.values()].filter(({ track }) =>
		format
			? hasRetainedTrackAudio(plan, edit, track)
			: isAudibleTrack(edit, track),
	);

	const codecs = {
		wav: ["-c:a", "pcm_s16le", "-rf64", "auto", "-f", "wav"],
		mp3: ["-c:a", "libmp3lame", "-b:a", "192k", "-f", "mp3"],
		aac: ["-c:a", "aac", "-b:a", "192k"],
	};
	const encode = [...codecs[format ?? "aac"], "-ar", String(SAMPLE_RATE)];
	const music = edit.layers.filter(
		(layer) =>
			layer.kind === "music" && layer.volume > 0 && layerInputs.has(layer.id),
	);
	if (audible.length === 0 && music.length === 0) {
		if (format) throw new Error(NO_AUDIBLE_EXPORT_AUDIO);
		await runFfmpeg([
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			`anullsrc=channel_layout=stereo:sample_rate=${SAMPLE_RATE}`,
			"-t",
			totalSeconds.toFixed(4),
			...encode,
			params.output,
		]);
		return;
	}

	const raws: { file: string; volume: number }[] = [];
	let prepared = 0;
	const markPrepared = () =>
		params.onInputPrepared?.(++prepared / (audible.length + music.length));
	await runPool(audible, 2, async (input, i) => {
		await params.beforeInput?.();
		const file = path.join(dir, `audio-${i}.raw`);
		const offsetMs =
			input.audioUrl === input.url
				? input.track.offsetMs
				: await syncedWavOffsetMs(input);
		if (edit.tracks[input.track.id]?.clips) {
			await writeTimedAudio(input.audioUrl, plan, file, (piece) => {
				const shift = piece.trackShifts[input.track.id];
				return shift === undefined
					? null
					: frameToMs(piece.startFrame, plan.fps) +
							shift +
							input.track.offsetMs -
							offsetMs;
			});
		} else {
			await writeTrackAudio(input, plan, file, offsetMs);
		}
		raws[i] = { file, volume: edit.tracks[input.track.id]?.volume ?? 1 };
		await markPrepared();
	});
	await runPool(music, 2, async (layer, i) => {
		await params.beforeInput?.();
		if (layer.kind !== "music") return;
		const input = layerInputs.get(layer.id);
		if (!input) return;
		const file = path.join(dir, `music-${i}.raw`);
		await writeTimedAudio(input.file, plan, file, (piece) =>
			piece.layers.some((active) => active.id === layer.id)
				? frameToMs(piece.startFrame, plan.fps) - layer.startMs
				: null,
		);
		raws[audible.length + i] = { file, volume: layer.volume };
		await markPrepared();
	});
	await params.beforeInput?.();

	const args = ["-y", "-v", "error"];
	const filters: string[] = [];
	raws.forEach(({ file, volume }, i) => {
		args.push(
			"-f",
			"s16le",
			"-ar",
			String(SAMPLE_RATE),
			"-ac",
			"1",
			"-i",
			file,
		);
		const cleanup =
			edit.denoise && i < audible.length ? "afftdn=nr=10:nf=-45," : "";
		filters.push(`[${i}:a]${cleanup}volume=${volume.toFixed(2)}[a${i}]`);
	});
	const mixed =
		raws.length > 1
			? `${raws.map((_, i) => `[a${i}]`).join("")}amix=inputs=${raws.length}:normalize=0:duration=longest`
			: "[a0]anull";
	const finish = params.normalize
		? // Podcast loudness target; loudnorm resamples internally, so set it back.
			`loudnorm=I=-16:TP=-1.5:LRA=11,aresample=${SAMPLE_RATE}`
		: "alimiter=limit=0.95";
	filters.push(
		`${mixed},aformat=channel_layouts=stereo,${finish},atrim=end=${totalSeconds.toFixed(6)}[out]`,
	);
	args.push(
		"-filter_complex",
		filters.join(";"),
		"-map",
		"[out]",
		...encode,
		params.output,
	);
	await runFfmpeg(args, MUX_TIMEOUT_MS);
}
