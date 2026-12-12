/**
 * Editor transcripts, on demand, with Whisper on Groq (same as fireclip).
 *
 * Each speaker has their own track, so each track is transcribed on its own:
 * every word already belongs to a speaker, no diarization needed. Groq takes
 * at most 25 MB per request, so the worker first pulls a speech-only copy of
 * the track's audio (16 kHz mono Opus, ~11 MB per hour) and, for long tracks,
 * splits it at quiet moments so no word is cut in half. Words are stored
 * gzipped in R2 next to the master, in FILE time; the editor places them on
 * the take's timeline with the track offset.
 *
 * Whose key pays: recordings made on a self-host user's own infra use THEIR
 * Groq key (Settings → Self-host); everything else uses GROQ_API_KEY.
 */

import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { prisma } from "../db/index.ts";
import type { CaptionWord } from "../editor-shared/captions.ts";
import { decryptSecret } from "../lib/crypto.ts";
import { runFfmpeg } from "../lib/ffmpeg-run.ts";
import {
	GROQ_MAX_UPLOAD_BYTES,
	GROQ_WHISPER_MODEL,
	whisperTranscribe,
} from "../lib/groq.ts";
import { enqueueTranscribe, isQueueConfigured } from "../lib/queue.ts";
import { probeMedia } from "../lib/video-geometry.ts";
import { PEAKS_PER_SECOND, prepKeys } from "./editor-prepare-service.ts";
import {
	loadScreenEditorTracks,
	screenEditorSessionId,
} from "./editor-screen-source.ts";
import { type TrackSource, loadTakeSources } from "./editor-service.ts";
import {
	getObjectBuffer,
	objectExists,
	presignGet,
	putBufferObject,
} from "./storage-service.ts";

/** The master is read straight from R2; give a long take time to stream. */
const SOURCE_URL_TTL_SECONDS = 3 * 60 * 60;
const EXTRACT_TIMEOUT_MS = 60 * 60 * 1000;
/** Speech-only audio: Whisper works at 16 kHz mono anyway. ~11 MB/hour. */
const SPEECH_ARGS = [
	"-vn",
	"-ac",
	"1",
	"-ar",
	"16000",
	"-c:a",
	"libopus",
	"-b:a",
	"24k",
	"-application",
	"voip",
];
/** Long tracks are sent in pieces of about this length (well under 25 MB). */
const PIECE_SECONDS = Number(process.env.TRANSCRIBE_PIECE_SECONDS) || 15 * 60;
/** Look this far around each split point for the quietest moment. */
const SPLIT_SEARCH_SECONDS = Math.min(20, PIECE_SECONDS / 4);
/**
 * Whisper writes words into silence ("Thank you." at the end of a take is the
 * classic). A word is dropped when this speaker's own waveform stays under
 * this share of their loudest moment for the whole word...
 */
const SILENT_WORD_LEVEL = 0.06;
/** ...or when Whisper itself rates the segment as probably not speech. */
const NO_SPEECH_PROB = 0.6;
const NO_SPEECH_LOGPROB = -1;

/** Hesitations removed by "Remove filler words". Backchannels like "uh-huh"
 *  and "mhmm" carry meaning and stay. */
const FILLERS = new Set([
	"um",
	"uh",
	"umm",
	"uhh",
	"uhm",
	"er",
	"erm",
	"ah",
	"hmm",
	"mm",
]);

/** [startMs, endMs, text, filler (0|1)] in file time. */
export type StoredWord = [number, number, string, number];

interface StoredTranscript {
	v: 1;
	language: string | null;
	words: StoredWord[];
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export type KeyResolution =
	| { ok: true; key: string }
	| { ok: false; reason: "SELFHOST_KEY_MISSING" | "NOT_CONFIGURED" };

export async function resolveTranscriptionKey(
	sessionId: string,
): Promise<KeyResolution> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			selfHosted: true,
			user: {
				select: { selfHostConfig: { select: { groqApiKey: true } } },
			},
			space: {
				select: {
					host: {
						select: { selfHostConfig: { select: { groqApiKey: true } } },
					},
				},
			},
		},
	});
	if (session?.selfHosted) {
		const encrypted =
			session.space?.host.selfHostConfig?.groqApiKey ??
			session.user?.selfHostConfig?.groqApiKey;
		if (!encrypted) return { ok: false, reason: "SELFHOST_KEY_MISSING" };
		return { ok: true, key: decryptSecret(encrypted) };
	}
	const key = process.env.GROQ_API_KEY?.trim();
	return key ? { ok: true, key } : { ok: false, reason: "NOT_CONFIGURED" };
}

