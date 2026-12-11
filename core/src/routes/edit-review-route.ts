import express, { type Response } from "express";
import { authorizeEditorContext } from "../controllers/editor-controller";
import { sensitiveLimiter } from "../lib/rate-limit";
import { authMiddleware } from "../middlewares/auth-middleware";
import {
	addEditReviewComment,
	getPublicEditReview,
	listEditReviews,
	publishEditReview,
	revokeEditReview,
} from "../services/edit-review-service";
import {
	listEditVersions,
	restoreEditVersion,
} from "../services/editor-service";

export const ownerEditReviewRouter = express.Router({ mergeParams: true });
export const publicEditReviewRouter = express.Router();

function fail(res: Response, status: number, message: string): void {
	res.status(status).json({ success: false, data: null, message });
}

ownerEditReviewRouter.use(authMiddleware);
ownerEditReviewRouter.delete("/reviews/:exportId", async (req, res) => {
	res.set("Cache-Control", "no-store");
	if (!(await authorizeEditorContext(req, res, "manage-review-links"))) return;
	const { sessionId, editId, exportId } = req.params as {
		sessionId: string;
		editId: string;
		exportId: string;
	};
	if (!(await revokeEditReview(sessionId, editId, exportId))) {
		return fail(res, 404, "Review link not found.");
	}
	res.status(204).end();
});

ownerEditReviewRouter.use(async (req, res, next) => {
	res.set("Cache-Control", "no-store");
	if (await authorizeEditorContext(req, res)) next();
});

ownerEditReviewRouter.get("/versions", async (req, res) => {
	const { sessionId, editId } = req.params as {
		sessionId: string;
		editId: string;
	};
	const versions = await listEditVersions(sessionId, editId);
	if (!versions) return fail(res, 404, "Edit not found.");
	res.json({ success: true, data: versions });
});

ownerEditReviewRouter.post("/versions/:version/restore", async (req, res) => {
	const { sessionId, editId } = req.params as {
		sessionId: string;
		editId: string;
		version: string;
	};
	const version = Number(req.params.version);
	const baseVersion = req.body?.baseVersion;
	if (
		!Number.isSafeInteger(version) ||
		version < 1 ||
		!Number.isSafeInteger(baseVersion) ||
		baseVersion <= version
	) {
		return fail(res, 400, "Choose an earlier saved version.");
	}
	const result = await restoreEditVersion(
		sessionId,
		editId,
		baseVersion,
		version,
	);
	if (!result.ok && result.reason === "CONFLICT") {
		res.status(409).json({
			success: false,
			data: { version: result.version },
			message: "This edit was changed somewhere else.",
		});
		return;
	}
	if (!result.ok) return fail(res, 404, "Version not found.");
	res.json({ success: true, data: { version: result.version } });
});

ownerEditReviewRouter.get("/reviews", async (req, res) => {
	const { sessionId, editId } = req.params as {
		sessionId: string;
		editId: string;
	};
	const reviews = await listEditReviews(sessionId, editId);
	if (!reviews) return fail(res, 404, "Edit not found.");
	res.json({ success: true, data: reviews });
});

ownerEditReviewRouter.post("/reviews/:exportId", async (req, res) => {
	const { sessionId, editId, exportId } = req.params as {
		sessionId: string;
		editId: string;
		exportId: string;
	};
	const review = await publishEditReview(sessionId, editId, exportId);
	if (!review) return fail(res, 404, "Ready export not found.");
	res.json({ success: true, data: review });
});

publicEditReviewRouter.use((_req, res, next) => {
	res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
	next();
});

const unavailable = (res: Response) =>
	fail(res, 404, "This review link is no longer available.");
const validToken = (token: unknown): token is string =>
	typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

publicEditReviewRouter.get("/:token", async (req, res) => {
	if (!validToken(req.params.token)) return unavailable(res);
	const review = await getPublicEditReview(req.params.token);
	if (!review) return unavailable(res);
	res.json({ success: true, data: review });
});

publicEditReviewRouter.post(
	"/:token/comments",
	sensitiveLimiter,
	async (req, res) => {
		if (!validToken(req.params.token)) return unavailable(res);
		const authorName =
			typeof req.body?.authorName === "string"
				? req.body.authorName.trim()
				: "";
		const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
		const timeMs = req.body?.timeMs;
		if (!authorName || authorName.length > 80 || !text || text.length > 2000) {
			return fail(
				res,
				400,
				"Enter a name and a comment up to 2,000 characters.",
			);
		}
		if (!Number.isSafeInteger(timeMs) || timeMs < 0) {
			return fail(res, 400, "Choose a timestamp in the video.");
		}
		const result = await addEditReviewComment(req.params.token, {
			authorName,
			text,
			timeMs,
		});
		if (!result.ok) {
			if (result.reason === "NOT_FOUND") return unavailable(res);
			return result.reason === "TIMESTAMP"
				? fail(res, 400, "Choose a timestamp in the video.")
				: fail(res, 409, "This review has reached its comment limit.");
		}
		res.status(201).json({ success: true, data: result.comment });
	},
);
