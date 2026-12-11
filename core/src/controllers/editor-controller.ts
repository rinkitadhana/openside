import type { Response } from "express";
import { isEditorExportFormat } from "../editor-shared/exportFormats.ts";
import type { AuthenticatedRequest } from "../middlewares/auth-middleware";
import { findOrCreateUser } from "../services/auth-service";
import {
	beginEditorAsset,
	getEditorAssetUrl,
	validEditorAsset,
} from "../services/editor-assets-service.ts";
import {
	cancelOrDeleteExport,
	checkEditorAccess,
	createExport,
	createTakeClip,
	getEditorMedia,
	getEditorProject,
	getTrackPeaks,
	listExports,
	parseEditState,
	saveEdit,
} from "../services/editor-service";
import {
	getTranscript,
	startTranscription,
} from "../services/transcription-service";
import { serializeBigInt } from "../utils/serialize";

const ACCESS_ERRORS = {
	NOT_FOUND: { status: 404, message: "Recording not found!" },
	FORBIDDEN: { status: 403, message: "Only the recording owner can edit it." },
	PLAN: {
		status: 403,
		message:
			"The editor requires Pro, including when using your own infrastructure.",
		code: "EDITOR_REQUIRES_PRO",
	},
} as const;

/** Auth and ownership check shared by every editor route. */
export async function authorizeEditorContext(
	req: AuthenticatedRequest,
	res: Response,
	mode: "edit" | "manage-review-links" = "edit",
): Promise<{ sessionId: string; userId: string } | null> {
	if (!req.user) {
		res.status(401).json({
			success: false,
			data: null,
			message: "Authentication required!",
		});
		return null;
	}
	const sessionId = req.params.sessionId as string | undefined;
	if (!sessionId) {
		res.status(400).json({
			success: false,
			data: null,
			message: "Recording session ID is required!",
		});
		return null;
	}
	const user = await findOrCreateUser(req.user);
	const access = await checkEditorAccess(sessionId, user.id, mode);
	if (!access.ok) {
		const error = ACCESS_ERRORS[access.reason];
		// Same shape as UPLOAD_REQUIRES_PRO: the code rides in `data`.
		res.status(error.status).json({
			success: false,
			data: "code" in error ? { code: error.code } : null,
			message: error.message,
		});
		return null;
	}
	return { sessionId, userId: user.id };
}

async function authorize(req: AuthenticatedRequest, res: Response) {
	return (await authorizeEditorContext(req, res))?.sessionId ?? null;
}

export async function getEditorProjectController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const editId =
			typeof req.query.edit === "string" ? req.query.edit : undefined;
		const project = await getEditorProject(sessionId, editId);
		if (!project) {
			res
				.status(404)
				.json({ success: false, data: null, message: "Recording not found!" });
			return;
		}
		res.json({
			success: true,
			data: project,
			message: "Editor project loaded!",
		});
	} catch (error) {
		console.error("[API] Failed to load editor project:", error);
		res.status(500).json({
			success: false,
			data: null,
			message: "Failed to load editor project!",
		});
	}
}

export async function saveEditController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const { editId, version } = req.body ?? {};
		const state = parseEditState(req.body?.state);
		if (
			typeof editId !== "string" ||
			typeof version !== "number" ||
			!Number.isInteger(version) ||
			!state
		) {
			res
				.status(400)
				.json({ success: false, data: null, message: "Invalid edit!" });
			return;
		}
		const result = await saveEdit(sessionId, editId, version, state);
		if (!result.ok && result.reason === "CONFLICT") {
			res.status(409).json({
				success: false,
				data: { version: result.version },
				message: "This edit was changed somewhere else.",
			});
			return;
		}
		if (!result.ok) {
			res
				.status(404)
				.json({ success: false, data: null, message: "Edit not found!" });
			return;
		}
		res.json({
			success: true,
			data: { version: result.version },
			message: "Edit saved!",
		});
	} catch (error) {
		console.error("[API] Failed to save edit:", error);
		res
			.status(500)
			.json({ success: false, data: null, message: "Failed to save edit!" });
	}
}

export async function getEditorMediaController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const media = await getEditorMedia(sessionId);
		if (!media) {
			res
				.status(404)
				.json({ success: false, data: null, message: "Recording not found!" });
			return;
		}
		res.json({ success: true, data: media, message: "Media loaded!" });
	} catch (error) {
		console.error("[API] Failed to load editor media:", error);
		res
			.status(500)
			.json({ success: false, data: null, message: "Failed to load media!" });
	}
}

export async function createEditorAssetController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const { mime, size } = req.body ?? {};
		if (!validEditorAsset(mime, size)) {
			res.status(400).json({
				success: false,
				message: "Choose a supported media file up to 50 MB.",
			});
			return;
		}
		const data = await beginEditorAsset(sessionId, mime, size);
		res.status(data ? 201 : 404).json({ success: !!data, data });
	} catch (error) {
		console.error("[API] Could not prepare editor upload:", error);
		res
			.status(500)
			.json({ success: false, message: "Could not prepare the upload." });
	}
}

export async function getEditorAssetController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const id = typeof req.params.assetId === "string" ? req.params.assetId : "";
		const url = await getEditorAssetUrl(sessionId, id);
		res.status(url ? 200 : 404).json({ success: !!url, data: url });
	} catch (error) {
		console.error("[API] Could not load editor asset:", error);
		res
			.status(500)
			.json({ success: false, message: "Could not load the media." });
	}
}

