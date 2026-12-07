import { keptRanges, sceneAt } from "./cutMath";
import { layerAt } from "./layers";
import { type Tile, layoutScene, visibleTracks } from "./layout";
import type { EditLayer, EditState, LayoutTrack, Scene } from "./types";
import { clipAt } from "./trackClips";

/**
 * A stretch of the final video whose picture layout doesn't change: one kept
 * range of the take, cut further wherever a scene starts or a track joins or
 * leaves. Times are whole frames so video (frame-quantized) and audio
 * (sample-exact) cut at exactly the same instants and never drift apart.
 */
export interface RenderPiece {
	/** Take-time frame range [startFrame, endFrame). */
	startFrame: number;
	endFrame: number;
	scene: Scene | undefined;
	/** Video placement in output pixels, back to front. */
	tiles: Tile[];
	/** For independently edited tracks, local source ms minus timeline ms. */
	trackShifts: Record<string, number>;
	layers: EditLayer[];
}

export interface RenderPlan {
	fps: number;
	width: number;
	height: number;
	pieces: RenderPiece[];
	/** Length of the final video. */
	totalFrames: number;
}

const sameTiles = (a: Tile[], b: Tile[]) =>
	a.length === b.length &&
	a.every((tile, i) => {
		const other = b[i];
		return (
			!!other &&
			tile.trackId === other.trackId &&
			tile.fit === other.fit &&
			Math.abs(tile.x - other.x) < 0.5 &&
			Math.abs(tile.y - other.y) < 0.5 &&
			Math.abs(tile.w - other.w) < 0.5 &&
			Math.abs(tile.h - other.h) < 0.5
		);
	});

export const frameToMs = (frame: number, fps: number) => (frame * 1000) / fps;
export const msToFrame = (ms: number, fps: number) =>
	Math.round((ms * fps) / 1000);

/** Everything the export renderer needs to draw the edit, in render order. */
export function buildRenderPlan(
	edit: EditState,
	tracks: LayoutTrack[],
	durationMs: number,
	fps: number,
	size: { width: number; height: number },
): RenderPlan {
	// Frames where the layout may change.
	const boundaries = new Set<number>();
	for (const scene of edit.scenes)
		boundaries.add(msToFrame(scene.startMs, fps));
	for (const layer of edit.layers) {
		boundaries.add(msToFrame(layer.startMs, fps));
		boundaries.add(msToFrame(layer.endMs, fps));
	}
	for (const track of tracks) {
		const clips = edit.tracks[track.id]?.clips;
		if (clips) {
			for (const clip of clips) {
				boundaries.add(msToFrame(clip.startMs, fps));
				boundaries.add(msToFrame(clip.startMs + clip.durationMs, fps));
			}
		} else {
			boundaries.add(msToFrame(track.offsetMs, fps));
			boundaries.add(msToFrame(track.offsetMs + track.durationMs, fps));
		}
	}
	const sortedBoundaries = [...boundaries].sort((a, b) => a - b);

	const pieces: RenderPiece[] = [];
	for (const range of keptRanges(edit.cuts, durationMs)) {
		const start = msToFrame(range.startMs, fps);
		const end = msToFrame(range.endMs, fps);
		if (end <= start) continue;
		const cutsAt = [
			start,
			...sortedBoundaries.filter((f) => f > start && f < end),
			end,
		];
		for (let i = 0; i < cutsAt.length - 1; i++) {
			const startFrame = cutsAt[i] ?? start;
			const endFrame = cutsAt[i + 1] ?? end;
			if (endFrame <= startFrame) continue;
			// Decide the layout at the piece's middle: robust to a boundary
			// rounding onto the frame just before a track actually starts.
			const midMs = frameToMs((startFrame + endFrame) / 2, fps);
			const scene = sceneAt(edit.scenes, midMs);
			const layers = edit.layers.filter((layer) => layerAt(layer, midMs));
			const trackShifts: Record<string, number> = {};
			for (const track of tracks) {
				const clips = edit.tracks[track.id]?.clips;
				const clip = clips && clipAt(clips, midMs);
				if (clip) trackShifts[track.id] = clip.sourceMs - clip.startMs;
			}
			const visible = visibleTracks(tracks, edit.tracks, midMs);
			const tiles = layoutScene(
				scene,
				visible,
				edit.canvas,
				size.width,
				size.height,
			);
			const prev = pieces[pieces.length - 1];
			if (
				prev &&
				prev.endFrame === startFrame &&
				sameTiles(prev.tiles, tiles) &&
				prev.layers.length === layers.length &&
				prev.layers.every((layer, index) => layer.id === layers[index]?.id) &&
				Object.keys(prev.trackShifts).length ===
					Object.keys(trackShifts).length &&
				Object.entries(trackShifts).every(
					([id, shift]) => prev.trackShifts[id] === shift,
				)
			) {
				prev.endFrame = endFrame;
			} else {
				pieces.push({
					startFrame,
					endFrame,
					scene,
					tiles,
					trackShifts,
					layers,
				});
			}
		}
	}

	return {
		fps,
		width: size.width,
		height: size.height,
		pieces,
		totalFrames: pieces.reduce((n, p) => n + (p.endFrame - p.startFrame), 0),
	};
}

/**
 * Take time → output time through the plan's whole-frame pieces: the exact
 * timeline the export renders, so overlays (captions) land on the right frame
 * even after hundreds of cuts. Null where the take is cut away.
 */
export function planTimeMapper(
	plan: RenderPlan,
): (takeMs: number) => number | null {
	const starts: number[] = [];
	let out = 0;
	for (const piece of plan.pieces) {
		starts.push(out);
		out += piece.endFrame - piece.startFrame;
	}
	return (takeMs) => {
		const frame = (takeMs * plan.fps) / 1000;
		let lo = 0;
		let hi = plan.pieces.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const piece = plan.pieces[mid] as RenderPiece;
			if (frame < piece.startFrame) hi = mid - 1;
			else if (frame >= piece.endFrame) lo = mid + 1;
			else {
				const outFrame = (starts[mid] as number) + (frame - piece.startFrame);
				return (outFrame * 1000) / plan.fps;
			}
		}
		return null;
	};
}
