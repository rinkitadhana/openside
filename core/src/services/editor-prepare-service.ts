/**
 * Editor prep: everything the browser editor needs besides the master itself,
 * built once per track on the general worker (the API never runs ffmpeg).
 *
 * - **Proxy**: a 720p H.264 copy with a keyframe every second. Masters can be
 *   4K with keyframes seconds apart; playing several of those at once in a
 *   browser stutters and seeks slowly. Editors preview light proxies and export
 *   from the masters (Riverside's "down-sampled preview", Descript's edit-ready
 *   segments).
 * - **Peaks**: the waveform, 25 peaks/s as one byte each (1 h = 90 kB).
 *
 * Both live next to the master, keyed by its size, so a re-finalized master
 * gets fresh ones and session deletion (prefix delete) removes them.
 */

import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "../db/index.ts";
import { ffmpegPath, withThreadLimit } from "../lib/ffmpeg-path.ts";
import { runFfmpeg } from "../lib/ffmpeg-run.ts";
import { enqueueEditorPrepare, isQueueConfigured } from "../lib/queue.ts";
import { probeMedia } from "../lib/video-geometry.ts";
import { sessionEditorAllowed } from "./entitlements-service.ts";
import {
	loadScreenEditorTracks,
	screenEditorSessionId,
} from "./editor-screen-source.ts";
import { objectExists, presignGet, putFileObject } from "./storage-service.ts";

export const PEAKS_PER_SECOND = 25;
const PEAK_SAMPLE_RATE = 8000;
const PROXY_SHORT_SIDE = 720;
const PREP_TIMEOUT_MS = 2 * 60 * 60 * 1000;

export interface PrepKeys {
	proxyKey: string;
	peaksKey: string;
}

/** Where a master's editor files live. */
export function prepKeys(master: {
	masterKey: string;
	fileSize: bigint | null;
}): PrepKeys {
	const size = String(master.fileSize ?? 0);
	return {
		proxyKey: `${master.masterKey}.editor-${size}.mp4`,
		peaksKey: `${master.masterKey}.peaks-${size}.bin`,
	};
}

// In-process prep in progress (only used when Redis isn't configured).
const inFlight = new Set<string>();

/**
 * Make sure a track's prep is (being) built. Cheap to call on every editor
 * open: the queue dedupes per output.
 */
export async function requestEditorPrepare(outputId: string): Promise<void> {
	if (isQueueConfigured()) {
		await enqueueEditorPrepare(outputId).catch((error) =>
			console.error(`[EditorPrep] enqueue failed for ${outputId}:`, error),
		);
		return;
	}
	// Local dev without Redis: run it here, once.
	if (inFlight.has(outputId)) return;
	inFlight.add(outputId);
	void prepareEditorTrack(outputId)
		.catch((error) =>
			console.error(`[EditorPrep] failed for ${outputId}:`, error),
		)
		.finally(() => inFlight.delete(outputId));
}

/**
 * Called when a meeting track finishes finalizing: build its editor files
 * now, so the editor opens on smooth proxies instead of the masters. Only for
 * plans that have the editor - free plans never pay this CPU.
 */
export async function prepareAfterFinalize(
	recordingSessionId: string,
	recordingId: string,
): Promise<void> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: recordingSessionId },
		select: { source: true, spaceId: true, selfHosted: true },
	});
	if (session?.source !== "SPACE" || !session.spaceId) return;
	if (
		!(await sessionEditorAllowed({
			spaceId: session.spaceId,
			selfHosted: session.selfHosted,
		}))
	) {
		return;
	}
	// The editor plays the ALIGNED file when there is one, else RAW.
	const outputs = await prisma.finalOutput.findMany({
		where: {
			sourceRecordingId: recordingId,
			variant: { in: ["RAW", "ALIGNED"] },
			status: "READY",
			masterKey: { not: null },
		},
		select: { id: true, variant: true },
	});
	const output =
		outputs.find((o) => o.variant === "ALIGNED") ??
		outputs.find((o) => o.variant === "RAW");
	if (output) await requestEditorPrepare(output.id);
}

