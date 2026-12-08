import {
	type AspectRatio,
	type CaptionStyle,
	type EditState,
	MAX_EDIT_LAYERS,
} from "./types";

export const BRAND_ASPECTS = ["16:9", "1:1", "9:16"] as const;
export const BRAND_CAPTION_STYLES = ["outline", "box"] as const;
export const BRAND_LOGO_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
] as const;
export const BRAND_PRESET_LIMIT = 20;
export const BRAND_LOGO_LAYER_ID = "brand-preset-logo";

export interface BrandSettings {
	aspect: AspectRatio;
	background: string;
	captionStyle: CaptionStyle;
	captionHighlightColor: string;
}

export interface BrandPreset extends BrandSettings {
	id: string;
	name: string;
	hasLogo: boolean;
}

/** Apply as a single edit. Previously applied branding is replaced in place. */
export function brandEdit(
	edit: EditState,
	preset: BrandPreset & { assetId: string | null },
	durationMs: number,
): Pick<EditState, "canvas" | "captions" | "layers"> | null {
	const layers = edit.layers.filter(
		(layer) => layer.id !== BRAND_LOGO_LAYER_ID,
	);
	const priorLogo = edit.layers.findIndex(
		(layer) => layer.id === BRAND_LOGO_LAYER_ID,
	);
	if (preset.assetId) {
		if (durationMs < 1 || layers.length >= MAX_EDIT_LAYERS) return null;
		layers.splice(priorLogo === -1 ? layers.length : priorLogo, 0, {
			id: BRAND_LOGO_LAYER_ID,
			kind: "image",
			assetId: preset.assetId,
			name: `${preset.name} logo`,
			position: "top-right",
			size: 20,
			startMs: 0,
			endMs: durationMs,
		});
	}
	return {
		canvas: {
			...edit.canvas,
			aspect: preset.aspect,
			background: preset.background,
		},
		captions: {
			...edit.captions,
			style: preset.captionStyle,
			highlightColor: preset.captionHighlightColor,
		},
		layers,
	};
}
