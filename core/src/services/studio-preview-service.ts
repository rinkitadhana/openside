import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "../db/index.ts";
import { composeTimeline } from "../lib/media-compose.ts";
import {
	type StudioPreviewJob,
	enqueueStudioPreview,
	isQueueConfigured,
} from "../lib/queue.ts";
import { downloadRecordingParts } from "../lib/recording-parts.ts";
import { escapeFilterPath, watermarkFontPath } from "../lib/watermark-font.ts";
import {
	getEntitlements,
	sessionOutputLimits,
} from "./entitlements-service.ts";
import {
	deleteObjects,
	getObjectBuffer,
	presignGet,
	putFileObject,
} from "./storage-service.ts";

const MAX_CHUNKS_PER_PART = 128;
const MAX_PART_BYTES = 256 * 1024 * 1024;
const PREVIEW_SHORT_SIDE = 360;
const font = watermarkFontPath
	? `fontfile=${escapeFilterPath(watermarkFontPath)}:`
	: "";
const watermarkFilter = `drawtext=${font}text='openside.pro':x=w-tw-12:y=h-th-12:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6`;

const eligibleTrack = {
	type: "VIDEO",
	isScreenShare: false,
	mergedFileKey: null,
	recordingSession: { source: "SPACE", studioPreviewEnabled: true },
} as const;

const playableTrack = {
	type: "VIDEO",
	isScreenShare: false,
	recordingSession: {
		source: "SPACE",
		studioPreviewEnabled: true,
		status: { not: "ACTIVE" },
	},
} as const;

async function enqueuePart(
	recordingId: string,
	startSequence: number,
	expectedSegments: number | null,
): Promise<void> {
	const head = await prisma.recordingSegment.findUnique({
		where: {
			participantRecordingId_sequenceNumber: {
				participantRecordingId: recordingId,
				sequenceNumber: startSequence,
			},
		},
		select: { previewKey: true, previewPartStart: true },
	});
	if (!head || head.previewKey || head.previewPartStart !== startSequence)
		return;

	const next = await prisma.recordingSegment.findFirst({
		where: {
			participantRecordingId: recordingId,
			previewPartStart: { gt: startSequence },
		},
		orderBy: { previewPartStart: "asc" },
		select: { previewPartStart: true },
	});
	const endSequence = next?.previewPartStart ?? expectedSegments;
	if (
		endSequence === null ||
		endSequence <= startSequence ||
		endSequence - startSequence > MAX_CHUNKS_PER_PART
	)
		return;

	const count = await prisma.recordingSegment.count({
		where: {
			participantRecordingId: recordingId,
			previewPartStart: startSequence,
			sequenceNumber: { gte: startSequence, lt: endSequence },
			status: "UPLOADED",
		},
	});
	if (count !== endSequence - startSequence) return;
	await enqueueStudioPreview({ recordingId, startSequence, endSequence });
}

/** A later part proves its predecessor closed. Late arrivals retry the same part. */
export async function requestStudioPreviews(
	recordingId: string,
	partStart?: number,
): Promise<void> {
	if (!isQueueConfigured()) return;
	try {
		const track = await prisma.participantRecording.findFirst({
			where: { id: recordingId, ...eligibleTrack },
			select: { expectedSegments: true },
		});
		if (!track) return;

		const pending = await prisma.recordingSegment.findMany({
			where: {
				participantRecordingId: recordingId,
				previewPartStart:
					partStart === undefined ? { not: null } : { lt: partStart },
				status: "UPLOADED",
				previewKey: null,
				sequenceNumber: {
					equals: prisma.recordingSegment.fields.previewPartStart,
				},
			},
			orderBy: { sequenceNumber: "desc" },
			select: { sequenceNumber: true },
			...(partStart === undefined ? {} : { take: 1 }),
		});
		// A many-part recording finishes with one recovery pass for unqueued parts.
		// Enqueue serially so a large call doesn't flood the producer connections.
		for (const startSequence of [
			...(partStart === undefined ? [] : [partStart]),
			...pending.map((segment) => segment.sequenceNumber),
		]) {
			await enqueuePart(recordingId, startSequence, track.expectedSegments);
		}
	} catch (error) {
		console.error(`[StudioPreview] enqueue failed for ${recordingId}:`, error);
	}
}

