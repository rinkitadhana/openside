import express, { type Response } from "express";
import {
	type AuthenticatedRequest,
	authMiddleware,
} from "../middlewares/auth-middleware.ts";
import { findOrCreateUser } from "../services/auth-service.ts";
import {
	RecordingRequestError,
	closeRecordingRequest,
	completeRecordingRequestSubmission,
	createRecordingRequest,
	getPublicRecordingRequest,
	listRecordingRequests,
	startRecordingRequestSubmission,
} from "../services/recording-request-service.ts";

const router = express.Router();
const publicRouter = express.Router();

function respond(
	res: Response,
	status: number,
	operation: () => Promise<unknown>,
) {
	return operation()
		.then((result) => {
			res.status(status).json({ success: true, data: result ?? null });
		})
		.catch((error: unknown) => {
			if (error instanceof RecordingRequestError) {
				res
					.status(error.status)
					.json({ success: false, message: error.message });
				return;
			}
			console.error("Recording request operation failed:", error);
			res.status(500).json({
				success: false,
				message: "Could not complete the recording request. Try again.",
			});
		});
}

async function ownerId(req: AuthenticatedRequest) {
	if (!req.user)
		throw new RecordingRequestError(
			401,
			"Sign in to manage recording requests.",
		);
	return (await findOrCreateUser(req.user)).id;
}

router.use("/public", publicRouter);
publicRouter.use((_req, res, next) => {
	res.set("Cache-Control", "no-store");
	res.set("Referrer-Policy", "no-referrer");
	next();
});
publicRouter.get("/:token", (req, res) =>
	respond(res, 200, () => getPublicRecordingRequest(req.params.token)),
);
publicRouter.post("/:token/submissions", (req, res) =>
	respond(res, 201, () =>
		startRecordingRequestSubmission(req.params.token, {
			id: req.body?.id,
			guestName: req.body?.guestName,
			extension: req.body?.extension,
			sizeBytes: req.body?.sizeBytes,
		}),
	),
);
publicRouter.post("/:token/submissions/:id/complete", (req, res) =>
	respond(res, 200, () =>
		completeRecordingRequestSubmission(req.params.token, req.params.id),
	),
);

router.use(authMiddleware);
router.get("/", (req: AuthenticatedRequest, res) =>
	respond(res, 200, async () => listRecordingRequests(await ownerId(req))),
);
router.post("/", (req: AuthenticatedRequest, res) =>
	respond(res, 201, async () =>
		createRecordingRequest(await ownerId(req), {
			title: req.body?.title,
			prompt: req.body?.prompt,
		}),
	),
);
router.post("/:id/close", (req: AuthenticatedRequest, res) =>
	respond(res, 200, async () =>
		closeRecordingRequest(await ownerId(req), String(req.params.id)),
	),
);

export default router;