// ---------------------------------------------------------------------------
// Starting + reading
// ---------------------------------------------------------------------------

export type StartTranscriptResult =
	| { ok: true }
	| {
			ok: false;
			reason: "NOT_FOUND" | "NO_AUDIO" | KeyResolutionFailure;
	  };
type KeyResolutionFailure = Extract<KeyResolution, { ok: false }>["reason"];

const inFlight = new Set<string>();
const TRANSCRIPT_RECOVERY_AGE_MS = 5 * 60 * 1000;
const TRANSCRIPT_RECOVERY_BATCH_SIZE = 100;

async function dispatchTranscription(transcriptId: string): Promise<void> {
	if (isQueueConfigured()) {
		await enqueueTranscribe(transcriptId);
	} else if (!inFlight.has(transcriptId)) {
		// Local dev without Redis: run here.
		inFlight.add(transcriptId);
		void runTranscription(transcriptId)
			.catch((error) => console.error("[Transcribe] failed:", error))
			.finally(() => inFlight.delete(transcriptId));
	}
}

/** Recover rows left pending after an enqueue failure or a process restart. */
export async function recoverStuckTranscripts(): Promise<void> {
	const cutoff = new Date(Date.now() - TRANSCRIPT_RECOVERY_AGE_MS);
	let afterId: string | undefined;
	for (;;) {
		const rows = await prisma.transcript.findMany({
			where: {
				id: { gt: afterId },
				status: { in: ["QUEUED", "PROCESSING"] },
				updatedAt: { lt: cutoff },
			},
			orderBy: { id: "asc" },
			select: { id: true },
			take: TRANSCRIPT_RECOVERY_BATCH_SIZE,
		});
		for (const row of rows) {
			await dispatchTranscription(row.id);
			afterId = row.id;
		}
		if (rows.length < TRANSCRIPT_RECOVERY_BATCH_SIZE) return;
	}
}

/** Transcribe every track of the take that isn't transcribed (or is stale). */
export async function startTranscription(
	sessionId: string,
): Promise<StartTranscriptResult> {
	const take = await loadTakeSources(sessionId);
	if (!take) return { ok: false, reason: "NOT_FOUND" };
	const tracks = take.tracks.filter((t) => t.hasAudio);
	if (tracks.length === 0) return { ok: false, reason: "NO_AUDIO" };
	const key = await resolveTranscriptionKey(sessionId);
	if (!key.ok) return { ok: false, reason: key.reason };

	for (const track of tracks) {
		const existing = await prisma.transcript.findUnique({
			where: { outputId: track.id },
			select: { id: true, status: true, sourceKey: true },
		});
		if (existing?.sourceKey === track.masterKey) {
			if (existing.status === "READY") continue;
			if (existing.status === "QUEUED" || existing.status === "PROCESSING") {
				await dispatchTranscription(existing.id);
				continue;
			}
		}
		const row = await prisma.transcript.upsert({
			where: { outputId: track.id },
			create: {
				recordingSessionId: sessionId,
				outputId: track.id,
				sourceKey: track.masterKey,
				provider: "groq",
				model: GROQ_WHISPER_MODEL,
			},
			update: {
				sourceKey: track.masterKey,
				provider: "groq",
				model: GROQ_WHISPER_MODEL,
				status: "QUEUED",
				error: null,
				wordsKey: null,
				wordCount: null,
			},
			select: { id: true },
		});
		await dispatchTranscription(row.id);
	}
	return { ok: true };
}

export interface TrackTranscript {
	trackId: string;
	status: "NONE" | "QUEUED" | "PROCESSING" | "READY" | "FAILED";
	error: string | null;
	language: string | null;
	/** File-time words; null until READY. */
	words: StoredWord[] | null;
}

export async function getTranscript(
	sessionId: string,
): Promise<{ configured: boolean; tracks: TrackTranscript[] } | null> {
	const take = await loadTakeSources(sessionId);
	if (!take) return null;
	const rows = await prisma.transcript.findMany({
		where: { recordingSessionId: sessionId },
	});
	const key = await resolveTranscriptionKey(sessionId);
	const tracks = await Promise.all(
		take.tracks
			.filter((t) => t.hasAudio)
			.map(async (track): Promise<TrackTranscript> => {
				const row = rows.find((r) => r.outputId === track.id);
				// A re-finalized master makes the old words wrong.
				if (!row || row.sourceKey !== track.masterKey) {
					return {
						trackId: track.id,
						status: "NONE",
						error: null,
						language: null,
						words: null,
					};
				}
				let words: StoredWord[] | null = null;
				if (row.status === "READY" && row.wordsKey) {
					const stored = JSON.parse(
						gunzipSync(await getObjectBuffer(row.wordsKey)).toString("utf8"),
					) as StoredTranscript;
					words = stored.words;
				}
				return {
					trackId: track.id,
					status: row.status,
					error: row.status === "FAILED" ? row.error : null,
					language: row.language,
					words,
				};
			}),
	);
	return { configured: key.ok, tracks };
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------

export function toStoredWord(
	word: { word: string; start: number; end: number },
	offsetMs: number,
): StoredWord {
	const text = word.word.trim();
	const plain = text.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, "");
	return [
		Math.round(word.start * 1000 + offsetMs),
		Math.round(word.end * 1000 + offsetMs),
		text,
		FILLERS.has(plain) ? 1 : 0,
	];
}

