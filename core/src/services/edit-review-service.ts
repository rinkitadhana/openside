import { randomBytes } from "node:crypto";
import { prisma } from "../db/index.ts";
import { presignGet } from "./storage-service.ts";

const MAX_COMMENTS = 250;
const MEDIA_URL_SECONDS = 15 * 60;
const commentSelect = {
	id: true,
	authorName: true,
	text: true,
	timeMs: true,
	createdAt: true,
} as const;
const comments = {
	select: commentSelect,
	orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
};
const ownerReview = {
	exportId: true,
	token: true,
	createdAt: true,
	comments,
	export: {
		select: {
			editVersion: true,
			quality: true,
			durationMs: true,
			createdAt: true,
		},
	},
} as const;

export function listActiveReviewLinks(sessionId: string) {
	return prisma.editReview.findMany({
		where: {
			token: { not: null },
			export: { edit: { recordingSessionId: sessionId } },
		},
		select: {
			exportId: true,
			createdAt: true,
			export: {
				select: {
					editId: true,
					editVersion: true,
					edit: { select: { name: true } },
				},
			},
		},
		orderBy: { createdAt: "desc" },
	});
}

export async function listEditReviews(sessionId: string, editId: string) {
	const edit = await prisma.edit.findFirst({
		where: { id: editId, recordingSessionId: sessionId },
		select: { id: true },
	});
	if (!edit) return null;
	return prisma.editReview.findMany({
		where: { export: { editId, edit: { recordingSessionId: sessionId } } },
		select: ownerReview,
		orderBy: { createdAt: "desc" },
	});
}

export function publishEditReview(
	sessionId: string,
	editId: string,
	exportId: string,
) {
	return prisma.$transaction(async (tx) => {
		// Serializes link creation and rotation for this export.
		const [render] = await tx.$queryRaw<{ id: string }[]>`
			SELECT render."id" FROM "EditExport" render
			JOIN "Edit" edit ON edit."id" = render."editId"
			WHERE render."id" = ${exportId} AND edit."id" = ${editId}
				AND edit."recordingSessionId" = ${sessionId} AND render."status" = 'READY'
				AND render."format" = 'mp4'
				AND render."quality" IS NOT NULL AND render."outputKey" IS NOT NULL
				AND render."durationMs" > 0
			FOR UPDATE OF render
		`;
		if (!render) return null;
		const existing = await tx.editReview.findUnique({
			where: { exportId },
			select: { token: true },
		});
		if (existing?.token) return existing;
		const token = randomBytes(32).toString("base64url");
		return tx.editReview.upsert({
			where: { exportId },
			create: { exportId, token },
			update: { token },
			select: { token: true },
		});
	});
}

export async function revokeEditReview(
	sessionId: string,
	editId: string,
	exportId: string,
) {
	const result = await prisma.editReview.updateMany({
		where: {
			exportId,
			export: { editId, edit: { recordingSessionId: sessionId } },
		},
		data: { token: null },
	});
	return result.count > 0;
}

export async function getPublicEditReview(token: string) {
	const review = await prisma.editReview.findUnique({
		where: { token },
		select: {
			comments,
			export: {
				select: {
					status: true,
					format: true,
					quality: true,
					outputKey: true,
					durationMs: true,
					editVersion: true,
					edit: {
						select: {
							name: true,
							kind: true,
							recordingSession: {
								select: { title: true, space: { select: { title: true } } },
							},
						},
					},
				},
			},
		},
	});
	if (
		!review ||
		review.export.status !== "READY" ||
		review.export.format !== "mp4" ||
		!review.export.quality ||
		!review.export.outputKey ||
		!review.export.durationMs
	) {
		return null;
	}
	const { edit, outputKey, durationMs, editVersion } = review.export;
	const session = edit.recordingSession;
	return {
		title:
			edit.kind === "clip"
				? edit.name
				: session.title || session.space?.title || edit.name,
		editVersion,
		durationMs,
		mediaUrl: await presignGet(outputKey, {
			expiresInSeconds: MEDIA_URL_SECONDS,
		}),
		comments: review.comments,
	};
}

type CommentInput = { authorName: string; text: string; timeMs: number };

export function addEditReviewComment(token: string, data: CommentInput) {
	return prisma.$transaction(async (tx) => {
		// Revocation and concurrent writes serialize against the same review row.
		const [review] = await tx.$queryRaw<{ id: string; durationMs: number }[]>`
			SELECT review."id", render."durationMs" FROM "EditReview" review
			JOIN "EditExport" render ON render."id" = review."exportId"
			WHERE review."token" = ${token} AND render."status" = 'READY'
				AND render."format" = 'mp4'
				AND render."quality" IS NOT NULL AND render."outputKey" IS NOT NULL
				AND render."durationMs" > 0
			FOR UPDATE OF review
		`;
		if (!review) return { ok: false, reason: "NOT_FOUND" } as const;
		if (data.timeMs < 0 || data.timeMs > review.durationMs) {
			return { ok: false, reason: "TIMESTAMP" } as const;
		}
		const count = await tx.editReviewComment.count({
			where: { reviewId: review.id },
		});
		if (count >= MAX_COMMENTS) return { ok: false, reason: "FULL" } as const;
		const comment = await tx.editReviewComment.create({
			data: { ...data, reviewId: review.id },
			select: commentSelect,
		});
		return { ok: true, comment } as const;
	});
}
