import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "../db/index.ts";
import { composePcmTimeline } from "../lib/audio-timeline.ts";
import { runFfmpeg } from "../lib/ffmpeg-run.ts";
import { whisperTranscribe } from "../lib/groq.ts";
import {
	type StudioTranscriptJob,
	enqueueStudioTranscript,
	isQueueConfigured,
} from "../lib/queue.ts";
import { getEntitlements } from "./entitlements-service.ts";
import { convertPcm } from "./finalization-service.ts";
import { getObjectBuffer } from "./storage-service.ts";
import {
	resolveTranscriptionKey,
	toStoredWord,
} from "./transcription-service.ts";

// The recorder usually flushes each microphone chunk every five seconds.
const CHUNKS_PER_BATCH = 6;
const uploadedPcm = {
	status: "UPLOADED",
	bitDepth: 24,
	sampleRate: { gte: 8000, lte: 96000 },
	channelCount: 1,
} as const;
const optedIn = { source: "SPACE", studioDraftTranscript: true } as const;

export async function requestStudioTranscript(
	recordingId: string,
	sequence?: number,
) {
	if (!isQueueConfigured()) return;
	try {
		const track = await prisma.participantRecording.findFirst({
			where: { id: recordingId, type: "AUDIO", recordingSession: optedIn },
			select: { expectedSegments: true },
		});
		if (!track) return;
		const lastSequence = sequence ?? (track.expectedSegments ?? 0) - 1;
		if (lastSequence < 0) return;
		const startSequence =
			Math.floor(lastSequence / CHUNKS_PER_BATCH) * CHUNKS_PER_BATCH;
		const endSequence = Math.min(
			startSequence + CHUNKS_PER_BATCH,
			track.expectedSegments ?? Number.POSITIVE_INFINITY,
		);
		if (endSequence <= startSequence) return;
		const [count, processed] = await Promise.all([
			prisma.recordingSegment.count({
				where: {
					...uploadedPcm,
					participantRecordingId: recordingId,
					sequenceNumber: { gte: startSequence, lt: endSequence },
				},
			}),
			prisma.studioTranscriptBatch.findUnique({
				where: { recordingId_startSequence: { recordingId, startSequence } },
				select: { endSequence: true },
			}),
		]);
		if (
			(processed?.endSequence ?? 0) >= endSequence ||
			count !== endSequence - startSequence
		)
			return;
		await enqueueStudioTranscript({ recordingId, startSequence, endSequence });
	} catch (error) {
		console.error(
			`[StudioTranscript] Could not enqueue ${recordingId}:`,
			error,
		);
	}
}

