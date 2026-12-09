import type { EditLayer, LayerPosition } from "./types";

export const LAYER_POSITIONS: LayerPosition[] = [
	"top-left",
	"top-right",
	"bottom-left",
	"bottom-right",
	"center",
];

export function layerAt(layer: EditLayer, ms: number): boolean {
	return layer.startMs <= ms && ms < layer.endMs;
}

export function layerFontSize(
	size: number,
	width: number,
	height: number,
	text: string,
): number {
	return Math.round(
		Math.min(
			Math.min(width, height) * size * 0.12,
			(width * 0.9) / [...text].length,
		),
	);
}

export function layerAnchor(
	position: LayerPosition,
	width: number,
	height: number,
) {
	const pad = Math.min(width, height) * 0.035;
	if (position === "center")
		return { x: width / 2, y: height / 2, ax: 0.5, ay: 0.5 };
	const left = position.endsWith("left");
	const top = position.startsWith("top");
	return {
		x: left ? pad : width - pad,
		y: top ? pad : height - pad,
		ax: left ? 0 : 1,
		ay: top ? 0 : 1,
	};
}

export function layerBox(
	layer: Extract<EditLayer, { kind: "image" | "video" }>,
	width: number,
	height: number,
	mediaWidth: number,
	mediaHeight: number,
) {
	const scale = Math.min(
		(width * layer.size) / mediaWidth,
		(height * 0.9) / mediaHeight,
	);
	const w = Math.max(2, Math.floor((mediaWidth * scale) / 2) * 2);
	const h = Math.max(2, Math.floor((mediaHeight * scale) / 2) * 2);
	const anchor = layerAnchor(layer.position, width, height);
	return {
		w,
		h,
		x: Math.round(anchor.x - anchor.ax * w),
		y: Math.round(anchor.y - anchor.ay * h),
	};
}
