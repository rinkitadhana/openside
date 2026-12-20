import { randomBytes } from "node:crypto";
import { type Prisma, type RecordingType, prisma } from "../db/index.ts";
import { isQueueConfigured } from "../lib/queue.ts";
import {
	clampAudioSampleRate,
	clampFps,
	clampRecordingMode,
	clampVideoResolution,
} from "../lib/recording-constants.ts";
import {
	RECORDING_PAUSE_LEAD_MS,
	type RecordingPausePayload,
	buildRecordingStartedPayload,
	publishRecordingPauseChanged,
	publishRecordingStarted,
	publishRecordingStopped,
} from "../lib/recording-events.ts";
import { deleteTrackChunks } from "./chunk-cleanup-service.ts";
import {
	buildCloudRecordingKey,
	buildScreenCloudRecordingKey,
	startParticipantEgress,
	stopParticipantEgress,
} from "./egress-service.ts";
import { recordingExpiryForOwner } from "./entitlements-service.ts";
import {
	generateEarlyThumbnailFromChunk,
	maybeFinalizeSession,
	requestTrackFinalize,
} from "./finalization-service.ts";
import {
	invalidateSpaceInfraCache,
	isSelfHostActive,
} from "./infra-service.ts";
import { planRecordingCleanup } from "./recording-cleanup-service.ts";
import {
	maybeFinalizeScreenSession,
	recoverScreenFinalize,
	reopenScreenSession,
} from "./screen-finalization-service.ts";
import { addStoredKey, sessionStoragePrefix } from "./storage-service.ts";
import { requestStudioPreviews } from "./studio-preview-service.ts";
import {
	assertCanRecord,
	meterSessionById,
	pauseSessionMetering,
	resumeSessionMetering,
} from "./usage-service.ts";

import { requestStudioTranscript } from "./studio-transcription-service.ts";

interface StartSessionData {
	studioDraftTranscript?: boolean;
	spaceId: string;
	spaceRecordingSessionId: string;
	/** Per-session cloud backup opt-in (only honored when the plan allows it). */
	cloudBackup?: boolean;
}

interface CreateParticipantRecordingData {
	recordingSessionId: string;
	participantId: string;
	type: RecordingType;
	isScreenShare?: boolean;
	container?: string;
	codec?: string;
	width?: number;
	height?: number;
	fps?: number;
	bitrate?: number;
	sampleRate?: number;
	channels?: number;
	hasAudio?: boolean;
	hasVideo?: boolean;
	startOffsetMs?: number;
	/** Camera/PCM tracks: continue this participant's existing track for the
	 *  session (a refreshed tab, a rejoin) instead of starting a second one. */
	resumable?: boolean;
}

interface CreateSegmentData {
	participantRecordingId: string;
	spaceRecordingSessionId: string;
	spaceId: string;
	participantId: string;
	sequenceNumber: number;
	assetKey: string;
	startMs: number;
	durationMs: number;
	sizeBytes: bigint;
	checksum?: string;
	previewPartStart?: number;
	// Raw-PCM segments only (undefined for every other track type).
	sampleRate?: number;
	bitDepth?: number;
	channelCount?: number;
}

// Helper Functions

/** A master/output key plus every download format cached next to it. */
function addKey(keys: Set<string>, key?: string | null) {
	addStoredKey(keys, key, { withCachedFormats: true });
}

