import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "../db/index.ts";
import { getEntitlements } from "./entitlements-service.ts";
import {
	UploadTooLargeError,
	deleteScreenRecordingSession,
	startScreenUploadSession,
} from "./recording-service.ts";
import { maybeFinalizeScreenSession } from "./screen-finalization-service.ts";
import {
	MAX_SEGMENT_BYTES,
	UPLOAD_FILE_EXTS,
	buildScreenSegmentKey,
	objectSize,
	presignPut,
} from "./storage-service.ts";

const REQUEST_LIFETIME = 7 * 24 * 60 * 60 * 1000;
const SUBMISSION_LIFETIME = 30 * 60 * 1000;
const SIGNED_UPLOAD_LIFETIME = 10 * 60 * 1000;
const MAX_SUBMISSIONS = 30;
const CONTENT_TYPE = "application/octet-stream";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const SUBMISSION_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class RecordingRequestError extends Error {
	constructor(
		public readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function requiredText(value: unknown, label: string, maxLength: number) {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed || trimmed.length > maxLength) {
		throw new RecordingRequestError(
			400,
			`${label} must be between 1 and ${maxLength} characters.`,
		);
	}
	return trimmed;
}

function unavailable() {
	return new RecordingRequestError(
		410,
		"This recording request is no longer accepting submissions.",
	);
}

function missing() {
	return new RecordingRequestError(404, "Recording request not found.");
}

function validateToken(token: string) {
	if (!TOKEN_PATTERN.test(token)) throw missing();
}

function validateSubmissionId(id: unknown): asserts id is string {
	if (typeof id !== "string" || !SUBMISSION_ID_PATTERN.test(id)) {
		throw new RecordingRequestError(400, "Invalid submission ID.");
	}
}

export async function createRecordingRequest(
	ownerId: string,
	input: { title: unknown; prompt: unknown },
) {
	if (!(await getEntitlements(ownerId)).videoUpload) {
		throw new RecordingRequestError(
			403,
			"Creating recording requests requires Pro or Self-host.",
		);
	}
	return prisma.recordingRequest.create({
		data: {
			ownerId,
			title: requiredText(input.title, "Title", 120),
			prompt: requiredText(input.prompt, "Prompt", 2000),
			token: randomBytes(24).toString("base64url"),
			expiresAt: new Date(Date.now() + REQUEST_LIFETIME),
		},
	});
}

export async function listRecordingRequests(ownerId: string) {
	const requests = await prisma.recordingRequest.findMany({
		where: { ownerId },
		orderBy: { createdAt: "desc" },
		select: {
			id: true,
			token: true,
			title: true,
			prompt: true,
			createdAt: true,
			closedAt: true,
			expiresAt: true,
			reservedSlots: true,
			submissions: {
				where: { submittedAt: { not: null } },
				orderBy: { submittedAt: "desc" },
				select: {
					id: true,
					guestName: true,
					submittedAt: true,
					recordingSession: { select: { id: true, status: true } },
				},
			},
		},
	});
	const now = new Date();
	return requests.map(({ reservedSlots, ...request }) => ({
		...request,
		status: request.closedAt
			? "Closed"
			: request.expiresAt <= now
				? "Expired"
				: reservedSlots >= MAX_SUBMISSIONS
					? "Full"
					: "Open",
	}));
}

export async function closeRecordingRequest(ownerId: string, id: string) {
	await prisma.recordingRequest.updateMany({
		where: { ownerId, id, closedAt: null },
		data: { closedAt: new Date() },
	});
	const request = await prisma.recordingRequest.findFirst({
		where: { ownerId, id },
		select: { id: true, closedAt: true },
	});
	if (!request) throw missing();
	return request;
}

export async function getPublicRecordingRequest(token: string) {
	validateToken(token);
	const request = await prisma.recordingRequest.findUnique({
		where: { token },
		select: {
			title: true,
			prompt: true,
			expiresAt: true,
			closedAt: true,
			reservedSlots: true,
		},
	});
	if (!request) throw missing();
	if (
		request.closedAt ||
		request.expiresAt <= new Date() ||
		request.reservedSlots >= MAX_SUBMISSIONS
	) {
		throw unavailable();
	}
	return {
		title: request.title,
		prompt: request.prompt,
		maxBytes: MAX_SEGMENT_BYTES,
	};
}

export async function startRecordingRequestSubmission(
	token: string,
	input: {
		id: unknown;
		guestName: unknown;
		extension: unknown;
		sizeBytes: unknown;
	},
) {
	validateToken(token);
	const { id, extension, sizeBytes } = input;
	validateSubmissionId(id);
	const guestName = requiredText(input.guestName, "Name", 100);
	if (typeof extension !== "string" || !UPLOAD_FILE_EXTS.has(extension)) {
		throw new RecordingRequestError(
			400,
			"Choose a WebM, MP4, MOV, or MKV video.",
		);
	}
	if (
		typeof sizeBytes !== "number" ||
		!Number.isSafeInteger(sizeBytes) ||
		sizeBytes < 1
	) {
		throw new RecordingRequestError(
			400,
			"Choose a video with a valid file size.",
		);
	}
	if (sizeBytes > MAX_SEGMENT_BYTES) {
		throw new RecordingRequestError(
			413,
			"The video must be 100 MB or smaller.",
		);
	}

	const submission = await prisma
		.$transaction(async (tx) => {
			const request = await tx.recordingRequest.findUnique({
				where: { token },
			});
			if (!request) throw missing();

			// Serialize admission and closure on the same request row. This also lets
			// simultaneous retries reuse the reservation without spending another slot.
			const locked = await tx.recordingRequest.updateMany({
				where: { id: request.id },
				data: { reservedSlots: { increment: 0 } },
			});
			if (!locked.count) throw missing();
			const existing = await tx.recordingRequestSubmission.findUnique({
				where: { id },
			});
			if (existing) {
				if (
					existing.requestId !== request.id ||
					existing.guestName !== guestName ||
					existing.extension !== extension ||
					existing.sizeBytes !== sizeBytes
				) {
					throw new RecordingRequestError(
						409,
						"The submission details changed. Select the video again.",
					);
				}
				return existing;
			}
			const reserved = await tx.recordingRequest.updateMany({
				where: {
					id: request.id,
					closedAt: null,
					expiresAt: { gt: new Date() },
					reservedSlots: { lt: MAX_SUBMISSIONS },
				},
				data: { reservedSlots: { increment: 1 } },
			});
			if (!reserved.count) throw unavailable();

			const session = await startScreenUploadSession(
				{
					userId: request.ownerId,
					spaceRecordingSessionId: randomUUID(),
					title: `${request.title} - ${guestName}`,
					container: extension,
					sizeBytes,
				},
				tx,
			);
			const track = session.participantRecordings[0];
			if (!track) throw new Error("Guest submission track was not created.");
			return tx.recordingRequestSubmission.create({
				data: {
					id,
					requestId: request.id,
					recordingSessionId: session.id,
					guestName,
					extension,
					sizeBytes,
					expiresAt: new Date(Date.now() + SUBMISSION_LIFETIME),
					assetKey: buildScreenSegmentKey({
						userId: request.ownerId,
						recordingSessionId: session.id,
						participantRecordingId: track.id,
						trackType: "screen",
						sequenceNumber: 0,
						ext: extension,
					}),
				},
			});
		})
		.catch((error: unknown) => {
			if (error instanceof UploadTooLargeError) {
				throw new RecordingRequestError(
					413,
					"This video exceeds the host's upload limit.",
				);
			}
			if (error instanceof Error && error.message === "UPLOAD_REQUIRES_PRO") {
				throw new RecordingRequestError(
					403,
					"The host's plan does not currently support video submissions.",
				);
			}
			if (error instanceof Error && error.message === "USAGE_EXHAUSTED") {
				throw new RecordingRequestError(
					403,
					"The host's recording allowance is currently exhausted.",
				);
			}
			throw error;
		});

	if (submission.submittedAt) return { id, received: true as const };
	const remaining = submission.expiresAt.getTime() - Date.now();
	if (remaining <= 0) throw unavailable();
	// Existing reservations can finish after the host closes the link. URLs
	// never outlive the reservation, so abandoned uploads can be cleaned safely.
	const uploadUrl =
		remaining > SIGNED_UPLOAD_LIFETIME
			? await presignPut(submission.assetKey, CONTENT_TYPE, sizeBytes, true)
			: null;
	return { id, received: false as const, uploadUrl, contentType: CONTENT_TYPE };
}

export async function completeRecordingRequestSubmission(
	token: string,
	id: string,
) {
	validateToken(token);
	validateSubmissionId(id);
	const submission = await prisma.recordingRequestSubmission.findFirst({
		where: { id, request: { token } },
		include: {
			recordingSession: {
				include: { participantRecordings: { select: { id: true } } },
			},
		},
	});
	if (!submission) throw missing();
	if (submission.submittedAt) return;
	if (submission.expiresAt <= new Date()) throw unavailable();
	if ((await objectSize(submission.assetKey)) !== submission.sizeBytes) {
		throw new RecordingRequestError(
			409,
			"The video upload is incomplete. Try sending it again.",
		);
	}
	const session = submission.recordingSession;
	const track = session.participantRecordings[0];
	if (!track || !session.userId)
		throw new Error("Guest submission track is missing.");
	const { userId } = session;
	await prisma.$transaction(async (tx) => {
		const now = new Date();
		const claimed = await tx.recordingRequestSubmission.updateMany({
			where: { id, expiresAt: { gt: now }, submittedAt: null },
			data: { submittedAt: now },
		});
		if (!claimed.count) {
			const current = await tx.recordingRequestSubmission.findUnique({
				where: { id },
			});
			if (current?.submittedAt) return;
			throw unavailable();
		}
		await tx.recordingSegment.create({
			data: {
				participantRecordingId: track.id,
				spaceRecordingSessionId: session.spaceRecordingSessionId,
				spaceId: userId,
				participantId: userId,
				sequenceNumber: 0,
				assetKey: submission.assetKey,
				startMs: 0,
				durationMs: 1,
				sizeBytes: submission.sizeBytes,
			},
		});
		await tx.participantRecording.update({
			where: { id: track.id },
			data: {
				lastChunkAt: now,
				expectedSegments: 1,
				uploadedSegments: 1,
				isComplete: true,
				status: "UPLOADED",
			},
		});
	});
	void maybeFinalizeScreenSession(session.id).catch((error) =>
		console.error("Recording request finalization failed:", error),
	);
}

export async function sweepAbandonedRecordingRequestSubmissions() {
	const submissions = await prisma.recordingRequestSubmission.findMany({
		where: { submittedAt: null, expiresAt: { lte: new Date() } },
		select: {
			recordingSessionId: true,
			request: { select: { ownerId: true } },
		},
		take: 50,
	});
	const results = await Promise.allSettled(
		submissions.map(({ recordingSessionId, request }) =>
			deleteScreenRecordingSession(recordingSessionId, request.ownerId),
		),
	);
	for (const result of results) {
		if (
			result.status === "rejected" &&
			!(
				result.reason instanceof Error &&
				result.reason.message === "SESSION_NOT_FOUND"
			)
		) {
			console.error(
				"Abandoned recording request cleanup failed:",
				result.reason,
			);
		}
	}
}