export async function packageStudioPreview({
	recordingId,
	startSequence,
	endSequence,
}: StudioPreviewJob): Promise<void> {
	const chunkCount = endSequence - startSequence;
	if (chunkCount < 1 || chunkCount > MAX_CHUNKS_PER_PART) return;
	const track = await prisma.participantRecording.findFirst({
		where: { id: recordingId, ...eligibleTrack },
		select: {
			participantId: true,
			recordingSession: {
				select: {
					id: true,
					spaceId: true,
					selfHosted: true,
					space: { select: { hostId: true } },
				},
			},
			segments: {
				where: {
					sequenceNumber: { gte: startSequence, lt: endSequence },
					previewPartStart: startSequence,
					status: "UPLOADED",
				},
				orderBy: { sequenceNumber: "asc" },
				select: {
					id: true,
					assetKey: true,
					startMs: true,
					sizeBytes: true,
					previewKey: true,
				},
			},
		},
	});
	const head = track?.segments[0];
	const session = track?.recordingSession;
	if (
		!track?.participantId ||
		!session?.spaceId ||
		!head ||
		head.previewKey ||
		track.segments.length !== chunkCount
	)
		return;
	const prefix = `spaces/${session.spaceId}/sessions/${session.id}/${track.participantId}/${recordingId}/`;
	if (
		track.segments.some((segment, index) => {
			const key = segment.assetKey.slice(prefix.length);
			return (
				!segment.assetKey.startsWith(prefix) ||
				!key.startsWith(`combined/${startSequence + index}.`) ||
				key.slice("combined/".length).includes("/")
			);
		}) ||
		track.segments.reduce((bytes, segment) => bytes + segment.sizeBytes, 0n) >
			BigInt(MAX_PART_BYTES)
	)
		return;

	if (
		!session.space ||
		!(await getEntitlements(session.space.hostId)).studioPreview
	)
		return;
	const limits = await sessionOutputLimits({
		spaceId: session.spaceId,
		userId: null,
		selfHosted: session.selfHosted,
	});
	const directory = await mkdtemp(
		path.join(tmpdir(), "openside-studio-preview-"),
	);
	try {
		const { parts, missing } = await downloadRecordingParts(
			recordingId,
			track.segments,
			directory,
			getObjectBuffer,
		);
		if (missing || parts.length !== 1) return;
		const preview = await composeTimeline({
			parts,
			tmpDir: directory,
			id: "preview",
			fps: 24,
			crf: 28,
			extraFilters: limits.watermark ? [watermarkFilter] : [],
			sizeHint: null,
			maxShortSide: Math.min(PREVIEW_SHORT_SIDE, limits.maxVideoHeight),
			timeoutMs: 90_000,
		});
		const key = `${prefix}preview/${startSequence}.${preview.ext}`;
		await putFileObject(
			key,
			preview.path,
			preview.ext === "mp4" ? "video/mp4" : "audio/webm",
		);
		const published = await prisma.recordingSegment.updateMany({
			where: {
				id: head.id,
				previewKey: null,
				status: "UPLOADED",
				participantRecording: eligibleTrack,
			},
			data: {
				previewKey: key,
				previewDurationMs: Math.round(preview.durationMs),
			},
		});
		if (!published.count) {
			const current = await prisma.recordingSegment.findUnique({
				where: { id: head.id },
				select: { previewKey: true, status: true },
			});
			if (current?.previewKey !== key || current.status !== "UPLOADED") {
				await deleteObjects([key]);
			}
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

export async function listStudioPreviewParts(
	spaceId: string,
	sessionId: string,
) {
	const tracks = await prisma.participantRecording.findMany({
		where: {
			...playableTrack,
			recordingSessionId: sessionId,
			recordingSession: { ...playableTrack.recordingSession, spaceId },
		},
		select: {
			id: true,
			segments: {
				where: { status: "UPLOADED", previewKey: { not: null } },
				orderBy: { sequenceNumber: "asc" },
				select: { id: true, startMs: true, previewDurationMs: true },
			},
		},
	});
	return tracks.flatMap((track) =>
		track.segments.map((part) => ({
			id: part.id,
			recordingId: track.id,
			startMs: part.startMs,
			durationMs: part.previewDurationMs ?? 0,
		})),
	);
}

export async function getStudioPreviewUrl(
	spaceId: string,
	sessionId: string,
	partId: string,
): Promise<string | null> {
	const part = await prisma.recordingSegment.findFirst({
		where: {
			id: partId,
			status: "UPLOADED",
			participantRecording: {
				...playableTrack,
				recordingSessionId: sessionId,
				recordingSession: { ...playableTrack.recordingSession, spaceId },
			},
		},
		select: { previewKey: true },
	});
	return part?.previewKey
		? presignGet(part.previewKey, { expiresInSeconds: 300 })
		: null;
}
