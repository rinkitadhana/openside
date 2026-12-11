import type { Response } from "express";
import { prisma } from "../db/index.ts";
import {
	type CaptureTrackKind,
	type CaptureUpload,
	assessCaptureUploads,
	isExpectedCaptureTrack,
} from "../lib/recording-health.ts";
import type { AuthenticatedRequest } from "../middlewares/auth-middleware.ts";

export async function getCaptureHealthController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	const clerkId = req.user?.sub;
	if (!clerkId) {
		res
			.status(401)
			.json({ success: false, message: "Authentication required." });
		return;
	}
	const { spaceId, sessionId } = req.params;
	const { expectedTracks } = req.body ?? {};
	if (
		typeof spaceId !== "string" ||
		typeof sessionId !== "string" ||
		!Array.isArray(expectedTracks) ||
		expectedTracks.length > 300 ||
		!expectedTracks.every(isExpectedCaptureTrack)
	) {
		res
			.status(400)
			.json({ success: false, message: "Invalid capture health request." });
		return;
	}

	try {
		// Authorize against the signed-in user's active host role in this
		// session's space. Neither room identifiers nor the LiveKit roster in
		// the request establish authorization.
		const session = await prisma.recordingSession.findFirst({
			where: {
				id: sessionId,
				spaceId,
				source: "SPACE",
				space: {
					participants: {
						some: {
							isActive: true,
							role: { in: ["HOST", "CO_HOST"] },
							user: { clerkId },
						},
					},
				},
			},
			select: {
				status: true,
				pausedAt: true,
				recordingMode: true,
				participantRecordings: {
					where: {
						uploadedSegments: { gt: 0 },
						lastChunkAt: { not: null },
						participant: {
							livekitIdentity: {
								in: [...new Set(expectedTracks.map((track) => track.identity))],
							},
						},
					},
					select: {
						container: true,
						hasVideo: true,
						isScreenShare: true,
						lastChunkAt: true,
						participant: { select: { livekitIdentity: true } },
					},
				},
			},
		});
		if (!session) {
			res
				.status(404)
				.json({ success: false, message: "Recording session not found." });
			return;
		}

		const now = Date.now();
		if (
			session.status !== "ACTIVE" ||
			(session.pausedAt && session.pausedAt.getTime() <= now)
		) {
			res.json({ success: true, data: [] });
			return;
		}
		const uploads: CaptureUpload[] = [];
		for (const track of session.participantRecordings) {
			const identity = track.participant?.livekitIdentity;
			if (!identity || !track.lastChunkAt) continue;
			let kind: CaptureTrackKind;
			if (track.container === "pcm") kind = "audio";
			else if (track.isScreenShare) kind = "screen";
			else if (track.hasVideo) kind = "camera";
			else continue;
			uploads.push({ identity, kind, lastChunkAt: track.lastChunkAt });
		}

		const expected =
			session.recordingMode === "AUDIO_ONLY"
				? expectedTracks.filter((track) => track.kind === "audio")
				: expectedTracks;
		res.json({
			success: true,
			data: assessCaptureUploads(expected, uploads, now),
		});
	} catch (error) {
		console.error("[API] Failed to check recording capture health:", error);
		res
			.status(500)
			.json({ success: false, message: "Could not check capture health." });
	}
}
