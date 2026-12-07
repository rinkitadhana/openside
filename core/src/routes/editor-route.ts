import express from "express";
import {
	createClipController,
	createExportController,
	deleteExportController,
	getEditorMediaController,
	getEditorProjectController,
	getTrackPeaksController,
	getTranscriptController,
	listExportsController,
	saveEditController,
	startTranscriptController,
} from "../controllers/editor-controller";
import { authMiddleware } from "../middlewares/auth-middleware";

const router = express.Router();

router.get("/:sessionId", authMiddleware, getEditorProjectController);
router.put("/:sessionId/edit", authMiddleware, saveEditController);
router.post("/:sessionId/clips", authMiddleware, createClipController);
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
