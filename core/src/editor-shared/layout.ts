import { trackSourceMs } from "./trackClips";
import type {
	AspectRatio,
	CanvasSettings,
	LayoutTrack,
	Scene,
	TrackSettings,
} from "./types";

/**
 * Where each video sits on the canvas for one scene. Pure geometry so the
 * preview and the server export can place things identically.
 */
export interface Tile {
	trackId: string;
	x: number;
	y: number;
	w: number;
	h: number;
	/** cover = crop to fill (cameras); contain = show it all (screens). */
	fit: "cover" | "contain";
}

export const ASPECT_SIZE: Record<AspectRatio, { w: number; h: number }> = {
	"16:9": { w: 1920, h: 1080 },
	"1:1": { w: 1080, h: 1080 },
	"9:16": { w: 1080, h: 1920 },
};

/** Spacing/radius are authored against the short side of a 1080p frame. */
export const unitScale = (w: number, h: number) => Math.min(w, h) / 1080;

/** Tracks that can appear on the canvas at take time `ms`. */
export function visibleTracks<T extends LayoutTrack>(
	tracks: T[],
	settings: Record<string, TrackSettings>,
	ms: number,
): T[] {
	return tracks.filter(
		(t) =>
			t.hasVideo &&
			!settings[t.id]?.hidden &&
			trackSourceMs(t, settings[t.id]?.clips, ms) !== null,
	);
}

/** Rows×cols for n tiles in a w×h box, choosing the cell shape closest to 16:9. */
function bestGrid(n: number, w: number, h: number, gap: number) {
	let best = { cols: 1, rows: n, score: Number.POSITIVE_INFINITY };
	for (let cols = 1; cols <= n; cols++) {
		const rows = Math.ceil(n / cols);
		const cw = (w - gap * (cols - 1)) / cols;
		const ch = (h - gap * (rows - 1)) / rows;
		if (cw <= 0 || ch <= 0) continue;
		// Penalize both crop (aspect mismatch) and wasted empty cells.
		const score =
			Math.abs(Math.log(cw / ch / (16 / 9))) + (rows * cols - n) * 0.35;
		if (score < best.score) best = { cols, rows, score };
	}
	return best;
}

function gridTiles(
	ids: string[],
	box: { x: number; y: number; w: number; h: number },
	gap: number,
	fit: Tile["fit"] = "cover",
): Tile[] {
	if (ids.length === 0) return [];
	const { cols, rows } = bestGrid(ids.length, box.w, box.h, gap);
	const cw = (box.w - gap * (cols - 1)) / cols;
	const ch = (box.h - gap * (rows - 1)) / rows;
	return ids.map((trackId, i) => {
		const row = Math.floor(i / cols);
		const inRow = Math.min(cols, ids.length - row * cols);
		// Center a short last row.
		const rowOffset = ((cols - inRow) * (cw + gap)) / 2;
		const col = i % cols;
		return {
			trackId,
			x: box.x + rowOffset + col * (cw + gap),
			y: box.y + row * (ch + gap),
			w: cw,
			h: ch,
			fit,
		};
	});
}

export function layoutScene(
	scene: Scene | undefined,
	visible: LayoutTrack[],
	canvas: CanvasSettings,
	w: number,
	h: number,
): Tile[] {
	if (visible.length === 0) return [];
	const unit = unitScale(w, h);
	const pad = canvas.spacing * unit;
	const gap = canvas.spacing * unit;
	const box = { x: pad, y: pad, w: w - pad * 2, h: h - pad * 2 };
	const layout = scene?.layout ?? "grid";
	const cams = visible.filter((t) => !t.isScreenShare);
	const screens = visible.filter((t) => t.isScreenShare);

	if (layout === "solo") {
		const focus =
			visible.find((t) => t.id === scene?.focusId) ?? cams[0] ?? visible[0];
		if (!focus) return [];
		return [
			{
				trackId: focus.id,
				...box,
				fit: focus.isScreenShare ? "contain" : "cover",
			},
		];
	}

	if (layout === "screen") {
		const screen =
			screens.find((t) => t.id === scene?.focusId) ?? screens[0] ?? null;
		if (screen) {
			const others = cams.map((t) => t.id);
			if (others.length === 0) {
				return [{ trackId: screen.id, ...box, fit: "contain" }];
			}
			const landscape = w >= h;
			if (landscape) {
				// Screen on the left, cameras stacked in a strip on the right.
				const stripW = Math.min(box.w * 0.24, box.h * 0.5);
				const screenBox = { ...box, w: box.w - stripW - gap };
				const stripH = Math.min(
					box.h,
					others.length * (stripW * 0.5625) + gap * (others.length - 1),
				);
				const strip = {
					x: box.x + screenBox.w + gap,
					y: box.y + (box.h - stripH) / 2,
					w: stripW,
					h: stripH,
				};
				return [
					{ trackId: screen.id, ...screenBox, fit: "contain" },
					...gridColumn(others, strip, gap),
				];
			}
			// Portrait / square: screen on top, cameras in a row below.
			const rowH = Math.min(box.h * 0.32, box.w * 0.5625);
			const screenBox = { ...box, h: box.h - rowH - gap };
			const row = { x: box.x, y: box.y + screenBox.h + gap, w: box.w, h: rowH };
			return [
				{ trackId: screen.id, ...screenBox, fit: "contain" },
				...gridTiles(others, row, gap),
			];
		}
		// No screen share in this stretch: fall back to the grid.
	}

	// Grid: cameras first, screens after.
	return gridTiles(
		[...cams, ...screens].map((t) => t.id),
		box,
		gap,
	).map((tile) => ({
		...tile,
		fit: screens.some((s) => s.id === tile.trackId) ? "contain" : "cover",
	}));
}

/** Equal-height tiles stacked in one column. */
function gridColumn(
	ids: string[],
	box: { x: number; y: number; w: number; h: number },
	gap: number,
): Tile[] {
	const th = (box.h - gap * (ids.length - 1)) / ids.length;
	return ids.map((trackId, i) => ({
		trackId,
		x: box.x,
		y: box.y + i * (th + gap),
		w: box.w,
		h: th,
		fit: "cover" as const,
	}));
}

/** Source crop for drawing a w×h video into a tile with the tile's fit. */
export function fitRect(
	videoW: number,
	videoH: number,
	tile: Tile,
): {
	sx: number;
	sy: number;
	sw: number;
	sh: number;
	dx: number;
	dy: number;
	dw: number;
	dh: number;
} {
	const va = videoW / videoH;
	const ta = tile.w / tile.h;
	if (tile.fit === "cover") {
		// Crop the source to the tile's shape, centered.
		if (va > ta) {
			const sw = videoH * ta;
			return {
				sx: (videoW - sw) / 2,
				sy: 0,
				sw,
				sh: videoH,
				dx: tile.x,
				dy: tile.y,
				dw: tile.w,
				dh: tile.h,
			};
		}
		const sh = videoW / ta;
		return {
			sx: 0,
			sy: (videoH - sh) / 2,
			sw: videoW,
			sh,
			dx: tile.x,
			dy: tile.y,
			dw: tile.w,
			dh: tile.h,
		};
	}
	// Contain: letterbox inside the tile.
	const scale = Math.min(tile.w / videoW, tile.h / videoH);
	const dw = videoW * scale;
	const dh = videoH * scale;
	return {
		sx: 0,
		sy: 0,
		sw: videoW,
		sh: videoH,
		dx: tile.x + (tile.w - dw) / 2,
		dy: tile.y + (tile.h - dh) / 2,
		dw,
		dh,
	};
}