export async function createClipController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const { editId, name, startMs, endMs } = req.body ?? {};
		if (
			typeof editId !== "string" ||
			!editId ||
			typeof name !== "string" ||
			!name.trim() ||
			name.length > 80 ||
			typeof startMs !== "number" ||
			typeof endMs !== "number"
		) {
			res.status(400).json({
				success: false,
				message: "Enter a clip name and select a range.",
			});
			return;
		}
		const clip = await createTakeClip(
			sessionId,
			editId,
			name.trim(),
			startMs,
			endMs,
		);
		if (!clip) {
			res.status(400).json({
				success: false,
				message: "Select a range with playable content.",
			});
			return;
		}
		res.status(201).json({ success: true, data: clip });
	} catch (error) {
		console.error("[API] Failed to create a clip:", error);
		res
			.status(500)
			.json({ success: false, message: "Could not create the clip." });
	}
}

export async function createExportController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const format: unknown =
			req.body?.format === undefined ? "mp4" : req.body.format;
		if (!isEditorExportFormat(format)) {
			res.status(400).json({
				success: false,
				data: null,
				message: "Choose MP4, WAV, or MP3 for the export format.",
			});
			return;
		}
		const quality = Number(req.body?.quality);
		const normalizeAudio = req.body?.normalizeAudio !== false;
		const editId =
			typeof req.body?.editId === "string" ? req.body.editId : undefined;
		const result = await createExport(sessionId, {
			format,
			quality,
			normalizeAudio,
			editId,
		});
		if (!result.ok) {
			const status =
				result.reason === "NOT_FOUND"
					? 404
					: result.reason === "BUSY"
						? 429
						: 400;
			res
				.status(status)
				.json({ success: false, data: null, message: result.message });
			return;
		}
		res.status(201).json({
			success: true,
			data: { exportId: result.exportId },
			message: "Export started!",
		});
	} catch (error) {
		console.error("[API] Failed to start export:", error);
		res
			.status(500)
			.json({ success: false, data: null, message: "Failed to start export!" });
	}
}

export async function listExportsController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const editId =
			typeof req.query.edit === "string" ? req.query.edit : undefined;
		const exports = await listExports(sessionId, editId);
		res.json({
			success: true,
			data: serializeBigInt(exports),
			message: "Exports loaded!",
		});
	} catch (error) {
		console.error("[API] Failed to list exports:", error);
		res
			.status(500)
			.json({ success: false, data: null, message: "Failed to load exports!" });
	}
}

export async function getTrackPeaksController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const outputId = req.params.outputId as string;
		const peaks = await getTrackPeaks(sessionId, outputId);
		if (peaks === "NOT_FOUND") {
			res
				.status(404)
				.json({ success: false, data: null, message: "Track not found!" });
			return;
		}
		if (!peaks) {
			res.status(202).json({
				success: true,
				data: null,
				message: "Building waveform, try again shortly!",
			});
			return;
		}
		res.json({ success: true, data: peaks, message: "Waveform ready!" });
	} catch (error) {
		console.error("[API] Failed to get waveform:", error);
		res
			.status(500)
			.json({ success: false, data: null, message: "Failed to get waveform!" });
	}
}

export async function deleteExportController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const result = await cancelOrDeleteExport(
			sessionId,
			req.params.exportId as string,
		);
		if (!result) {
			res
				.status(404)
				.json({ success: false, data: null, message: "Export not found!" });
			return;
		}
		res.json({
			success: true,
			data: { result },
			message: result === "canceled" ? "Export canceled!" : "Export removed!",
		});
	} catch (error) {
		console.error("[API] Failed to remove export:", error);
		res.status(500).json({
			success: false,
			data: null,
			message: "Failed to remove export!",
		});
	}
}

const TRANSCRIPT_ERRORS = {
	NOT_FOUND: { status: 404, message: "Recording not found!" },
	NO_AUDIO: {
		status: 400,
		message: "This recording has no audio to transcribe.",
	},
	SELFHOST_KEY_MISSING: {
		status: 400,
		message:
			"Add your Groq key in Settings → Self-host to transcribe recordings made on your servers.",
	},
	NOT_CONFIGURED: {
		status: 503,
		message: "Transcription isn't set up on this server yet.",
	},
} as const;

export async function startTranscriptController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const result = await startTranscription(sessionId);
		if (!result.ok) {
			const error = TRANSCRIPT_ERRORS[result.reason];
			res.status(error.status).json({
				success: false,
				data: { code: result.reason },
				message: error.message,
			});
			return;
		}
		res.status(202).json({
			success: true,
			data: null,
			message: "Transcribing…",
		});
	} catch (error) {
		console.error("[API] Failed to start transcription:", error);
		res.status(500).json({
			success: false,
			data: null,
			message: "Failed to start transcription!",
		});
	}
}

export async function getTranscriptController(
	req: AuthenticatedRequest,
	res: Response,
): Promise<void> {
	try {
		const sessionId = await authorize(req, res);
		if (!sessionId) return;
		const transcript = await getTranscript(sessionId);
		if (!transcript) {
			res
				.status(404)
				.json({ success: false, data: null, message: "Recording not found!" });
			return;
		}
		res.json({
			success: true,
			data: transcript,
			message: "Transcript loaded!",
		});
	} catch (error) {
		console.error("[API] Failed to load transcript:", error);
		res.status(500).json({
			success: false,
			data: null,
			message: "Failed to load transcript!",
		});
	}
}
