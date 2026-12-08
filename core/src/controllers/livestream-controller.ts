import type { Response } from "express";
import { prisma } from "../db/index.ts";
import type { AuthenticatedRequest } from "../middlewares/auth-middleware.ts";
import {
	LivestreamError,
	getLivestream,
	startLivestream,
	stopLivestream,
} from "../services/livestream-service.ts";

function livestreamAction(
	action: (
		spaceId: string,
		userId: string,
		body: AuthenticatedRequest["body"],
	) => ReturnType<typeof getLivestream>,
) {
	return async (req: AuthenticatedRequest, res: Response) => {
		res.set("Cache-Control", "no-store");
		try {
			if (!req.user) throw new LivestreamError(401, "Sign in to continue.");
			const spaceId = req.params.spaceId;
			if (typeof spaceId !== "string" || !spaceId) {
				throw new LivestreamError(400, "Space ID is required.");
			}
			const user = await prisma.user.findUnique({
				where: { clerkId: req.user.sub },
				select: { id: true },
			});
			if (!user)
				throw new LivestreamError(
					403,
					"Only the host can manage livestreaming.",
				);
			const data = await action(spaceId, user.id, req.body);
			res.json({ success: true, data });
		} catch (error) {
			const status = error instanceof LivestreamError ? error.statusCode : 500;
			const message =
				error instanceof LivestreamError
					? error.message
					: "Could not manage this livestream.";
			res.status(status).json({ success: false, data: null, message });
		}
	};
}

export const getLivestreamController = livestreamAction(getLivestream);
export const startLivestreamController = livestreamAction(startLivestream);
export const stopLivestreamController = livestreamAction(stopLivestream);