export async function transcribeStudioBatch(
	job: StudioTranscriptJob,
): Promise<void> {
	const { recordingId, startSequence, endSequence } = job;
	if (
		startSequence < 0 ||
		endSequence <= startSequence ||
		endSequence - startSequence > CHUNKS_PER_BATCH
	)
		return;

	const track = await prisma.participantRecording.findFirst({
		where: { id: recordingId, type: "AUDIO", recordingSession: optedIn },
		select: {
			participantId: true,
			recordingSession: {
				select: {
					id: true,
					spaceId: true,
					space: { select: { hostId: true } },
				},
			},
			studioTranscriptBatches: {
				where: { startSequence, endSequence: { gte: endSequence } },
				select: { startSequence: true },
			},
			segments: {
				where: {
					...uploadedPcm,
					sequenceNumber: { gte: startSequence - 1, lte: endSequence },
				},
				orderBy: { sequenceNumber: "asc" },
				select: {
					sequenceNumber: true,
					assetKey: true,
					startMs: true,
					durationMs: true,
					sampleRate: true,
					sizeBytes: true,
				},
			},
		},
	});
	if (!track?.participantId || track.studioTranscriptBatches.length) return;
	const session = track.recordingSession;
	if (
		!session.spaceId ||
		!session.space ||
		!(await getEntitlements(session.space.hostId)).studioPreview
	)
		return;

	const prefix = `spaces/${session.spaceId}/sessions/${session.id}/${track.participantId}/${recordingId}/pcm/`;
	const segments = track.segments.filter(
		(segment) =>
			segment.assetKey.startsWith(`${prefix}${segment.sequenceNumber}.`) &&
			!segment.assetKey.slice(prefix.length).includes("/") &&
			segment.sizeBytes > 0n &&
			segment.sizeBytes <= 10_000_000n,
	);
	const primary = segments.filter(
		({ sequenceNumber }) =>
			sequenceNumber >= startSequence && sequenceNumber < endSequence,
	);
	const first = primary[0];
	const last = primary.at(-1);
	if (!first || !last || primary.length !== endSequence - startSequence) return;
	const startMs = first.startMs;
	const endMs =
		segments.find(({ sequenceNumber }) => sequenceNumber === endSequence)
			?.startMs ?? last.startMs + last.durationMs;
	const originMs = segments[0]?.startMs ?? startMs;
	if (endMs <= startMs || endMs - originMs > 90_000) return;
	const key = await resolveTranscriptionKey(session.id);
	if (!key.ok) return;

	const dir = await mkdtemp(path.join(tmpdir(), "openside-studio-transcript-"));
	try {
		const input = path.join(dir, "capture.pcm");
		const speech = path.join(dir, "speech.ogg");
		const { sampleRate } = await composePcmTimeline({
			segments: segments.map((segment) => ({
				sequenceNumber: segment.sequenceNumber,
				startMs: segment.startMs,
				format: {
					sampleRate: segment.sampleRate ?? 48000,
					bitDepth: 24,
					channelCount: 1,
				},
				load: () => getObjectBuffer(segment.assetKey),
			})),
			outPath: input,
			tmpDir: dir,
			originMs,
			maxLeadPadMs: 0,
			convert: (buffer, from, to) => convertPcm(buffer, from, to, dir),
		});
		await runFfmpeg(
			[
				"-y",
				"-v",
				"error",
				"-f",
				"s24le",
				"-ac",
				"1",
				"-ar",
				String(sampleRate),
				"-i",
				input,
				"-c:a",
				"libopus",
				"-ar",
				"16000",
				"-b:a",
				"24k",
				speech,
			],
			30_000,
		);
		const result = await whisperTranscribe(key.key, speech);
		const words = result.words
			.map((word) => toStoredWord(word, originMs))
			.filter(([start, end, word]) => {
				const center = (start + end) / 2;
				return (
					center >= startMs &&
					center < endMs &&
					/[\p{L}\p{N}]/u.test(word) &&
					!result.segments.some(
						(segment) =>
							segment.no_speech_prob > 0.6 &&
							segment.avg_logprob < -1 &&
							center >= segment.start * 1000 + originMs &&
							center <= segment.end * 1000 + originMs,
					)
				);
			})
			.sort((a, b) => a[0] - b[0]);
		await prisma.$executeRaw`
			INSERT INTO "StudioTranscriptBatch"
				("recordingId", "startSequence", "endSequence", "startMs", "endMs", "words")
			VALUES (${recordingId}, ${startSequence}, ${endSequence}, ${startMs}, ${endMs}, ${JSON.stringify(words)}::jsonb)
			ON CONFLICT ("recordingId", "startSequence") DO UPDATE SET
				"endSequence" = EXCLUDED."endSequence",
				"startMs" = EXCLUDED."startMs",
				"endMs" = EXCLUDED."endMs",
				"words" = EXCLUDED."words"
			WHERE "StudioTranscriptBatch"."endSequence" < EXCLUDED."endSequence"
		`;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export async function getStudioDraftTranscript(
	sessionId: string,
	hostId: string,
) {
	const take = await prisma.recordingSession.findFirst({
		where: { id: sessionId, ...optedIn, space: { hostId } },
		select: {
			status: true,
			participantRecordings: {
				where: { type: "AUDIO" },
				select: {
					participant: {
						select: { displayName: true, user: { select: { name: true } } },
					},
					studioTranscriptBatches: {
						orderBy: { startSequence: "asc" },
						select: { startMs: true, words: true },
					},
				},
			},
		},
	});
	if (!take) return null;
	return {
		active: take.status === "ACTIVE",
		lines: take.participantRecordings
			.flatMap((recording) =>
				recording.studioTranscriptBatches.flatMap((batch, index) => {
					const words = batch.words as unknown as ReturnType<
						typeof toStoredWord
					>[];
					const nextStart =
						recording.studioTranscriptBatches[index + 1]?.startMs ??
						Number.POSITIVE_INFINITY;
					const batchWords = words.filter(
						([start, end]) => (start + end) / 2 < nextStart,
					);
					if (!batchWords.length) return [];
					return [
						{
							startMs: batchWords[0]?.[0] ?? batch.startMs,
							speaker:
								recording.participant?.displayName ||
								recording.participant?.user?.name ||
								"Participant",
							text: batchWords.map((word) => word[2]).join(" "),
						},
					];
				}),
			)
			.sort((a, b) => a.startMs - b.startMs),
	};
}
