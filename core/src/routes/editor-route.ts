import express from "express";
import {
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
import brandPresetRouter from "./brand-preset-route.ts";
import { ownerEditReviewRouter } from "./edit-review-route";

const router = express.Router();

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
