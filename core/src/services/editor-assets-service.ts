import { randomUUID } from "node:crypto";
import { prisma } from "../db/index.ts";
import {
	presignGet,
	presignPut,
	sessionStoragePrefix,
} from "./storage-service.ts";

const TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"video/mp4",
	"video/webm",
	"audio/mpeg",
	"audio/wav",
	"audio/ogg",
	"audio/mp4",
	"audio/webm",
]);
const MAX_ASSET_BYTES = 50 * 1024 * 1024;

export function validEditorAsset(mime: unknown, size: unknown): mime is string {
	return (
		typeof mime === "string" &&
		TYPES.has(mime) &&
		typeof size === "number" &&
		Number.isSafeInteger(size) &&
		size > 0 &&
		size <= MAX_ASSET_BYTES
	);
}

export async function editorAssetKey(
	sessionId: string,
	assetId: string,
	ownerId?: string,
): Promise<string | null> {
	if (!/^[a-f0-9]{32}$/.test(assetId)) return null;
	const session = await prisma.recordingSession.findUnique({
		where: {
			id: sessionId,
			...(ownerId
				? {
						OR: [
							{ source: "SPACE", space: { hostId: ownerId } },
							{ source: "SCREEN_RECORDER", userId: ownerId },
						],
					}
				: {}),
		},
		select: { id: true, source: true, spaceId: true, userId: true },
	});
	const prefix = session && sessionStoragePrefix(session);
	return prefix ? `${prefix}editor-assets/${assetId}` : null;
}

export async function beginEditorAsset(
	sessionId: string,
	mime: string,
	size: number,
) {
	const id = randomUUID().replaceAll("-", "");
	const key = await editorAssetKey(sessionId, id);
	return key ? { id, uploadUrl: await presignPut(key, mime, size) } : null;
}

export async function getEditorAssetUrl(sessionId: string, id: string) {
	const key = await editorAssetKey(sessionId, id);
	return key ? presignGet(key, { expiresInSeconds: 12 * 60 * 60 }) : null;
}