function addScreenOutputKeys(keys: Set<string>, outputs: unknown) {
	if (!outputs || typeof outputs !== "object") return;
	for (const value of Object.values(outputs as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const key = (value as { key?: unknown }).key;
		if (typeof key === "string") addKey(keys, key);
	}
}

const STALE_RECORDING_UPLOAD_MS =
	Number(process.env.STALE_RECORDING_UPLOAD_MS) || 10 * 60 * 1000;

/** A track whose creation kept failing during the session may still register
 *  this long after the stop - its chunks are buffered client-side meanwhile. */
const LATE_TRACK_GRACE_MS = 15 * 60 * 1000;

/** Chunks of a finalized track are kept this long after its last activity so a
 *  straggler (e.g. a crashed tab's buffer uploaded later) can still rebuild it. */
const CHUNK_RETENTION_AFTER_FINALIZE_MS = 24 * 60 * 60 * 1000;

/** Debounce re-finalizing a READY track while a burst of stragglers lands. */
const STRAGGLER_FINALIZE_DELAY_MS = 30 * 1000;

function hasContiguousSegments(
	segments: { sequenceNumber: number }[],
	expectedSegments: number,
): boolean {
	if (expectedSegments === 0) return true;
	const seen = new Set(segments.map((segment) => segment.sequenceNumber));
	for (
		let sequenceNumber = 0;
		sequenceNumber < expectedSegments;
		sequenceNumber++
	) {
		if (!seen.has(sequenceNumber)) return false;
	}
	return true;
}

function observedExpectedSegments(
	segments: { sequenceNumber: number }[],
): number {
	if (segments.length === 0) return 0;
	return Math.max(...segments.map((segment) => segment.sequenceNumber)) + 1;
}

type RetentionCheck = { ownerUserId: string; now: number };

async function retentionExpired(
	tx: Prisma.TransactionClient,
	sessionId: string,
	{ ownerUserId, now }: RetentionCheck,
) {
	// Serialize deletion with renewals and session changes until cleanup commits.
	await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${ownerUserId} FOR UPDATE`;
	await tx.$queryRaw`SELECT "id" FROM "RecordingSession" WHERE "id" = ${sessionId} FOR UPDATE`;
	const session = await tx.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			space: { select: { hostId: true } },
			userId: true,
			status: true,
			selfHosted: true,
			startedAt: true,
			stoppedAt: true,
		},
	});
	if (!session || session.status === "ACTIVE") return false;
	if ((session.space?.hostId ?? session.userId) !== ownerUserId) return false;

	const expiryFor = await recordingExpiryForOwner(tx, ownerUserId);
	const expiresAt = expiryFor(session);
	return expiresAt != null && expiresAt.getTime() <= now;
}

/**
 * Delete a recording session and schedule removal of every stored object it owns -
 * segments, merged files, thumbnails, final outputs, screen outputs. Callers
 * authorize explicit deletes. Sweeps must supply the candidate owner and time.
 */
export async function purgeRecordingSessionCascade(
	sessionId: string,
	retention?: RetentionCheck,
): Promise<boolean> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			id: true,
			source: true,
			spaceId: true,
			userId: true,
			outputs: true,
			participantRecordings: {
				select: {
					mergedFileKey: true,
					thumbnailKey: true,
					segments: { select: { assetKey: true } },
				},
			},
			finalOutputs: {
				select: {
					masterKey: true,
					audioWavKey: true,
					thumbnailKey: true,
				},
			},
		},
	});

	if (!session) return false;

	const keys = new Set<string>();
	addScreenOutputKeys(keys, session.outputs);
	for (const recording of session.participantRecordings) {
		addKey(keys, recording.mergedFileKey);
		addKey(keys, recording.thumbnailKey);
		for (const segment of recording.segments) {
			addStoredKey(keys, segment.assetKey);
		}
	}
	for (const output of session.finalOutputs) {
		addKey(keys, output.masterKey);
		addKey(keys, output.audioWavKey);
		addKey(keys, output.thumbnailKey);
	}

	const prefix = sessionStoragePrefix(session);
	const cleanup = await planRecordingCleanup(prefix ? [prefix] : [], keys);
	return prisma.$transaction(async (tx) => {
		if (retention && !(await retentionExpired(tx, sessionId, retention))) {
			return false;
		}

		await tx.recordingStorageCleanup.createMany({ data: cleanup });
		await tx.finalOutput.deleteMany({
			where: { recordingSessionId: sessionId },
		});
		await tx.recordingSegment.deleteMany({
			where: { participantRecording: { recordingSessionId: sessionId } },
		});
		await tx.participantRecording.deleteMany({
			where: { recordingSessionId: sessionId },
		});
		await tx.recordingComment.deleteMany({
			where: { recordingSessionId: sessionId },
		});
		await tx.recordingSession.delete({ where: { id: sessionId } });
		return true;
	});
}

export async function isHostOrCoHost(
	spaceId: string,
	participantId: string,
): Promise<boolean> {
	const participant = await prisma.spaceParticipant.findFirst({
		where: {
			id: participantId,
			spaceId,
			role: { in: ["HOST", "CO_HOST"] },
			isActive: true,
		},
	});

	return !!participant;
}

export async function getParticipantBySessionId(
	spaceId: string,
	participantSessionId: string,
) {
	return await prisma.spaceParticipant.findFirst({
		where: {
			spaceId,
			participantSessionId,
			isActive: true,
		},
	});
}

/**
 * Resolve a participant by session id WITHOUT requiring they still be active.
 *
 * A participant who has LEFT the space must still be able to finish uploading
 * and completing the recording they made while present - otherwise leaving
 * mid-recording abandons whatever they'd already captured. Ownership of the
 * specific recording is still enforced by the caller (owner participantId
 * comparison), so this can't be abused to touch someone else's recording.
 * Rejoin reactivates the same row, so there's exactly one row per session id.
 */
export async function getParticipantBySessionIdAllowInactive(
	spaceId: string,
	participantSessionId: string,
) {
	return await prisma.spaceParticipant.findFirst({
		where: {
			spaceId,
			participantSessionId,
		},
	});
}

// RecordingSession Operations

export async function startRecordingSession(data: StartSessionData) {
	const { spaceId, spaceRecordingSessionId } = data;

	// Check if space exists and is live
	const space = await prisma.space.findUnique({
		where: { id: spaceId },
		select: {
			id: true,
			title: true,
			status: true,
			recordingStatus: true,
			livekitRoomName: true,
			hostId: true,
			selfHosted: true,
			host: {
				select: {
					cloudBackupEnabled: true,
					selfHostConfig: { select: { groqApiKey: true } },
					targetFps: true,
					videoResolution: true,
					audioSampleRate: true,
					noiseSuppression: true,
					autoGainControl: true,
					echoCancellation: true,
					recordingMode: true,
				},
			},
		},
	});

	if (!space) {
		throw new Error("SPACE_NOT_FOUND");
	}

	if (space.status !== "LIVE") {
		throw new Error("SPACE_NOT_LIVE");
	}

	if (space.recordingStatus === "RECORDING") {
		throw new Error("RECORDING_ALREADY_ACTIVE");
	}

	// Recording time is billed to the space host. Throws USAGE_EXHAUSTED when
	// their metered credit is spent. Cloud backup defaults to the host's saved
	// preference (Settings → Recording), can be overridden per session by the
	// client, and is only ever honored when the host's plan allows it (never on
	// DEMO). If backup is off, no cloud egress recording is started.
	//
	// The session runs on the same infra as the room (its files, egress and
	// LiveKit must agree), so it inherits the space's stamp. Legacy spaces from
	// before stamping get pinned to the host's current setting here.
	const selfHosted = space.selfHosted ?? (await isSelfHostActive(space.hostId));
	if (space.selfHosted === null) {
		await prisma.space.update({
			where: { id: spaceId },
			data: { selfHosted },
		});
		invalidateSpaceInfraCache(spaceId);
	}
	const entitlements = await assertCanRecord(space.hostId, selfHosted);
	const studioDraftTranscript =
		data.studioDraftTranscript === true && entitlements.editor;
	if (
		studioDraftTranscript &&
		(!isQueueConfigured() ||
			!(selfHosted
				? space.host.selfHostConfig?.groqApiKey
				: process.env.GROQ_API_KEY?.trim()))
	)
		throw new Error("STUDIO_TRANSCRIPT_UNAVAILABLE");
	const wantsBackup =
		data.cloudBackup === undefined
			? space.host.cloudBackupEnabled
			: data.cloudBackup === true;
	const recordingMode = clampRecordingMode(space.host.recordingMode);
	// LiveKit participant egress includes the camera whenever it is published.
	const cloudBackup =
		recordingMode !== "AUDIO_ONLY" &&
		entitlements.cloudBackupAllowed &&
		wantsBackup;

	// Capture settings are chosen ONCE per session from the host's preferences,
	// clamped to what their plan allows (DEMO: 720p / 24fps / 44.1kHz), and
	// applied to every participant. The plan ceiling always wins, so stale
	// preferences or direct API calls can't bypass it; finalization then
	// normalizes every master to these values.
	const targetFps = clampFps(
		Math.min(clampFps(space.host.targetFps), entitlements.maxFps),
	);
	const videoResolution = clampVideoResolution(
		Math.min(
			clampVideoResolution(space.host.videoResolution),
			entitlements.maxVideoHeight,
		),
	);
	const audioSampleRate = clampAudioSampleRate(
		Math.min(
			clampAudioSampleRate(space.host.audioSampleRate),
			entitlements.maxAudioSampleRate,
		),
	);
	const noiseSuppression = space.host.noiseSuppression;
	const autoGainControl = space.host.autoGainControl;
	const echoCancellation = space.host.echoCancellation;

	// Atomically claim the space for recording before creating the session. This
	// closes the double-click/socket retry race where two start requests both
	// pass the pre-check and create duplicate ACTIVE sessions.
	const session = await prisma.$transaction(async (tx) => {
		const claimed = await tx.space.updateMany({
			where: {
				id: spaceId,
				status: "LIVE",
				recordingStatus: { not: "RECORDING" },
			},
			data: { recordingStatus: "RECORDING" },
		});

		if (claimed.count === 0) {
			throw new Error("RECORDING_ALREADY_ACTIVE");
		}

		const existingSessionCount = await tx.recordingSession.count({
			where: { spaceId },
		});

		return await tx.recordingSession.create({
			data: {
				spaceId,
				spaceRecordingSessionId,
				title: `Recording ${existingSessionCount + 1}`,
				status: "ACTIVE",
				startedAt: new Date(),
				selfHosted,
				cloudBackup,
				studioDraftTranscript,
				studioPreviewEnabled:
					entitlements.studioPreview &&
					isQueueConfigured() &&
					recordingMode !== "AUDIO_ONLY",
				targetFps,
				videoResolution,
				audioSampleRate,
				noiseSuppression,
				autoGainControl,
				echoCancellation,
				recordingMode,
			},
			include: {
				space: {
					select: {
						id: true,
						title: true,
						joinCode: true,
					},
				},
			},
		});
	});

	// Tell every participant to start, from the server, the moment the session
	// exists - not after the host's own socket relays it (a host with a dropped
	// socket used to start nobody). The start instant is derived from the stored
	// startedAt, so every later replay lands on the same timeline.
	publishRecordingStarted(
		session.space?.joinCode,
		buildRecordingStartedPayload(session),
	);

	// Best-effort per-participant cloud recording via LiveKit egress. Non-fatal:
	// local (browser) recording is the primary path and is unaffected by failures.
	// Only when the host opted in for this session AND their plan allows it. In
	// the background so slow egress start-up can't eat into the 3-2-1 lead-in.
	if (cloudBackup && space.livekitRoomName) {
		void startParticipantCloudRecordings({
			roomName: space.livekitRoomName,
			spaceId,
			recordingSessionId: session.id,
		}).catch((error) =>
			console.error("[Egress] Failed to start cloud recordings:", error),
		);
	}

	return session;
}

/**
 * Start one LiveKit participant egress per active participant and register a
 * CLOUD per-participant FinalOutput (status QUEUED) for each. The egress id is
 * stashed in processingJobId so the webhook/poll can mark it READY later.
 */
async function startParticipantCloudRecordings(params: {
	roomName: string;
	spaceId: string;
	recordingSessionId: string;
}): Promise<void> {
	const { roomName, spaceId, recordingSessionId } = params;

	const participants = await prisma.spaceParticipant.findMany({
		where: { spaceId, isActive: true, livekitIdentity: { not: null } },
		select: { id: true, livekitIdentity: true },
	});

	for (const participant of participants) {
		if (!participant.livekitIdentity) continue;

		const filepath = buildCloudRecordingKey(
			spaceId,
			recordingSessionId,
			participant.id,
		);

		const egressId = await startParticipantEgress({
			roomName,
			spaceId,
			identity: participant.livekitIdentity,
			filepath,
		});

		if (!egressId) continue;

		await prisma.finalOutput
			.create({
				data: {
					recordingSessionId,
					spaceId,
					type: "PER_PARTICIPANT",
					mode: "MIXED",
					variant: "CLOUD",
					targetParticipantId: participant.id,
					masterKey: filepath,
					mimeType: "video/mp4",
					hasVideo: true,
					hasAudio: true,
					status: "QUEUED",
					processingJobId: egressId,
				},
			})
			.catch((error) =>
				console.error(
					`[Egress] Failed to register cloud output for ${participant.id}:`,
					error,
				),
			);
	}
}

/**
 * Stop all in-flight cloud egresses for a session and mark their outputs as
 * PROCESSING (the egress writes the final MP4 after stop; READY is set when the
 * egress completes).
 */
async function stopParticipantCloudRecordings(
	recordingSessionId: string,
): Promise<void> {
	const cloudOutputs = await prisma.finalOutput.findMany({
		where: {
			recordingSessionId,
			variant: "CLOUD",
			status: { in: ["QUEUED", "PROCESSING"] },
			processingJobId: { not: null },
		},
		select: { id: true, processingJobId: true, spaceId: true },
	});

	for (const output of cloudOutputs) {
		await stopParticipantEgress(output.processingJobId, output.spaceId);
		await prisma.finalOutput
			.update({ where: { id: output.id }, data: { status: "PROCESSING" } })
			.catch(() => undefined);
	}
}

async function stopActiveTake(
	tx: Prisma.TransactionClient,
	{ id, spaceId }: { id: string; spaceId: string | null },
) {
	// Starts claim this same row before creating an ACTIVE take.
	if (spaceId) {
		await tx.$queryRaw`SELECT id FROM "Space" WHERE id = ${spaceId} FOR UPDATE`;
	}
	const stopped = await tx.recordingSession.updateMany({
		where: { id, spaceId, status: "ACTIVE" },
		data: { status: "STOPPED", stoppedAt: new Date() },
	});
	if (!stopped.count) return false;
	if (spaceId) {
		await tx.space.updateMany({
			where: {
				id: spaceId,
				recordingStatus: "RECORDING",
				recordingSessions: { none: { status: "ACTIVE" } },
			},
			data: { recordingStatus: "STOPPED" },
		});
	}
	return true;
}

export async function stopRecordingSession(sessionId: string) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { id: true, status: true, spaceId: true },
	});

	if (!session) {
		throw new Error("SESSION_NOT_FOUND");
	}

	// Credit the final stretch since the last heartbeat before the session
	// stops being ACTIVE (metering only advances on active sessions).
	if (session.status === "ACTIVE") {
		await meterSessionById(sessionId).catch((error) =>
			console.error(
				`[Usage] final meter on stop failed for ${sessionId}:`,
				error,
			),
		);
	}

	const details = {
		where: { id: sessionId },
		include: {
			space: {
				select: {
					id: true,
					title: true,
					joinCode: true,
				},
			},
			participantRecordings: {
				select: {
					id: true,
					participantId: true,
					type: true,
					status: true,
					uploadedSegments: true,
				},
			},
		},
	} as const;

	if (session.status !== "ACTIVE") {
		const existing = await prisma.recordingSession.findUnique(details);
		if (!existing) throw new Error("SESSION_NOT_ACTIVE");
		// Re-broadcast an explicit retry so clients can finish their uploads.
		publishRecordingStopped(existing.space?.joinCode, sessionId);
		return existing;
	}

	const { stopped, updatedSession } = await prisma.$transaction(async (tx) => {
		const stopped = await stopActiveTake(tx, session);
		const updatedSession = await tx.recordingSession.findUnique(details);
		if (!updatedSession) throw new Error("SESSION_NOT_ACTIVE");
		return { stopped, updatedSession };
	});
	if (!stopped) return updatedSession;

	// SCREEN_RECORDER sessions have no space to update.
	if (!session.spaceId) {
		void maybeFinalizeSession(sessionId);
		return updatedSession;
	}

	// Every participant stops capturing, flushes and completes their tracks.
	// Published by the server on EVERY stop path (host, credit exhaustion, space
	// end), so no participant keeps recording into a stopped session.
	publishRecordingStopped(updatedSession.space?.joinCode, sessionId);

	// Stop per-participant cloud egresses in the background. The egress_ended
	// webhook (or its poll fallback) marks each CLOUD output READY.
	void stopParticipantCloudRecordings(sessionId).catch((error) =>
		console.error("[Egress] Failed to stop cloud recordings:", error),
	);

	void maybeFinalizeSession(sessionId);

	return updatedSession;
}

/**
 * Stop every ACTIVE recording session of a space - final-stretch metering,
 * cloud egress shutdown and finalization included. Every path that ends a
 * space MUST call this: a session left ACTIVE after its space ends is metered
 * wall-clock by the usage sweep and silently burns the owner's credit.
 */
export async function stopActiveSpaceRecordingSessions(
	spaceId: string,
): Promise<void> {
	const sessions = await prisma.recordingSession.findMany({
		where: { spaceId, status: "ACTIVE" },
		select: { id: true },
	});

	for (const session of sessions) {
		await stopRecordingSession(session.id).catch((error) =>
			console.error(
				`[Recording] failed to stop session ${session.id} of ended space ${spaceId}:`,
				error,
			),
		);
	}
}

export async function getRecordingSessionById(sessionId: string) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		include: {
			space: {
				select: {
					id: true,
					title: true,
					joinCode: true,
					hostId: true,
				},
			},
			participantRecordings: {
				include: {
					participant: {
						select: {
							id: true,
							displayName: true,
							user: {
								select: {
									id: true,
									name: true,
									avatar: true,
								},
							},
						},
					},
				},
			},
		},
	});

	return session;
}

export async function getRecordingSessionsBySpaceId(spaceId: string) {
	// Verify space exists
	const space = await prisma.space.findUnique({
		where: { id: spaceId },
		select: { id: true },
	});

	if (!space) {
		throw new Error("SPACE_NOT_FOUND");
	}

	const sessions = await prisma.recordingSession.findMany({
		where: { spaceId },
		include: {
			space: { select: { title: true } },
			participantRecordings: {
				select: {
					id: true,
					participantId: true,
					type: true,
					status: true,
					isComplete: true,
					isScreenShare: true,
					hasVideo: true,
					hasAudio: true,
					durationMs: true,
					thumbnailKey: true,
					createdAt: true,
					participant: {
						select: {
							id: true,
							displayName: true,
							livekitIdentity: true,
							user: { select: { name: true, avatar: true } },
						},
					},
				},
			},
		},
		orderBy: { startedAt: "desc" },
	});

	for (const session of sessions) {
		const allRecordingsComplete =
			session.participantRecordings.length > 0 &&
			session.participantRecordings.every((recording) => recording.isComplete);
		const hasFailedRecordings = session.participantRecordings.some(
			(recording) => recording.status === "FAILED",
		);

		if (
			((session.status === "STOPPED" || session.status === "FAILED") &&
				allRecordingsComplete) ||
			(session.status === "READY" &&
				allRecordingsComplete &&
				hasFailedRecordings)
		) {
			void maybeFinalizeSession(session.id);
		}
	}

	// Older project recordings have no title. Number all unnamed sessions in
	// chronological order, and also replace the short-lived project-title
	// fallback that was previously stored for project sessions.
	const sessionNumberById = new Map(
		[...sessions]
			.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
			.map((session, index) => [session.id, index + 1]),
	);

	return sessions.map(({ space, ...session }) => ({
		...session,
		title:
			session.title && session.title !== space?.title
				? session.title
				: `Recording ${sessionNumberById.get(session.id)}`,
	}));
}

export async function getActiveSessionBySpaceId(spaceId: string) {
	return await prisma.recordingSession.findFirst({
		where: {
			spaceId,
			status: "ACTIVE",
		},
		select: {
			id: true,
			spaceId: true,
			spaceRecordingSessionId: true,
			startedAt: true,
			stoppedAt: true,
			status: true,
			createdAt: true,
			videoResolution: true,
			targetFps: true,
			audioSampleRate: true,
			noiseSuppression: true,
			autoGainControl: true,
			echoCancellation: true,
			recordingMode: true,
			studioPreviewEnabled: true,
			studioDraftTranscript: true,
			pausedMs: true,
			pausedAt: true,
		},
	});
}

/**
 * Pause or resume a space take for everyone. Takes effect RECORDING_PAUSE_LEAD_MS
 * from now so every participant's recorder flips at the same server instant;
 * pausing an already-paused take (or resuming a running one) is a no-op.
 */
export async function setSpaceSessionPaused(
	sessionId: string,
	spaceId: string,
	paused: boolean,
): Promise<RecordingPausePayload> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			status: true,
			spaceId: true,
			startedAt: true,
			pausedAt: true,
			pausedMs: true,
			lastMeteredAt: true,
			space: { select: { joinCode: true } },
		},
	});

	if (!session || session.spaceId !== spaceId) {
		throw new Error("SESSION_NOT_FOUND");
	}
	if (session.status !== "ACTIVE") {
		throw new Error("SESSION_NOT_ACTIVE");
	}

	const current: RecordingPausePayload = {
		sessionId,
		pausedMs: session.pausedMs,
		pausedAt: session.pausedAt?.getTime() ?? null,
		resumedAt: null,
	};
	if (paused === !!session.pausedAt) return current;

	const effectiveAt = Date.now() + RECORDING_PAUSE_LEAD_MS;
	let payload: RecordingPausePayload;

	if (paused) {
		// Credit everything up to the pause; the meter skips paused sessions.
		await meterSessionById(sessionId);
		const claimed = await prisma.recordingSession.updateMany({
			where: { id: sessionId, status: "ACTIVE", pausedAt: null },
			data: { pausedAt: new Date(effectiveAt) },
		});
		if (claimed.count === 0) return current;
		payload = { ...current, pausedAt: effectiveAt };
	} else {
		const pausedAt = session.pausedAt as Date;
		// Resumed within the lead time: the pause still happened, for 0ms.
		const resumedAt = Math.max(effectiveAt, pausedAt.getTime());
		const pauseLength = resumedAt - pausedAt.getTime();
		const meteredTo = session.lastMeteredAt ?? session.startedAt;
		const claimed = await prisma.recordingSession.updateMany({
			where: { id: sessionId, status: "ACTIVE", pausedAt },
			data: {
				pausedAt: null,
				pausedMs: { increment: pauseLength },
				// Skip the meter past the pause so it's never credited.
				lastMeteredAt: new Date(meteredTo.getTime() + pauseLength),
			},
		});
		if (claimed.count === 0) return current;
		payload = { ...current, resumedAt };
	}

	publishRecordingPauseChanged(session.space?.joinCode, payload);
	return payload;
}

// ParticipantRecording Operations

const PARTICIPANT_RECORDING_INCLUDE = {
	participant: {
		select: {
			id: true,
			displayName: true,
			user: {
				select: {
					id: true,
					name: true,
					avatar: true,
				},
			},
		},
	},
	recordingSession: {
		select: {
			id: true,
			spaceRecordingSessionId: true,
			spaceId: true,
		},
	},
} as const;

/** Where a resumed track continues: the next free sequence number, and the
 *  track's own timeline origin (its startOffsetMs) chunk times are relative to. */
interface RecordingResume {
	nextSequenceNumber: number;
	startOffsetMs: number | null;
}

async function nextSequenceNumber(recordingId: string): Promise<number> {
	const { _max } = await prisma.recordingSegment.aggregate({
		where: { participantRecordingId: recordingId },
		_max: { sequenceNumber: true },
	});
	return _max.sequenceNumber === null ? 0 : _max.sequenceNumber + 1;
}

export async function createParticipantRecording(
	data: CreateParticipantRecordingData,
) {
	const {
		recordingSessionId,
		participantId,
		type,
		isScreenShare,
		resumable,
		...metadata
	} = data;

	// Verify recording session exists and is active
	const session = await prisma.recordingSession.findUnique({
		where: { id: recordingSessionId },
		select: {
			id: true,
			status: true,
			spaceId: true,
			stoppedAt: true,
			cloudBackup: true,
			recordingMode: true,
			space: { select: { livekitRoomName: true } },
		},
	});

	if (!session) {
		throw new Error("SESSION_NOT_FOUND");
	}

	// This path is space-only; screen recordings use createScreenRecording.
	if (!session.spaceId) {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (
		session.recordingMode === "AUDIO_ONLY" &&
		(type !== "AUDIO" ||
			isScreenShare ||
			metadata.hasVideo ||
			metadata.container !== "pcm")
	) {
		throw new Error("AUDIO_ONLY_SESSION");
	}

	// Shortly after a stop, still accept a track whose creation kept failing
	// during the session - the client has its chunks buffered and the track
	// finalizes on its own once they land.
	const isActive = session.status === "ACTIVE";
	const inLateGrace =
		!isActive &&
		session.stoppedAt !== null &&
		Date.now() - session.stoppedAt.getTime() <= LATE_TRACK_GRACE_MS;
	if (!isActive && !inLateGrace) {
		throw new Error("SESSION_NOT_ACTIVE");
	}

	// Verify participant exists and belongs to the space
	const participant = await prisma.spaceParticipant.findFirst({
		where: {
			id: participantId,
			spaceId: session.spaceId,
		},
	});

	if (!participant) {
		throw new Error("PARTICIPANT_NOT_FOUND");
	}

	// One camera track and one PCM track per participant per session. A
	// refreshed tab, a rejoin, or a retry whose first response was lost gets the
	// SAME row back and continues its sequence - instead of a second track that
	// the original never completes and that shows up as a duplicate output.
	if (resumable && !isScreenShare) {
		const isPcm = metadata.container === "pcm";
		const existing = await prisma.participantRecording.findFirst({
			where: {
				recordingSessionId,
				participantId,
				isScreenShare: false,
				type,
				container: isPcm ? "pcm" : { not: "pcm" },
			},
			orderBy: { createdAt: "desc" },
			include: PARTICIPANT_RECORDING_INCLUDE,
		});

		if (existing) {
			let recording = existing;
			// It was completed by the tab that left; this tab keeps recording into
			// it, so it's open again. Only while ACTIVE - nothing is finalized yet.
			if (isActive && existing.isComplete) {
				recording = await prisma.participantRecording.update({
					where: { id: existing.id },
					data: {
						isComplete: false,
						status: "UPLOADING",
						expectedSegments: null,
					},
					include: PARTICIPANT_RECORDING_INCLUDE,
				});
			}
			const resume: RecordingResume = {
				nextSequenceNumber: await nextSequenceNumber(existing.id),
				startOffsetMs: existing.startOffsetMs,
			};
			return { ...recording, resume };
		}
	}

	// Create participant recording and update participant's hasRecording flag
	const [recording] = await prisma.$transaction([
		prisma.participantRecording.create({
			data: {
				recordingSessionId,
				participantId,
				type,
				isScreenShare: isScreenShare ?? false,
				status: "UPLOADING",
				...metadata,
			},
			include: PARTICIPANT_RECORDING_INCLUDE,
		}),
		prisma.spaceParticipant.update({
			where: { id: participantId },
			data: { hasRecording: true },
		}),
	]);

	// Cloud-backed session and this is a screen-share track: the camera egress
	// never captures the screenshare tracks, so start a SECOND participant
	// egress in screenShare mode for it. This hook covers both a share active
	// at recording start and one begun mid-session - the client registers the
	// screen ParticipantRecording through here in both cases. Best-effort:
	// the local screen recording is unaffected if egress can't start.
	if (
		isActive &&
		isScreenShare &&
		type === "VIDEO" &&
		session.cloudBackup &&
		session.space?.livekitRoomName &&
		participant.livekitIdentity
	) {
		await startScreenShareCloudRecording({
			roomName: session.space.livekitRoomName,
			spaceId: session.spaceId,
			recordingSessionId,
			participantId: participant.id,
			livekitIdentity: participant.livekitIdentity,
			screenRecordingId: recording.id,
			hasAudio: data.hasAudio !== false,
		}).catch((error) =>
			console.error(
				`[Egress] screen cloud recording failed to start for ${recording.id}:`,
				error,
			),
		);
	}

	const resume: RecordingResume = {
		nextSequenceNumber: 0,
		startOffsetMs: recording.startOffsetMs,
	};
	return { ...recording, resume };
}

/**
 * Start a screenShare-mode participant egress and register its CLOUD
 * FinalOutput. Linked to the screen ParticipantRecording via
 * sourceRecordingId, which is how the UI pairs it with the screen row
 * (the camera cloud output has no sourceRecordingId).
 */
async function startScreenShareCloudRecording(params: {
	roomName: string;
	spaceId: string;
	recordingSessionId: string;
	participantId: string;
	livekitIdentity: string;
	screenRecordingId: string;
	hasAudio: boolean;
}): Promise<void> {
	const filepath = buildScreenCloudRecordingKey(
		params.spaceId,
		params.recordingSessionId,
		params.participantId,
		params.screenRecordingId,
	);

	const egressId = await startParticipantEgress({
		roomName: params.roomName,
		spaceId: params.spaceId,
		identity: params.livekitIdentity,
		filepath,
		screenShare: true,
	});

	if (!egressId) return;

	await prisma.finalOutput.create({
		data: {
			recordingSessionId: params.recordingSessionId,
			spaceId: params.spaceId,
			type: "PER_PARTICIPANT",
			mode: "MIXED",
			variant: "CLOUD",
			targetParticipantId: params.participantId,
			sourceRecordingId: params.screenRecordingId,
			masterKey: filepath,
			mimeType: "video/mp4",
			hasVideo: true,
			// Mirrors the local screen track: a share without system audio
			// produces an audio-less egress too, and offering an mp3 for it
			// would 400 at download time.
			hasAudio: params.hasAudio,
			status: "QUEUED",
			processingJobId: egressId,
		},
	});
}

/**
 * Flip a track to complete once every chunk the client reported recording
 * (0..expectedSegments-1) is registered - whichever of the /complete call or
 * the final chunk lands last. Both call this after their own write commits, so
 * at least one of them always sees the other's data. The conditional update
 * makes the flip (and its finalize trigger) happen exactly once.
 */
async function tryCompleteRecording(recordingId: string): Promise<boolean> {
	const rec = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			isComplete: true,
			status: true,
			expectedSegments: true,
			recordingSessionId: true,
			segments: { select: { sequenceNumber: true } },
			recordingSession: { select: { source: true } },
		},
	});
	if (!rec || rec.isComplete || rec.expectedSegments === null) return false;
	if (
		rec.segments.length < rec.expectedSegments ||
		!hasContiguousSegments(rec.segments, rec.expectedSegments)
	) {
		return false;
	}

	const flipped = await prisma.participantRecording.updateMany({
		where: { id: recordingId, isComplete: false },
		data: {
			isComplete: true,
			uploadedSegments: rec.segments.length,
			...(rec.status === "UPLOADING" ? { status: "UPLOADED" as const } : {}),
		},
	});
	if (flipped.count !== 1) return false;

	if (rec.recordingSession.source === "SCREEN_RECORDER") {
		void maybeFinalizeScreenSession(rec.recordingSessionId);
	} else {
		void requestStudioPreviews(recordingId);
		void requestStudioTranscript(recordingId);
		void maybeFinalizeSession(rec.recordingSessionId);
	}
	return true;
}

/**
 * The client reports how many chunks it RECORDED (not how many it managed to
 * upload) right when it stops, without waiting for its upload queue. The track
 * completes the moment the last of those chunks lands - however long a slow
 * uplink takes - instead of being cut off at whatever had arrived by a timeout.
 */
export async function markRecordingComplete(
	recordingId: string,
	expectedSegments: number,
	/** Largest frame size observed over the whole capture. A shared screen can
	 *  RESIZE mid-recording (tab switch, window resize), so the dimensions
	 *  snapshotted when the share started are not what finalization must
	 *  encode to. */
	observedSize?: { width?: number | null; height?: number | null },
) {
	const recording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			id: true,
			status: true,
			isComplete: true,
			expectedSegments: true,
			width: true,
			height: true,
		},
	});

	if (!recording) {
		throw new Error("RECORDING_NOT_FOUND");
	}

	// Never shrink: a tab that left early (or a retried call from an older tab)
	// can report fewer chunks than the tab that kept recording into this track.
	const requested = Math.max(0, Math.round(expectedSegments));
	const nextExpected = Math.max(recording.expectedSegments ?? 0, requested);
	const raised =
		recording.expectedSegments !== null &&
		nextExpected > recording.expectedSegments;

	// Keep the larger of (start snapshot, observed max) - never shrink, so the
	// finalizer downscales a grown surface instead of cropping it.
	const observedWidth = observedSize?.width ?? null;
	const observedHeight = observedSize?.height ?? null;
	const grew =
		observedWidth !== null &&
		observedHeight !== null &&
		observedWidth > 0 &&
		observedHeight > 0 &&
		observedWidth * observedHeight >
			(recording.width ?? 0) * (recording.height ?? 0);

	await prisma.participantRecording.update({
		where: { id: recordingId },
		data: {
			expectedSegments: nextExpected,
			...(grew ? { width: observedWidth, height: observedHeight } : {}),
			// More chunks are coming for a track that was complete but not yet
			// claimed by the finalizer - wait for them.
			...(raised && recording.isComplete && recording.status === "UPLOADED"
				? { isComplete: false, status: "UPLOADING" as const }
				: {}),
		},
	});

	await tryCompleteRecording(recordingId);

	const updatedRecording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		include: {
			participant: {
				select: {
					id: true,
					displayName: true,
				},
			},
			segments: {
				select: {
					id: true,
					sequenceNumber: true,
					status: true,
				},
				orderBy: { sequenceNumber: "asc" },
			},
		},
	});
	if (!updatedRecording) {
		throw new Error("RECORDING_NOT_FOUND");
	}
	return updatedRecording;
}

/**
 * React to a newly registered chunk: complete the track if it was the last one
 * missing, or - for a meeting track that already finalized - re-open it so a
 * straggler (a crashed tab's buffered chunks uploaded later) lands in the
 * master instead of being silently ignored.
 */
async function onSegmentArrived(
	recordingId: string,
	sequenceNumber: number,
): Promise<void> {
	const rec = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			isComplete: true,
			status: true,
			expectedSegments: true,
			recordingSessionId: true,
			recordingSession: { select: { source: true } },
		},
	});
	if (!rec) return;

	if (!rec.isComplete) {
		await tryCompleteRecording(recordingId);
		return;
	}

	// UPLOADED/PROCESSING tracks pick this chunk up in their pending/running
	// finalize (a running one re-checks for late chunks when it ends).
	if (rec.status !== "READY" && rec.status !== "FAILED") return;

	// Chunk objects already cleaned up: re-stitching would drop everything else.
	const cleaned = await prisma.recordingSegment.count({
		where: { participantRecordingId: recordingId, status: "PROCESSED" },
	});
	if (cleaned > 0) {
		console.warn(
			`[Recording] late chunk ${sequenceNumber} for ${recordingId} arrived after its chunks were cleaned up; keeping the existing master`,
		);
		return;
	}

	const reopened = await prisma.participantRecording.updateMany({
		where: { id: recordingId, status: { in: ["READY", "FAILED"] } },
		data: {
			status: "UPLOADED",
			expectedSegments: Math.max(rec.expectedSegments ?? 0, sequenceNumber + 1),
		},
	});
	if (
		reopened.count === 1 &&
		rec.recordingSession.source === "SCREEN_RECORDER"
	) {
		// A screen take is finalized as a whole: rebuild it with this chunk.
		console.log(
			`[Recording] late chunk ${sequenceNumber} for finalized screen track ${recordingId} - re-finalizing`,
		);
		await reopenScreenSession(rec.recordingSessionId);
		return;
	}
	if (reopened.count === 1) {
		console.log(
			`[Recording] late chunk ${sequenceNumber} for finalized ${recordingId} - re-finalizing`,
		);
		void requestTrackFinalize(rec.recordingSessionId, recordingId, {
			delayMs: STRAGGLER_FINALIZE_DELAY_MS,
		});
	}
}

// RecordingSegment Operations

export async function createSegment(data: CreateSegmentData) {
	const { participantRecordingId, ...segmentData } = data;

	// Verify participant recording exists
	const recording = await prisma.participantRecording.findUnique({
		where: { id: participantRecordingId },
		select: { id: true, uploadedSegments: true },
	});

	if (!recording) {
		throw new Error("RECORDING_NOT_FOUND");
	}

	try {
		// Create segment and increment uploadedSegments counter
		const [segment] = await prisma.$transaction([
			prisma.recordingSegment.create({
				data: {
					participantRecordingId,
					...segmentData,
					status: "UPLOADED",
				},
			}),
			prisma.participantRecording.update({
				where: { id: participantRecordingId },
				data: {
					uploadedSegments: { increment: 1 },
					lastChunkAt: new Date(),
				},
			}),
		]);

		// First chunk of a camera track → kick off an early poster thumbnail so
		// it's ready long before finalization. Fire-and-forget; never blocks the
		// upload. Screen shares are skipped (the card shows people, not screens).
		if (segmentData.sequenceNumber === 0) {
			void generateFirstChunkThumbnail(
				participantRecordingId,
				segmentData.assetKey,
			);
		}

		// Never fails the upload - the recovery sweep backstops completion.
		await onSegmentArrived(
			participantRecordingId,
			segmentData.sequenceNumber,
		).catch((error) =>
			console.error(
				`[Recording] post-chunk completion check failed for ${participantRecordingId}:`,
				error,
			),
		);

		if (segment.assetKey.includes(`/${participantRecordingId}/pcm/`)) {
			void requestStudioTranscript(
				participantRecordingId,
				segment.sequenceNumber,
			);
		}
		if (segment.previewPartStart !== null) {
			void requestStudioPreviews(
				participantRecordingId,
				segment.previewPartStart,
			);
		}
		return segment;
	} catch (error) {
		// Handle unique constraint violation (duplicate sequence number)
		if (error instanceof Error && error.message.includes("Unique constraint")) {
			const existing = await prisma.recordingSegment.findUnique({
				where: {
					participantRecordingId_sequenceNumber: {
						participantRecordingId,
						sequenceNumber: segmentData.sequenceNumber,
					},
				},
			});
			if (existing) {
				if (existing.assetKey.includes(`/${participantRecordingId}/pcm/`)) {
					void requestStudioTranscript(
						participantRecordingId,
						existing.sequenceNumber,
					);
				}
				if (existing.previewPartStart !== null) {
					void requestStudioPreviews(
						participantRecordingId,
						existing.previewPartStart,
					);
				}
				return existing;
			}
			throw new Error("DUPLICATE_SEQUENCE_NUMBER");
		}
		throw error;
	}
}

/**
 * Resolve the recording's context and, if it's a camera video track that
 * doesn't already have a thumbnail, generate one from its first chunk.
 */
async function generateFirstChunkThumbnail(
	participantRecordingId: string,
	chunkKey: string,
): Promise<void> {
	try {
		const rec = await prisma.participantRecording.findUnique({
			where: { id: participantRecordingId },
			select: {
				id: true,
				hasVideo: true,
				isScreenShare: true,
				participantId: true,
				thumbnailKey: true,
				recordingSession: { select: { id: true, spaceId: true } },
			},
		});

		if (
			!rec ||
			!rec.hasVideo ||
			rec.isScreenShare ||
			!rec.participantId ||
			rec.thumbnailKey ||
			!rec.recordingSession?.spaceId
		) {
			return;
		}

		await generateEarlyThumbnailFromChunk({
			chunkKey,
			spaceId: rec.recordingSession.spaceId,
			recordingSessionId: rec.recordingSession.id,
			participantId: rec.participantId,
			recordingId: rec.id,
		});
	} catch (error) {
		console.error("[Thumbnail] first-chunk thumbnail trigger failed:", error);
	}
}

export async function reconcileStaleRecordingSessions(): Promise<void> {
	const cutoff = new Date(Date.now() - STALE_RECORDING_UPLOAD_MS);
	// Reap ACTIVE sessions with no chunk upload inside the window - the clients
	// are gone (crashed tab, killed browser). Covers BOTH sources: an abandoned
	// session left ACTIVE keeps getting billed wall-clock time by the usage
	// sweep, so this is the billing backstop of last resort. Stopped raw (no
	// stopRecordingSession) on purpose: the dead stretch must NOT be metered.
	const abandoned = await prisma.recordingSession.findMany({
		where: {
			source: { in: ["SPACE", "SCREEN_RECORDER"] },
			status: "ACTIVE",
			startedAt: { lte: cutoff },
			participantRecordings: {
				none: { lastChunkAt: { gt: cutoff } },
			},
			// A paused take uploads nothing for as long as it's paused, but its
			// host's tab still heartbeats - only a silent one is abandoned.
			OR: [
				{ source: "SPACE", pausedAt: null },
				{ lastHeartbeatAt: null },
				{ lastHeartbeatAt: { lte: cutoff } },
			],
		},
		select: { id: true, spaceId: true, space: { select: { joinCode: true } } },
	});

	if (abandoned.length > 0) {
		const abandonedIds = abandoned.map((s) => s.id);
		const abandonedSpaceIds = abandoned
			.map((s) => s.spaceId)
			.filter((id): id is string => id !== null);

		console.warn(
			`[Recording] reaping ${abandoned.length} abandoned ACTIVE session(s): ${abandonedIds.join(", ")}`,
		);

		await prisma.$transaction([
			prisma.recordingSession.updateMany({
				where: { id: { in: abandonedIds }, status: "ACTIVE" },
				data: { status: "STOPPED", stoppedAt: new Date() },
			}),
			// Release the recording lock on any space still LIVE so the host can
			// start a fresh session.
			prisma.space.updateMany({
				where: { id: { in: abandonedSpaceIds }, recordingStatus: "RECORDING" },
				data: { recordingStatus: "STOPPED" },
			}),
		]);

		// Anyone still in the room (e.g. everyone's mic and camera were off)
		// stops and completes whatever they captured.
		for (const session of abandoned) {
			publishRecordingStopped(session.space?.joinCode, session.id);
		}
	}

	// Force-complete tracks whose client never reported (closed tab, lost
	// /complete) - but ONLY once they've stopped making upload progress. A slow
	// uplink still trickling chunks in long after the stop is not abandoned, and
	// cutting it off here is what used to truncate the end of recordings.
	const staleTrack = {
		isComplete: false,
		OR: [{ lastChunkAt: null }, { lastChunkAt: { lte: cutoff } }],
	};
	const sessions = await prisma.recordingSession.findMany({
		where: {
			source: { in: ["SPACE", "SCREEN_RECORDER"] },
			// READY is included on purpose: a late joiner whose client-side
			// /complete never lands (a swallowed request, or a closed tab) leaves
			// their track stuck isComplete:false. Meanwhile the first participant
			// to finish already flipped the session to READY, so without READY
			// here that stuck track would never be force-completed and would never
			// appear in the project.
			status: { in: ["STOPPED", "PROCESSING", "READY", "FAILED"] },
			stoppedAt: { lte: cutoff },
			participantRecordings: { some: staleTrack },
			OR: [
				{ requestSubmission: null },
				{ requestSubmission: { submittedAt: { not: null } } },
			],
		},
		select: {
			id: true,
			source: true,
			participantRecordings: {
				where: staleTrack,
				select: {
					id: true,
					expectedSegments: true,
					segments: { select: { sequenceNumber: true } },
				},
			},
		},
		take: 25,
	});

	for (const session of sessions) {
		for (const recording of session.participantRecordings) {
			// Keep a count the client did report, so the missing tail is recorded
			// as a gap instead of silently shrinking the expected length.
			const expectedSegments = Math.max(
				recording.expectedSegments ?? 0,
				observedExpectedSegments(recording.segments),
			);
			await prisma.participantRecording.updateMany({
				where: { id: recording.id, isComplete: false },
				data: {
					expectedSegments,
					uploadedSegments: recording.segments.length,
					isComplete: true,
					status: recording.segments.length > 0 ? "UPLOADED" : "FAILED",
					processingError:
						recording.segments.length > 0
							? null
							: "No segments uploaded before stale upload timeout",
				},
			});
		}

		if (session.source === "SCREEN_RECORDER") {
			await maybeFinalizeScreenSession(session.id);
		} else {
			await maybeFinalizeSession(session.id);
		}
	}

	// Backstop for per-track finalization: re-kick every meeting session with a
	// track still waiting (UPLOADED) or claimed (PROCESSING). Enqueueing is
	// deduped per track, so a track whose job is running is left alone, while
	// one whose worker died mid-encode (deploy, OOM, scale-down) is picked up
	// again instead of sitting in PROCESSING forever.
	//
	// READY is included on purpose: a late joiner finishes uploading AFTER the
	// first participant's track already flipped the session to READY. No time
	// cutoff - it's ready now.
	const stuck = await prisma.recordingSession.findMany({
		where: {
			source: "SPACE",
			status: { in: ["STOPPED", "PROCESSING", "READY", "FAILED"] },
			participantRecordings: {
				some: { status: { in: ["UPLOADED", "PROCESSING"] } },
			},
		},
		select: { id: true },
		take: 25,
	});

	for (const session of stuck) {
		await maybeFinalizeSession(session.id);
	}

	// Same backstop for screen takes, finalized as one job per session: every
	// track is in, but the take is still waiting or was claimed by a worker
	// that's gone.
	const stuckScreens = await prisma.recordingSession.findMany({
		where: {
			source: "SCREEN_RECORDER",
			status: { in: ["STOPPED", "PROCESSING"] },
			participantRecordings: { some: {}, every: { isComplete: true } },
		},
		select: { id: true },
		take: 25,
	});

	for (const session of stuckScreens) {
		await recoverScreenFinalize(session.id).catch((error) =>
			console.error(
				`[Recording] screen finalize recovery failed for ${session.id}:`,
				error,
			),
		);
	}

	await cleanupFinalizedChunks();
}

/**
 * Delete the raw chunk objects of tracks (meeting and screen) that finalized and then saw
 * no activity for a day. Deferred (not done at finalize) so a straggler chunk
 * can still rebuild a fuller master in the meantime. Cleaned segments are
 * marked PROCESSED, which also tells a later straggler not to re-stitch.
 */
async function cleanupFinalizedChunks(): Promise<void> {
	const cutoff = new Date(Date.now() - CHUNK_RETENTION_AFTER_FINALIZE_MS);
	const recordings = await prisma.participantRecording.findMany({
		where: {
			status: "READY",
			updatedAt: { lte: cutoff },
			OR: [{ lastChunkAt: null }, { lastChunkAt: { lte: cutoff } }],
			segments: { some: { status: "UPLOADED" } },
		},
		select: {
			id: true,
			segments: {
				where: { status: "UPLOADED" },
				select: { id: true, assetKey: true },
			},
		},
		take: 10,
	});

	for (const recording of recordings) {
		try {
			await deleteTrackChunks(recording);
		} catch (error) {
			console.error(
				`[Recording] chunk cleanup failed for ${recording.id} (will retry):`,
				error,
			);
		}
	}
}

// Authorization Helpers

export async function canAccessRecordingSession(
	sessionId: string,
	userId: string,
): Promise<boolean> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			userId: true,
			space: {
				select: {
					hostId: true,
					participants: {
						where: { userId },
						select: { id: true },
					},
				},
			},
		},
	});

	if (!session) return false;

	// SCREEN_RECORDER sessions: only the owning user can access.
	if (!session.space) return session.userId === userId;

	// Host can always access
	if (session.space.hostId === userId) return true;

	// Participant can access
	return session.space.participants.length > 0;
}

export async function getRecordingOwnerParticipantId(
	recordingId: string,
): Promise<string | null> {
	const recording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: { participantId: true },
	});

	return recording?.participantId ?? null;
}

/**
 * Resolve everything needed to build a deterministic storage key for a chunk:
 * the owning participant, the recording session, and the space.
 */
export async function getRecordingStorageContext(recordingId: string): Promise<{
	participantId: string;
	recordingSessionId: string;
	spaceId: string;
} | null> {
	const recording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			participantId: true,
			recordingSessionId: true,
			recordingSession: { select: { spaceId: true } },
		},
	});

	if (
		!recording ||
		!recording.participantId ||
		!recording.recordingSession.spaceId
	) {
		return null;
	}

	return {
		participantId: recording.participantId,
		recordingSessionId: recording.recordingSessionId,
		spaceId: recording.recordingSession.spaceId,
	};
}

export async function deleteSpaceRecordingSession(
	sessionId: string,
	userId: string,
): Promise<{ deleted: true }> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			id: true,
			source: true,
			spaceId: true,
			userId: true,
			space: { select: { hostId: true } },
		},
	});

	if (!session || session.source !== "SPACE" || !session.space) {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (session.space.hostId !== userId) {
		throw new Error("FORBIDDEN");
	}

	await purgeRecordingSessionCascade(sessionId);

	return { deleted: true };
}

/** Change a Space recording's title and/or description (host only). */
export async function updateSpaceRecordingSession(
	sessionId: string,
	userId: string,
	changes: { title?: string; description?: string | null },
) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			id: true,
			source: true,
			space: { select: { hostId: true } },
		},
	});

	if (!session || session.source !== "SPACE" || !session.space) {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (session.space.hostId !== userId) {
		throw new Error("FORBIDDEN");
	}

	return await prisma.recordingSession.update({
		where: { id: sessionId },
		data: changes,
		select: { id: true, spaceId: true, title: true, description: true },
	});
}

// Share links + comments (screen recorder)

/** Unguessable public link id. 192 bits of entropy - the token IS the auth. */
function generateShareToken(): string {
	return randomBytes(24).toString("base64url");
}

async function assertScreenSessionOwner(sessionId: string, userId: string) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { id: true, source: true, userId: true, shareToken: true },
	});

	if (!session || session.source !== "SCREEN_RECORDER") {
		throw new Error("SESSION_NOT_FOUND");
	}
	if (session.userId !== userId) {
		throw new Error("FORBIDDEN");
	}
	return session;
}

async function assertSpaceSessionOwner(sessionId: string, userId: string) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			id: true,
			source: true,
			shareToken: true,
			space: { select: { hostId: true } },
		},
	});

	if (!session || session.source !== "SPACE" || !session.space) {
		throw new Error("SESSION_NOT_FOUND");
	}
	if (session.space.hostId !== userId) throw new Error("FORBIDDEN");
	return session;
}

/**
 * Turn on public sharing and return the token. Idempotent: an already-shared
 * session keeps its existing token, so re-opening the dialog never invalidates
 * a link the owner already sent out.
 */
export async function enableScreenRecordingShare(
	sessionId: string,
	userId: string,
): Promise<{ shareToken: string }> {
	const session = await assertScreenSessionOwner(sessionId, userId);
	if (session.shareToken) return { shareToken: session.shareToken };

	const updated = await prisma.recordingSession.update({
		where: { id: sessionId },
		data: { shareToken: generateShareToken(), sharedAt: new Date() },
		select: { shareToken: true },
	});
	return { shareToken: updated.shareToken as string };
}

/** Revoke the link. Any URL already handed out stops working immediately. */
export async function disableScreenRecordingShare(
	sessionId: string,
	userId: string,
): Promise<void> {
	await assertScreenSessionOwner(sessionId, userId);
	await prisma.recordingSession.update({
		where: { id: sessionId },
		data: { shareToken: null, sharedAt: null },
	});
}

/** Enable a public share link for one host-owned Space recording session. */
export async function enableSpaceRecordingShare(
	sessionId: string,
	userId: string,
): Promise<{ shareToken: string }> {
	const session = await assertSpaceSessionOwner(sessionId, userId);
	if (session.shareToken) return { shareToken: session.shareToken };

	const updated = await prisma.recordingSession.update({
		where: { id: sessionId },
		data: { shareToken: generateShareToken(), sharedAt: new Date() },
		select: { shareToken: true },
	});
	return { shareToken: updated.shareToken as string };
}

/** Revoke a Space recording's public link immediately. */
export async function disableSpaceRecordingShare(
	sessionId: string,
	userId: string,
): Promise<void> {
	await assertSpaceSessionOwner(sessionId, userId);
	await prisma.recordingSession.update({
		where: { id: sessionId },
		data: { shareToken: null, sharedAt: null },
	});
}

interface SharedSpaceTrack {
	id: string;
	title: string;
	mimeType: string | null;
	durationMs: number | null;
	width: number | null;
	height: number | null;
	fps: number | null;
	bitrate: number | null;
	hasVideo: boolean;
	hasAudio: boolean;
	/** Screen-share tracks carry only the (lossy) system sound, so they never
	 *  offer a lossless WAV download. */
	isScreenShare: boolean;
	/** The normal track master, plus its optional aligned/cloud counterparts. */
	alignedOutputId: string | null;
	cloudOutputId: string | null;
	cloudHasVideo: boolean;
	cloudHasAudio: boolean;
}

interface SharedOutputMeta {
	fileType: string | null;
	durationMs: number | null;
	width: number | null;
	height: number | null;
	fps: number | null;
}

interface SharedRecordingView {
	id: string;
	source: "SCREEN_RECORDER" | "SPACE";
	title: string | null;
	description: string | null;
	status: string;
	startedAt: Date;
	stoppedAt: Date | null;
	ownerName: string | null;
	/** Output kinds that exist, WITHOUT their storage keys. */
	kinds: string[];
	/** Per-kind playback facts (no keys): file type, length, size, rate. */
	outputs: Record<string, SharedOutputMeta>;
	/** Ready, playable Space tracks. Empty for a screen-recorder session. */
	tracks: SharedSpaceTrack[];
}

/**
 * Public read of a shared recording. Deliberately returns no storage keys, no
 * owner id, and nothing about the session's internals - just what the share
 * page renders. Only READY sessions resolve: a link handed out early must not
 * expose a half-finalized recording.
 */
export async function getSharedRecording(
	token: string,
): Promise<SharedRecordingView | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { shareToken: token },
		select: {
			id: true,
			source: true,
			title: true,
			description: true,
			status: true,
			startedAt: true,
			stoppedAt: true,
			outputs: true,
			user: { select: { name: true } },
			space: {
				select: {
					title: true,
					description: true,
					host: { select: { name: true } },
				},
			},
			finalOutputs: {
				where: { status: "READY", masterKey: { not: null } },
				select: {
					id: true,
					type: true,
					variant: true,
					mimeType: true,
					durationMs: true,
					width: true,
					height: true,
					fps: true,
					bitrate: true,
					hasVideo: true,
					hasAudio: true,
					targetParticipantId: true,
					sourceRecordingId: true,
					sourceRecording: {
						select: {
							isScreenShare: true,
							participant: {
								select: {
									id: true,
									displayName: true,
									user: { select: { name: true } },
								},
							},
						},
					},
				},
			},
		},
	});

	if (!session) return null;

	const outputs =
		(session.outputs as Record<
			string,
			{
				key?: string;
				durationMs?: number;
				width?: number;
				height?: number;
				fps?: number;
			}
		> | null) ?? {};
	const kinds = Object.entries(outputs)
		.filter(([, value]) => Boolean(value?.key))
		.map(([kind]) => kind);
	const outputMeta: Record<string, SharedOutputMeta> = {};
	if (session.source === "SCREEN_RECORDER") {
		for (const kind of kinds) {
			const output = outputs[kind];
			outputMeta[kind] = {
				fileType: /\.(\w+)$/.exec(output?.key ?? "")?.[1] ?? null,
				durationMs: output?.durationMs ?? null,
				width: output?.width ?? null,
				height: output?.height ?? null,
				fps: output?.fps ?? null,
			};
		}
	}

	const tracks: SharedSpaceTrack[] = [];
	if (session.source === "SPACE") {
		// This deliberately mirrors the Space project's track grouping: one row per
		// participant recording, with aligned/cloud files as download variants.
		const participantOutputs = session.finalOutputs.filter(
			(output) => output.type === "PER_PARTICIPANT",
		);
		// Camera cloud egresses are keyed by participant (they have no source
		// recording); screen cloud egresses are keyed by the screen recording
		// they were started for, so each pairs with its own screen row.
		const cloudByParticipant = new Map<
			string,
			(typeof participantOutputs)[number]
		>();
		const cloudBySourceRecording = new Map<
			string,
			(typeof participantOutputs)[number]
		>();
		for (const output of participantOutputs) {
			if (output.variant !== "CLOUD") continue;
			if (output.sourceRecordingId) {
				cloudBySourceRecording.set(output.sourceRecordingId, output);
			} else if (
				output.targetParticipantId &&
				!cloudByParticipant.has(output.targetParticipantId)
			) {
				cloudByParticipant.set(output.targetParticipantId, output);
			}
		}

		const localOutputs = participantOutputs.filter(
			(output) => output.variant !== "CLOUD",
		);
		const videoOutputs = localOutputs.filter((output) => output.hasVideo);
		const visibleOutputs =
			videoOutputs.length > 0 ? videoOutputs : localOutputs;
		const groups = new Map<string, typeof participantOutputs>();
		for (const output of visibleOutputs) {
			const key = output.sourceRecordingId ?? output.id;
			const group = groups.get(key) ?? [];
			group.push(output);
			groups.set(key, group);
		}

		const addTrack = (
			primary: (typeof participantOutputs)[number],
			variants: typeof participantOutputs,
			index: number,
			cloud?: (typeof participantOutputs)[number],
		) => {
			const participant = primary.sourceRecording?.participant;
			const name = participant?.displayName || participant?.user?.name;
			const aligned = variants.find((output) => output.variant === "ALIGNED");
			tracks.push({
				id: primary.id,
				title: `${name || `Participant ${index + 1}`}${
					primary.sourceRecording?.isScreenShare ? " · Screen share" : ""
				}`,
				mimeType: primary.mimeType,
				durationMs: primary.durationMs,
				width: primary.width,
				height: primary.height,
				fps: primary.fps,
				bitrate: primary.bitrate,
				hasVideo: !!primary.hasVideo,
				hasAudio: !!primary.hasAudio,
				isScreenShare: !!primary.sourceRecording?.isScreenShare,
				alignedOutputId: aligned?.id ?? null,
				cloudOutputId: cloud?.id ?? null,
				cloudHasVideo: !!cloud?.hasVideo,
				cloudHasAudio: !!cloud?.hasAudio,
			});
		};

		let index = 0;
		const coveredParticipants = new Set<string>();
		for (const variants of groups.values()) {
			const primary =
				variants.find((output) => output.variant === "RAW") ?? variants[0];
			if (!primary) continue;
			index += 1;
			const participantId =
				primary.sourceRecording?.participant?.id ?? primary.targetParticipantId;
			if (participantId) coveredParticipants.add(participantId);
			// Screen rows get their own screenShare egress (never the camera
			// composite); camera rows get the participant-keyed camera egress.
			const cloud = primary.sourceRecording?.isScreenShare
				? primary.sourceRecordingId
					? cloudBySourceRecording.get(primary.sourceRecordingId)
					: undefined
				: participantId
					? cloudByParticipant.get(participantId)
					: undefined;
			addTrack(primary, variants, index, cloud);
		}
		for (const [participantId, cloud] of cloudByParticipant) {
			if (coveredParticipants.has(participantId)) continue;
			index += 1;
			addTrack(cloud, [cloud], index);
		}
	}

	return {
		id: session.id,
		source: session.source,
		title: session.title ?? session.space?.title ?? null,
		// The recording's own description only - never the project's.
		description: session.description ?? null,
		status: session.status,
		startedAt: session.startedAt,
		stoppedAt: session.stoppedAt,
		ownerName: session.user?.name ?? session.space?.host?.name ?? null,
		kinds: session.source === "SCREEN_RECORDER" ? kinds : [],
		outputs: outputMeta,
		tracks,
	};
}

/** Resolve a share token to the stored key for one output kind. */
export async function getSharedOutputKey(
	token: string,
	kind: string,
): Promise<{ key: string; title: string | null } | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { shareToken: token },
		select: { source: true, title: true, outputs: true },
	});

	if (!session || session.source !== "SCREEN_RECORDER") return null;

	const outputs =
		(session.outputs as Record<string, { key?: string }> | null) ?? {};
	const key = outputs[kind]?.key;
	if (!key) return null;
	return { key, title: session.title };
}

/** Session id behind a share token, or null when the link is dead/revoked. */
export async function getSessionIdByShareToken(
	token: string,
): Promise<string | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { shareToken: token },
		select: { id: true, source: true },
	});
	return session?.id ?? null;
}

/** Resolve a public Space share token to a playable final-output key. */
export async function getSharedFinalOutputKey(
	token: string,
	outputId: string,
): Promise<{
	key: string;
	title: string | null;
	hasVideo: boolean;
	hasAudio: boolean;
	audioWavKey: string | null;
} | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { shareToken: token },
		select: {
			source: true,
			title: true,
			finalOutputs: {
				where: { id: outputId, status: "READY", masterKey: { not: null } },
				select: {
					masterKey: true,
					hasVideo: true,
					hasAudio: true,
					audioWavKey: true,
				},
			},
		},
	});
	if (!session || session.source !== "SPACE") return null;
	const output = session.finalOutputs[0];
	const key = output?.masterKey;
	return key
		? {
				key,
				title: session.title,
				hasVideo: !!output.hasVideo,
				hasAudio: !!output.hasAudio,
				audioWavKey: output.audioWavKey,
			}
		: null;
}

export async function listRecordingComments(sessionId: string) {
	return await prisma.recordingComment.findMany({
		where: { recordingSessionId: sessionId },
		select: {
			id: true,
			authorName: true,
			body: true,
			timestampMs: true,
			parentId: true,
			editedAt: true,
			createdAt: true,
			user: { select: { id: true, avatar: true } },
		},
		orderBy: { createdAt: "asc" },
		take: 500,
	});
}

export const COMMENT_MAX_LENGTH = 2000;

/** A client-sent playback position, or null when absent or nonsense. */
export function parseCommentTimestamp(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	if (value < 0 || value > 24 * 60 * 60 * 1000) return null;
	return Math.round(value);
}
export const COMMENT_AUTHOR_MAX_LENGTH = 80;

export async function createRecordingComment(data: {
	sessionId: string;
	userId: string | null;
	authorName: string;
	body: string;
	timestampMs: number | null;
	parentId: string | null;
}) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: data.sessionId },
		select: { id: true },
	});
	if (!session) throw new Error("SESSION_NOT_FOUND");

	// A reply quotes one message, which must belong to the same recording.
	if (data.parentId) {
		const parent = await prisma.recordingComment.findUnique({
			where: { id: data.parentId },
			select: { recordingSessionId: true },
		});
		if (!parent || parent.recordingSessionId !== data.sessionId) {
			throw new Error("PARENT_NOT_FOUND");
		}
	}

	return await prisma.recordingComment.create({
		data: {
			recordingSessionId: data.sessionId,
			userId: data.userId,
			authorName: data.authorName.slice(0, COMMENT_AUTHOR_MAX_LENGTH),
			body: data.body.slice(0, COMMENT_MAX_LENGTH),
			timestampMs: data.timestampMs,
			parentId: data.parentId,
		},
		select: {
			id: true,
			authorName: true,
			body: true,
			timestampMs: true,
			parentId: true,
			editedAt: true,
			createdAt: true,
			user: { select: { id: true, avatar: true } },
		},
	});
}

/** Edit a comment's text. Only its (signed-in) author may. */
export async function updateRecordingComment(
	commentId: string,
	userId: string,
	body: string,
) {
	const comment = await prisma.recordingComment.findUnique({
		where: { id: commentId },
		select: { userId: true },
	});
	if (!comment) throw new Error("COMMENT_NOT_FOUND");
	if (!comment.userId || comment.userId !== userId) {
		throw new Error("FORBIDDEN");
	}

	return await prisma.recordingComment.update({
		where: { id: commentId },
		data: { body: body.slice(0, COMMENT_MAX_LENGTH), editedAt: new Date() },
		select: {
			id: true,
			recordingSessionId: true,
			authorName: true,
			body: true,
			timestampMs: true,
			parentId: true,
			editedAt: true,
			createdAt: true,
			user: { select: { id: true, avatar: true } },
		},
	});
}

/**
 * Delete a comment. The comment's author may remove their own; the recording's
 * owner may remove any comment on their recording (moderation).
 */
export async function deleteRecordingComment(
	commentId: string,
	userId: string,
): Promise<void> {
	const comment = await prisma.recordingComment.findUnique({
		where: { id: commentId },
		select: {
			id: true,
			userId: true,
			recordingSession: { select: { userId: true } },
		},
	});

	if (!comment) throw new Error("COMMENT_NOT_FOUND");

	const isAuthor = !!comment.userId && comment.userId === userId;
	const isOwner = comment.recordingSession.userId === userId;
	if (!isAuthor && !isOwner) throw new Error("FORBIDDEN");

	await prisma.recordingComment.delete({ where: { id: commentId } });
}

/** Rename a SCREEN_RECORDER session; ownership is the session's userId. */
/** Change a screen recording's title and/or description (owner only). */
export async function updateScreenRecordingSession(
	sessionId: string,
	userId: string,
	changes: { title?: string; description?: string | null },
) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { id: true, source: true, userId: true },
	});

	if (!session || session.source !== "SCREEN_RECORDER") {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (session.userId !== userId) {
		throw new Error("FORBIDDEN");
	}

	return await prisma.recordingSession.update({
		where: { id: sessionId },
		data: changes,
		select: { id: true, title: true, description: true },
	});
}

// Screen Recorder Operations (single user, no space / participant)

interface StartScreenSessionData {
	userId: string;
	spaceRecordingSessionId: string;
	title?: string;
	description?: string;
	composition?: unknown;
}

export async function startScreenRecordingSession(
	data: StartScreenSessionData,
) {
	const { userId, spaceRecordingSessionId, title, description, composition } =
		data;

	// Pinned to the user's infra as of now (see infra-service). Throws
	// USAGE_EXHAUSTED when that side's metered credit is spent.
	const selfHosted = await isSelfHostActive(userId);
	const entitlements = await assertCanRecord(userId, selfHosted);

	return await prisma.recordingSession.create({
		data: {
			source: "SCREEN_RECORDER",
			userId,
			selfHosted,
			// The plan's ceilings, stamped so screen finalization enforces the
			// limits the recording was made under. targetFps is a CAP here (the
			// screen recorder keeps its capture rate up to it), not a CFR target.
			videoResolution: entitlements.maxVideoHeight,
			targetFps: entitlements.maxFps,
			audioSampleRate: entitlements.maxAudioSampleRate,
			spaceRecordingSessionId,
			title: title?.trim() || null,
			description: description?.trim() || null,
			composition: composition as never,
			status: "ACTIVE",
			startedAt: new Date(),
		},
	});
}

/**
 * An uploaded video file (not a live capture). Created already STOPPED with
 * its one VIDEO track, so the regular screen pipeline takes over: the client
 * uploads the file in chunks through the screen segment endpoints, marks the
 * track complete, and finalization encodes it into the take's `screen` output.
 * Nothing is metered while the file uploads - finalization bills the video's
 * real length (reconcileRecordedSeconds).
 */
export class UploadTooLargeError extends Error {
	constructor(readonly maxBytes: number) {
		super("UPLOAD_TOO_LARGE");
	}
}

export async function startScreenUploadSession(
	data: {
		userId: string;
		spaceRecordingSessionId: string;
		title: string;
		container: string;
		sizeBytes: number;
		width?: number | null;
		height?: number | null;
	},
	db: Prisma.TransactionClient = prisma,
) {
	const { userId, spaceRecordingSessionId, title, container } = data;

	const selfHosted = await isSelfHostActive(userId);
	const entitlements = await assertCanRecord(userId, selfHosted);
	// Paid access is independent of storage. Each infrastructure has its own size cap.
	if (!entitlements.videoUpload) throw new Error("UPLOAD_REQUIRES_PRO");
	if (data.sizeBytes > entitlements.maxUploadBytes) {
		throw new UploadTooLargeError(entitlements.maxUploadBytes);
	}
	const now = new Date();

	return await db.recordingSession.create({
		data: {
			source: "SCREEN_RECORDER",
			uploaded: true,
			userId,
			selfHosted,
			videoResolution: entitlements.maxVideoHeight,
			targetFps: entitlements.maxFps,
			audioSampleRate: entitlements.maxAudioSampleRate,
			spaceRecordingSessionId,
			title: title.trim() || null,
			status: "STOPPED",
			startedAt: now,
			stoppedAt: now,
			lastMeteredAt: now,
			participantRecordings: {
				create: {
					type: "VIDEO",
					isScreenShare: true,
					status: "UPLOADING",
					container,
					hasAudio: true,
					hasVideo: true,
					width: data.width ?? null,
					height: data.height ?? null,
				},
			},
		},
		include: { participantRecordings: { select: { id: true } } },
	});
}

export async function stopScreenRecordingSession(
	sessionId: string,
	userId: string,
) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { id: true, status: true, source: true, userId: true },
	});

	if (
		!session ||
		session.source !== "SCREEN_RECORDER" ||
		session.userId !== userId
	) {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (session.status !== "ACTIVE") {
		throw new Error("SESSION_NOT_ACTIVE");
	}

	// Final meter tick before the session leaves ACTIVE.
	await meterSessionById(sessionId).catch((error) =>
		console.error(
			`[Usage] final meter on stop failed for ${sessionId}:`,
			error,
		),
	);

	return await prisma.recordingSession.update({
		where: { id: sessionId },
		data: { status: "STOPPED", stoppedAt: new Date(), pausedAt: null },
		include: {
			participantRecordings: {
				select: {
					id: true,
					type: true,
					status: true,
					uploadedSegments: true,
				},
			},
		},
	});
}

/**
 * Pause or resume a live screen take's meter (the recorder itself pauses on
 * the client). Ownership is the session's userId.
 */
export async function setScreenSessionPaused(
	sessionId: string,
	userId: string,
	paused: boolean,
): Promise<void> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { status: true, source: true, userId: true },
	});

	if (
		!session ||
		session.source !== "SCREEN_RECORDER" ||
		session.userId !== userId
	) {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (session.status !== "ACTIVE") {
		throw new Error("SESSION_NOT_ACTIVE");
	}

	if (paused) {
		await pauseSessionMetering(sessionId);
	} else {
		await resumeSessionMetering(sessionId);
	}
}

interface CreateScreenRecordingData {
	recordingSessionId: string;
	userId: string;
	type: RecordingType;
	isScreenShare?: boolean;
	container?: string;
	codec?: string;
	width?: number;
	height?: number;
	fps?: number;
	bitrate?: number;
	sampleRate?: number;
	channels?: number;
	hasAudio?: boolean;
	hasVideo?: boolean;
}

export async function createScreenRecording(data: CreateScreenRecordingData) {
	const { recordingSessionId, userId, type, isScreenShare, ...metadata } = data;

	const session = await prisma.recordingSession.findUnique({
		where: { id: recordingSessionId },
		select: { id: true, status: true, source: true, userId: true },
	});

	if (
		!session ||
		session.source !== "SCREEN_RECORDER" ||
		session.userId !== userId
	) {
		throw new Error("SESSION_NOT_FOUND");
	}

	if (session.status !== "ACTIVE") {
		throw new Error("SESSION_NOT_ACTIVE");
	}

	// participantId stays null - ownership is the session's userId.
	return await prisma.participantRecording.create({
		data: {
			recordingSessionId,
			type,
			isScreenShare: isScreenShare ?? false,
			status: "UPLOADING",
			...metadata,
		},
	});
}

export async function markScreenRecordingComplete(
	recordingId: string,
	userId: string,
	expectedSegments: number,
	/** Largest frame size observed over the whole capture. A shared surface can
	 *  RESIZE mid-recording (tab switch, window resize), so the dimensions
	 *  snapshotted at start are not what finalization must encode to. */
	observedSize?: { width?: number | null; height?: number | null },
) {
	const recording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			recordingSession: { select: { source: true, userId: true } },
		},
	});

	if (
		!recording ||
		recording.recordingSession.source !== "SCREEN_RECORDER" ||
		recording.recordingSession.userId !== userId
	) {
		throw new Error("RECORDING_NOT_FOUND");
	}

	// Same rules as a meeting track: the client reports how many chunks it
	// RECORDED, and the track completes when the last of them lands - never at
	// whatever had uploaded by the time it called.
	return markRecordingComplete(recordingId, expectedSegments, observedSize);
}

/**
 * Count one open of a shared recording's page. The owner watching their own
 * link doesn't count. Returns false when the link is dead or not ready.
 */
export async function recordSharedView(
	token: string,
	viewerUserId: string | null,
): Promise<boolean> {
	const { count } = await prisma.recordingSession.updateMany({
		where: {
			shareToken: token,
			status: "READY",
			...(viewerUserId ? { NOT: { userId: viewerUserId } } : {}),
		},
		data: { viewCount: { increment: 1 } },
	});
	return count > 0;
}

/** List a user's screen recordings, newest first. */
export async function listScreenRecordings(userId: string) {
	const sessions = await prisma.recordingSession.findMany({
		where: {
			source: "SCREEN_RECORDER",
			userId,
			OR: [
				{ requestSubmission: null },
				{ requestSubmission: { submittedAt: { not: null } } },
			],
		},
		select: {
			id: true,
			title: true,
			description: true,
			status: true,
			startedAt: true,
			stoppedAt: true,
			selfHosted: true,
			outputs: true,
			uploaded: true,
			shareToken: true,
			viewCount: true,
			createdAt: true,
			_count: { select: { comments: true } },
		},
		orderBy: { startedAt: "desc" },
	});
	const expiryFor = await recordingExpiryForOwner(prisma, userId);
	return sessions.map((session) => {
		const { selfHosted, ...recording } = session;
		return { ...recording, retentionExpiresAt: expiryFor(session) };
	});
}

/** A screen session's outputs, scoped to its owner. */
export async function getScreenSessionForUser(
	sessionId: string,
	userId: string,
) {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { source: true, userId: true, title: true, outputs: true },
	});
	if (
		!session ||
		session.source !== "SCREEN_RECORDER" ||
		session.userId !== userId
	) {
		return null;
	}
	return session;
}

/** Owner userId for a SCREEN_RECORDER participant recording (else null). */
export async function getScreenRecordingOwnerUserId(
	recordingId: string,
): Promise<string | null> {
	const recording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			recordingSession: { select: { source: true, userId: true } },
		},
	});

	if (!recording || recording.recordingSession.source !== "SCREEN_RECORDER") {
		return null;
	}

	return recording.recordingSession.userId ?? null;
}

/** Resolve {userId, recordingSessionId} for building a screen chunk key. */
export async function getScreenRecordingStorageContext(
	recordingId: string,
): Promise<{
	userId: string;
	recordingSessionId: string;
} | null> {
	const recording = await prisma.participantRecording.findUnique({
		where: { id: recordingId },
		select: {
			recordingSessionId: true,
			recordingSession: { select: { source: true, userId: true } },
		},
	});

	if (
		!recording ||
		recording.recordingSession.source !== "SCREEN_RECORDER" ||
		!recording.recordingSession.userId
	) {
		return null;
	}

	return {
		userId: recording.recordingSession.userId,
		recordingSessionId: recording.recordingSessionId,
	};
}

export async function deleteScreenRecordingSession(
	sessionId: string,
	userId: string,
): Promise<{ deleted: true }> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			id: true,
			source: true,
			spaceId: true,
			userId: true,
		},
	});

	if (
		!session ||
		session.source !== "SCREEN_RECORDER" ||
		session.userId !== userId
	) {
		throw new Error("SESSION_NOT_FOUND");
	}

	await purgeRecordingSessionCascade(sessionId);

	return { deleted: true };
}