/**
 * Where to split a long track: near every PIECE_SECONDS, at the quietest
 * 40 ms in the waveform around it (so no word is cut in half). Without a
 * waveform the split is exact.
 */
function splitPoints(durationSeconds: number, peaks: Buffer | null): number[] {
	const points: number[] = [];
	for (
		let target = PIECE_SECONDS;
		// Don't leave a tiny last piece.
		target < durationSeconds - Math.min(60, PIECE_SECONDS / 2);
		target += PIECE_SECONDS
	) {
		let best = target;
		if (peaks && peaks.length > 0) {
			const lo = Math.max(
				0,
				Math.floor((target - SPLIT_SEARCH_SECONDS) * PEAKS_PER_SECOND),
			);
			const hi = Math.min(
				peaks.length - 1,
				Math.ceil((target + SPLIT_SEARCH_SECONDS) * PEAKS_PER_SECOND),
			);
			let quietest = Number.POSITIVE_INFINITY;
			for (let i = lo; i <= hi; i++) {
				const level = peaks[i] ?? 255;
				if (level < quietest) {
					quietest = level;
					best = i / PEAKS_PER_SECOND;
				}
			}
		}
		// Keep pieces in order and at least a few seconds long.
		const prev = points[points.length - 1] ?? 0;
		if (best > prev + 5) points.push(best);
	}
	return points;
}

/** Whether a word (file-time ms) sits in silence on this speaker's track. */
function isSilent(peaks: Buffer, startMs: number, endMs: number): boolean {
	const from = Math.floor((startMs / 1000) * PEAKS_PER_SECOND);
	const to = Math.min(
		peaks.length - 1,
		Math.ceil((endMs / 1000) * PEAKS_PER_SECOND),
	);
	if (from >= peaks.length) return false;
	let loudest = 0;
	for (let i = from; i <= to; i++) loudest = Math.max(loudest, peaks[i] ?? 0);
	return loudest < SILENT_WORD_LEVEL * 255;
}

