import express from "express";
import {
	getLivestreamController,
	startLivestreamController,
	stopLivestreamController,
} from "../controllers/livestream-controller.ts";
import {
	createSpaceController,
	deleteSpaceController,
	endSpaceController,
	getSpaceByIdController,
	getSpaceByJoinCodeController,
	getUserSpacesController,
	scheduleSpaceController,
	sendSpaceInviteController,
	updateSpaceController,
} from "../controllers/space-controller";
import { sensitiveLimiter } from "../lib/rate-limit";
import {
	authMiddleware,
	optionalAuthMiddleware,
} from "../middlewares/auth-middleware";

const router = express.Router();

router.post("/create", authMiddleware, createSpaceController);
router.post("/schedule", authMiddleware, scheduleSpaceController);
router.get("/user", authMiddleware, getUserSpacesController);
router.get("/code/:joinCode", getSpaceByJoinCodeController);
router.get("/:spaceId/livestream", authMiddleware, getLivestreamController);
router.post(
	"/:spaceId/livestream",
	authMiddleware,
	sensitiveLimiter,
	startLivestreamController,
);
router.delete(
	"/:spaceId/livestream",
	authMiddleware,
	sensitiveLimiter,
	stopLivestreamController,
);
router.post(
	"/:spaceId/invite",
	sensitiveLimiter,
	authMiddleware,
	sendSpaceInviteController,
);
router.patch("/:spaceId", authMiddleware, updateSpaceController);
router.delete("/:spaceId", authMiddleware, deleteSpaceController);
router.post("/:spaceId/end", optionalAuthMiddleware, endSpaceController);
router.get("/:spaceId", authMiddleware, getSpaceByIdController);

export default router;
