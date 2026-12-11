import express from "express";
import {
	authorizeEditorContext,
	createClipController,
	createEditorAssetController,
	createExportController,
	deleteExportController,
	getEditorAssetController,
	getEditorMediaController,
	getEditorProjectController,
	getTrackPeaksController,
	getTranscriptController,
	listExportsController,
	saveEditController,
	startTranscriptController,
} from "../controllers/editor-controller";
import { authMiddleware } from "../middlewares/auth-middleware";
import { listActiveReviewLinks } from "../services/edit-review-service.ts";
import brandPresetRouter from "./brand-preset-route.ts";
import { ownerEditReviewRouter } from "./edit-review-route";

const router = express.Router();

router.get("/:sessionId/review-links", authMiddleware, async (req, res) => {
	res.set("Cache-Control", "no-store");
	const context = await authorizeEditorContext(req, res, "manage-review-links");
	if (!context) return;
	res.json({
		success: true,
		data: await listActiveReviewLinks(context.sessionId),
	});
});
router.use("/:sessionId/edits/:editId", ownerEditReviewRouter);
router.use("/:sessionId/brand-presets", brandPresetRouter);
router.get("/:sessionId", authMiddleware, getEditorProjectController);
router.put("/:sessionId/edit", authMiddleware, saveEditController);
router.post("/:sessionId/clips", authMiddleware, createClipController);
router.post("/:sessionId/assets", authMiddleware, createEditorAssetController);
router.get(
	"/:sessionId/assets/:assetId",
	authMiddleware,
	getEditorAssetController,
);
router.get("/:sessionId/media", authMiddleware, getEditorMediaController);
router.get(
	"/:sessionId/peaks/:outputId",
	authMiddleware,
	getTrackPeaksController,
);
router.get("/:sessionId/exports", authMiddleware, listExportsController);
router.post("/:sessionId/exports", authMiddleware, createExportController);
router.delete(
	"/:sessionId/exports/:exportId",
	authMiddleware,
	deleteExportController,
);

router.get("/:sessionId/transcript", authMiddleware, getTranscriptController);
router.post(
	"/:sessionId/transcript",
	authMiddleware,
	startTranscriptController,
);

export default router;