export async function runTranscription(
	transcriptId: string,
	{ finalAttempt = true }: { finalAttempt?: boolean } = {},
): Promise<void> {
	const row = await prisma.transcript.findUnique({
		where: { id: transcriptId },
		select: {
			recordingSessionId: true,
			outputId: true,
			sourceKey: true,
			status: true,
		},
	});
	if (!row || (row.status !== "QUEUED" && row.status !== "PROCESSING")) return;
	const claim = await prisma.transcript.updateMany({
		where: { id: transcriptId, status: row.status, sourceKey: row.sourceKey },
		data: { status: "PROCESSING", error: null },
	});
	if (claim.count === 0) return;

	let dir: string | undefined;
	try {
		dir = await mkdtemp(path.join(tmpdir(), "openside-transcribe-"));
		const key = await resolveTranscriptionKey(row.recordingSessionId);
		if (!key.ok) {
			throw new Error(
				key.reason === "SELFHOST_KEY_MISSING"
					? "Add your Groq key in Settings → Self-host."
					: "Transcription isn't set up on this server.",
			);
		}
		const screen = screenEditorSessionId(row.outputId);
		const output = screen
			? (await loadScreenEditorTracks(row.recordingSessionId)).find(
					(track) => track.id === row.outputId,
				)
			: await prisma.finalOutput.findUnique({
					where: { id: row.outputId },
					select: { fileSize: true, durationMs: true },
				});

		// 1. Speech-only audio of the whole track.
		const speech = path.join(dir, "speech.ogg");
		const url = await presignGet(row.sourceKey, {
			expiresInSeconds: SOURCE_URL_TTL_SECONDS,
		});
		if (screen) {
			const media = await probeMedia(url);
			if (media.hasVideo && !media.hasAudio) {
				await prisma.transcript.update({
					where: { id: transcriptId },
					data: { status: "READY", wordsKey: null, wordCount: 0, error: null },
				});
				return;
			}
		}
		await runFfmpeg(
			["-y", "-v", "error", "-i", url, ...SPEECH_ARGS, speech],
			EXTRACT_TIMEOUT_MS,
		);

		// 2. Split long tracks at quiet moments.
		const durationSeconds = (output?.durationMs ?? 0) / 1000;
		const { peaksKey } = prepKeys({
			masterKey: row.sourceKey,
			fileSize: output?.fileSize ?? null,
		});
		const peaks = (await objectExists(peaksKey))
			? await getObjectBuffer(peaksKey).catch(() => null)
			: null;
		const bounds = [0, ...splitPoints(durationSeconds, peaks)];
		const pieces = bounds.map((start, i) => ({
			start,
			end: bounds[i + 1] ?? null,
		}));

		// 3. Transcribe each piece, shifting its words to the track's time.
		const words: StoredWord[] = [];
		let language: string | null = null;
		for (const [i, piece] of pieces.entries()) {
			let file = speech;
			if (pieces.length > 1) {
				file = path.join(dir, `piece-${i}.ogg`);
				await runFfmpeg([
					"-y",
					"-v",
					"error",
					"-ss",
					piece.start.toFixed(3),
					...(piece.end !== null
						? ["-t", (piece.end - piece.start).toFixed(3)]
						: []),
					"-i",
					speech,
					...SPEECH_ARGS,
					file,
				]);
			}
			if ((await stat(file)).size > GROQ_MAX_UPLOAD_BYTES) {
				throw new Error("Audio piece is over Groq's 25 MB limit.");
			}
			const result = await whisperTranscribe(key.key, file);
			language ??= result.language;
			const unlikely = result.segments.filter(
				(seg) =>
					seg.no_speech_prob > NO_SPEECH_PROB &&
					seg.avg_logprob < NO_SPEECH_LOGPROB,
			);
			for (const w of result.words) {
				const mid = (w.start + w.end) / 2;
				if (unlikely.some((seg) => mid >= seg.start && mid <= seg.end)) {
					continue;
				}
				const word = toStoredWord(w, piece.start * 1000);
				// Punctuation-only tokens ("...") aren't words.
				if (!/[\p{L}\p{N}]/u.test(word[2])) continue;
				if (peaks && isSilent(peaks, word[0], word[1])) continue;
				words.push(word);
			}
		}
		words.sort((a, b) => a[0] - b[0]);

		const wordsKey = `${row.sourceKey}.transcript.json.gz`;
		const stored: StoredTranscript = { v: 1, language, words };
		await putBufferObject(
			wordsKey,
			gzipSync(Buffer.from(JSON.stringify(stored))),
			"application/gzip",
		);
		await prisma.transcript.update({
			where: { id: transcriptId },
			data: {
				status: "READY",
				wordsKey,
				wordCount: words.length,
				language,
			},
		});
		console.log(
			`[Transcribe] ${transcriptId}: ${words.length} words in ${pieces.length} piece(s)`,
		);
	} catch (error) {
		console.error(`[Transcribe] ${transcriptId} failed:`, error);
		if (!finalAttempt) throw error;
		await prisma.transcript
			.update({
				where: { id: transcriptId },
				data: {
					status: "FAILED",
					error: (error instanceof Error ? error.message : String(error)).slice(
						0,
						1000,
					),
				},
			})
			.catch(() => undefined);
	} finally {
		if (dir) {
			await rm(dir, { recursive: true, force: true }).catch(() => undefined);
		}
	}
}

/** Every transcribed word of the take, on the take's timeline. */
export async function loadTakeWords(
	sessionId: string,
	tracks: TrackSource[],
): Promise<CaptionWord[]> {
	const rows = await prisma.transcript.findMany({
		where: { recordingSessionId: sessionId, status: "READY" },
		select: { outputId: true, sourceKey: true, wordsKey: true },
	});
	const words: CaptionWord[] = [];
	for (const track of tracks) {
		const row = rows.find((r) => r.outputId === track.id);
		if (!row?.wordsKey || row.sourceKey !== track.masterKey) continue;
		const stored = JSON.parse(
			gunzipSync(await getObjectBuffer(row.wordsKey)).toString("utf8"),
		) as StoredTranscript;
		for (const [start, end, text, filler] of stored.words) {
			words.push({
				startMs: start + track.offsetMs,
				endMs: end + track.offsetMs,
				text,
				filler: filler === 1,
				trackId: track.id,
			});
		}
	}
	return words;
}
