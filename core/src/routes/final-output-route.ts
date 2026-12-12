import express from "express";
import {
	getDownloadUrlController,
	getFinalOutputsBySpaceIdController,
	getStudioPreviewController,
} from "../controllers/final-output-controller";
import { authMiddleware } from "../middlewares/auth-middleware";

const router = express.Router();

router.get(
	"/space/:spaceId",
	authMiddleware,
	getFinalOutputsBySpaceIdController,
);
router.get(
	"/space/:spaceId/preview/:sessionId",
	authMiddleware,
	getStudioPreviewController,
);
router.get(
	"/space/:spaceId/preview/:sessionId/:partId",
	authMiddleware,
	getStudioPreviewController,
);
router.get("/:outputId/download", authMiddleware, getDownloadUrlController);

export default router;
