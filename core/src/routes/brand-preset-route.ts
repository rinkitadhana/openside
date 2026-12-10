import express, { type Request, type Response } from "express";
import { authorizeEditorContext } from "../controllers/editor-controller";
import { authMiddleware } from "../middlewares/auth-middleware";
import {
	applyBrandPreset,
	createBrandPreset,
	deleteBrandPreset,
	listBrandPresets,
	parseBrandPreset,
	updateBrandPreset,
} from "../services/brand-preset-service.ts";

const router = express.Router({ mergeParams: true });

function error(res: Response, status: number, message: string): void {
	res.status(status).json({ success: false, data: null, message });
}

function presetId(req: Request): string {
	const id = req.params.presetId;
	return typeof id === "string" ? id : "";
}

const missing = (res: Response) => error(res, 404, "Brand preset not found.");
const invalid = (res: Response) =>
	error(
		res,
		400,
		"Check the preset name, colors, and logo. Logos must be PNG, JPEG or WebP up to 512 KB.",
	);

router.use(authMiddleware, async (req, res, next) => {
	res.set("Cache-Control", "no-store");
	const context = await authorizeEditorContext(req, res);
	if (!context) return;
	res.locals.editorContext = context;
	next();
});

router.get("/", async (_req, res) => {
	const { userId } = res.locals.editorContext;
	res.json({ success: true, data: await listBrandPresets(userId) });
});

router.post("/", async (req, res) => {
	const preset = parseBrandPreset(req.body);
	if (!preset) return invalid(res);
	const created = await createBrandPreset(
		res.locals.editorContext.userId,
		preset,
	);
	if (!created)
		return error(res, 409, "Delete a preset before creating another.");
	res.status(201).json({ success: true, data: created });
});

router.put("/:presetId", async (req, res) => {
	const preset = parseBrandPreset(req.body);
	if (!preset) return invalid(res);
	const updated = await updateBrandPreset(
		res.locals.editorContext.userId,
		presetId(req),
		preset,
	);
	if (!updated) return missing(res);
	res.json({ success: true, data: updated });
});

router.delete("/:presetId", async (req, res) => {
	const deleted = await deleteBrandPreset(
		res.locals.editorContext.userId,
		presetId(req),
	);
	if (!deleted) return missing(res);
	res.status(204).end();
});

router.post("/:presetId/apply", async (req, res) => {
	const { userId, sessionId } = res.locals.editorContext;
	try {
		const applied = await applyBrandPreset(userId, presetId(req), sessionId);
		if (!applied) return missing(res);
		res.json({ success: true, data: applied });
	} catch {
		error(
			res,
			502,
			"Could not add the logo to this project. Check the project’s storage and try again.",
		);
	}
});

export default router;