/** Build whatever of the proxy + peaks is missing for one track. */
export async function prepareEditorTrack(outputId: string): Promise<void> {
	const screenSessionId = screenEditorSessionId(outputId);
	const screenTrack = screenSessionId
		? (await loadScreenEditorTracks(screenSessionId)).find(
				(track) => track.id === outputId,
			)
		: undefined;
	const output = screenTrack
		? { ...screenTrack, status: "READY", variant: "RAW", audioWavKey: null }
		: await prisma.finalOutput.findUnique({
				where: { id: outputId },
				select: {
					status: true,
					variant: true,
					masterKey: true,
					audioWavKey: true,
					fileSize: true,
					hasVideo: true,
					hasAudio: true,
					fps: true,
				},
			});
	if (!output?.masterKey || output.status !== "READY") return;

	const keys = prepKeys({
		masterKey: output.masterKey,
		fileSize: output.fileSize,
	});
	const [hasProxy, hasPeaks] = await Promise.all([
		output.hasVideo ? objectExists(keys.proxyKey) : Promise.resolve(true),
		objectExists(keys.peaksKey),
	]);
	if (hasProxy && hasPeaks) return;

	const dir = await mkdtemp(path.join(tmpdir(), "openside-editor-prep-"));
	try {
		const masterUrl = await presignGet(output.masterKey, {
			expiresInSeconds: 6 * 60 * 60,
		});
		const probe = screenTrack
			? await probeMedia(masterUrl).catch(() => null)
			: null;
		const hasAudio = probe?.hasVideo ? probe.hasAudio : !!output.hasAudio;
		let peaksSource = masterUrl;

		if (output.hasVideo && !hasProxy) {
			const proxyPath = path.join(dir, "proxy.mp4");
			await buildProxy(masterUrl, proxyPath, output.fps ?? 30, hasAudio);
			await putFileObject(keys.proxyKey, proxyPath, "video/mp4");
			// The proxy's audio is the master's, on the same timeline - read the
			// waveform from the local file instead of streaming the master again.
			peaksSource = proxyPath;
		} else if (output.variant === "RAW" && output.audioWavKey) {
			// The lossless WAV starts at the RAW master's t=0 and is audio only.
			// (An ALIGNED file has a black lead-in the WAV doesn't, so it reads
			// its own audio.)
			peaksSource = await presignGet(output.audioWavKey, {
				expiresInSeconds: 6 * 60 * 60,
			});
		}

		if (!hasPeaks) {
			const peaksPath = path.join(dir, "peaks.bin");
			const bytes = hasAudio
				? await computePeaks(peaksSource)
				: Buffer.alloc(0);
			await writeFile(peaksPath, bytes);
			await putFileObject(keys.peaksKey, peaksPath, "application/octet-stream");
		}
		console.log(`[EditorPrep] ${outputId} ready`);
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * 720p (short side), keyframe every second, faststart: seeks land on a
 * keyframe within a second and the browser can start playing before the whole
 * file arrives.
 */
async function buildProxy(
	input: string,
	output: string,
	fps: number,
	hasAudio: boolean,
): Promise<void> {
	const gop = String(Math.max(1, Math.round(fps)));
	const scale = `scale='if(gte(iw,ih),-2,min(${PROXY_SHORT_SIDE},iw))':'if(gte(iw,ih),min(${PROXY_SHORT_SIDE},ih),-2)'`;
	await runFfmpeg(
		[
			"-y",
			"-v",
			"error",
			"-fflags",
			"+genpts",
			"-i",
			input,
			"-map",
			"0:v:0",
			...(hasAudio ? ["-map", "0:a:0?"] : []),
			"-vf",
			`${scale},format=yuv420p`,
			"-c:v",
			"libx264",
			"-preset",
			"veryfast",
			"-crf",
			"27",
			"-g",
			gop,
			"-keyint_min",
			gop,
			"-sc_threshold",
			"0",
			...(hasAudio
				? ["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]
				: ["-an"]),
			"-movflags",
			"+faststart",
			output,
		],
		PREP_TIMEOUT_MS,
	);
	if ((await stat(output)).size === 0) {
		throw new Error("Proxy encode produced an empty file");
	}
}

/** One byte per 40 ms: the loudest sample in it, scaled to the track's peak. */
async function computePeaks(input: string): Promise<Buffer> {
	const samplesPerPeak = PEAK_SAMPLE_RATE / PEAKS_PER_SECOND;
	const peaks: number[] = [];
	let bucketMax = 0;
	let bucketCount = 0;
	let carry: Buffer | null = null;

	await new Promise<void>((resolve, reject) => {
		const proc = spawn(
			ffmpegPath,
			withThreadLimit([
				"-v",
				"error",
				"-i",
				input,
				"-vn",
				"-ac",
				"1",
				"-ar",
				String(PEAK_SAMPLE_RATE),
				"-f",
				"s16le",
				"pipe:1",
			]),
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		const timer = setTimeout(() => {
			proc.kill("SIGKILL");
			reject(new Error("peaks timed out"));
		}, PREP_TIMEOUT_MS);
		let stderr = "";
		proc.stderr.on("data", (d) => {
			stderr = (stderr + d.toString()).slice(-4000);
		});
		proc.stdout.on("data", (chunk: Buffer) => {
			const buf: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
			const usable = buf.length - (buf.length % 2);
			for (let i = 0; i < usable; i += 2) {
				const v = Math.abs(buf.readInt16LE(i));
				if (v > bucketMax) bucketMax = v;
				if (++bucketCount === samplesPerPeak) {
					peaks.push(bucketMax);
					bucketMax = 0;
					bucketCount = 0;
				}
			}
			carry = usable < buf.length ? buf.subarray(usable) : null;
		});
		proc.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		proc.on("close", (code) => {
			clearTimeout(timer);
			if (code === 0) resolve();
			else reject(new Error(`ffmpeg exited ${code}: ${stderr}`));
		});
	});
	if (bucketCount > 0) peaks.push(bucketMax);

	// Normalize to the loudest peak so quiet speakers still read on screen.
	const loudest = peaks.reduce((m, v) => Math.max(m, v), 1);
	return Buffer.from(peaks.map((v) => Math.round((v / loudest) * 255)));
}
