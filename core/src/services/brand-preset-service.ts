import { createHash } from "node:crypto";
import { prisma } from "../db/index.ts";
import {
	BRAND_ASPECTS,
	BRAND_CAPTION_STYLES,
	BRAND_LOGO_TYPES,
	BRAND_PRESET_LIMIT,
	type BrandPreset,
	type BrandSettings,
} from "../editor-shared/brandPresets.ts";
import { MAX_BRAND_LOGO_BYTES } from "../editor-shared/types.ts";
import { editorAssetKey } from "./editor-assets-service.ts";
import { putBufferObject } from "./storage-service.ts";

const colorPattern = /^#[0-9a-f]{6}$/i;
const metadata = {
	id: true,
	name: true,
	aspect: true,
	background: true,
	captionStyle: true,
	captionHighlightColor: true,
	logoMime: true,
} as const;

type PresetInput = BrandSettings & {
	name: string;
	logo?: Buffer<ArrayBuffer> | null;
	logoMime?: string | null;
};

type PresetRow = Omit<BrandPreset, keyof BrandSettings | "hasLogo"> &
	Record<keyof BrandSettings, string> & { logoMime: string | null };

function displayPreset({ logoMime, ...row }: PresetRow): BrandPreset {
	return { ...(row as Omit<BrandPreset, "hasLogo">), hasLogo: !!logoMime };
}

function checkLogo(logo: Buffer, mime: string): boolean {
	switch (mime) {
		case "image/png":
			return (
				logo.length >= 24 &&
				logo.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
			);
		case "image/jpeg":
			return (
				logo.length >= 4 &&
				logo[0] === 0xff &&
				logo[1] === 0xd8 &&
				logo[2] === 0xff
			);
		case "image/webp":
			return (
				logo.length >= 16 &&
				logo.toString("ascii", 0, 4) === "RIFF" &&
				logo.toString("ascii", 8, 12) === "WEBP"
			);
		default:
			return false;
	}
}

export function parseBrandPreset(input: unknown): PresetInput | null {
	if (!input || typeof input !== "object") return null;
	const {
		name,
		aspect,
		background,
		captionStyle,
		captionHighlightColor,
		logo,
	} = input as Record<string, unknown>;
	const allowedAspect = BRAND_ASPECTS.find((entry) => entry === aspect);
	const allowedStyle = BRAND_CAPTION_STYLES.find(
		(entry) => entry === captionStyle,
	);
	if (
		typeof name !== "string" ||
		!name.trim() ||
		name.trim().length > 80 ||
		!allowedAspect ||
		!allowedStyle ||
		typeof background !== "string" ||
		!colorPattern.test(background) ||
		typeof captionHighlightColor !== "string" ||
		!colorPattern.test(captionHighlightColor)
	) {
		return null;
	}
	const preset: PresetInput = {
		name: name.trim(),
		aspect: allowedAspect,
		background: background.toLowerCase(),
		captionStyle: allowedStyle,
		captionHighlightColor: captionHighlightColor.toLowerCase(),
	};
	if (logo === undefined) return preset;
	if (logo === null) return { ...preset, logo: null, logoMime: null };
	if (typeof logo !== "object") return null;
	const { mime, data } = logo as Record<string, unknown>;
	const logoMime = BRAND_LOGO_TYPES.find((type) => type === mime);
	if (
		!logoMime ||
		typeof data !== "string" ||
		data.length > Math.ceil(MAX_BRAND_LOGO_BYTES / 3) * 4
	)
		return null;
	const bytes = Buffer.from(data, "base64");
	if (
		bytes.length > MAX_BRAND_LOGO_BYTES ||
		bytes.toString("base64") !== data ||
		!checkLogo(bytes, logoMime)
	)
		return null;
	return { ...preset, logo: bytes, logoMime };
}

export async function listBrandPresets(ownerId: string) {
	const rows = await prisma.brandPreset.findMany({
		where: { ownerId },
		select: metadata,
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
	});
	return rows.map(displayPreset);
}

export function createBrandPreset(ownerId: string, preset: PresetInput) {
	return prisma.$transaction(async (tx) => {
		await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${ownerId} FOR UPDATE`;
		if (
			(await tx.brandPreset.count({ where: { ownerId } })) >= BRAND_PRESET_LIMIT
		)
			return null;
		const row = await tx.brandPreset.create({
			data: { ownerId, ...preset },
			select: metadata,
		});
		return displayPreset(row);
	});
}

export async function updateBrandPreset(
	ownerId: string,
	id: string,
	preset: PresetInput,
) {
	const [row] = await prisma.brandPreset.updateManyAndReturn({
		where: { id, ownerId },
		data: preset,
		select: metadata,
	});
	return row ? displayPreset(row) : null;
}

export async function deleteBrandPreset(ownerId: string, id: string) {
	const { count } = await prisma.brandPreset.deleteMany({
		where: { ownerId, id },
	});
	return count > 0;
}

export async function applyBrandPreset(
	ownerId: string,
	id: string,
	sessionId: string,
) {
	const row = await prisma.brandPreset.findFirst({
		where: { id, ownerId },
		select: { ...metadata, logo: true },
	});
	if (!row) return null;
	const { logo, ...fields } = row;
	if (!logo || !row.logoMime)
		return { ...displayPreset(fields), assetId: null };

	// The target's session prefix and infra stamp control the write. The content
	// hash makes replaying the same logo idempotent within that session.
	const assetId = createHash("sha256").update(logo).digest("hex").slice(0, 32);
	const key = await editorAssetKey(sessionId, assetId, ownerId);
	if (!key) return null;
	await putBufferObject(key, Buffer.from(logo), row.logoMime);
	return { ...displayPreset(fields), assetId };
}
