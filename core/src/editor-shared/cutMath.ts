import type { Cut, Scene } from "./types";

/** Cuts shorter than this are dropped: they'd only be a click in the audio. */
export const MIN_CUT_MS = 50;

export const newId = (prefix = "c") =>
	`${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Add a removed range, merging it with any cut it touches or overlaps so the
 * list stays sorted and non-overlapping (the shape the server requires).
 */
export function addCut(
	cuts: Cut[],
	startMs: number,
	endMs: number,
	durationMs: number,
): Cut[] {
	let start = Math.max(0, Math.min(startMs, endMs));
	let end = Math.min(durationMs, Math.max(startMs, endMs));
	if (end - start < MIN_CUT_MS) return cuts;

	const kept: Cut[] = [];
	for (const cut of cuts) {
		if (cut.endMs < start || cut.startMs > end) {
			kept.push(cut);
		} else {
			start = Math.min(start, cut.startMs);
			end = Math.max(end, cut.endMs);
		}
	}
	kept.push({
		id: newId("c"),
		startMs: Math.round(start),
		endMs: Math.round(end),
	});
	return kept.sort((a, b) => a.startMs - b.startMs);
}

/** The cut covering `ms`, if any. */
export function cutAt(cuts: Cut[], ms: number): Cut | undefined {
	return cuts.find((cut) => ms >= cut.startMs && ms < cut.endMs);
}

/** Total length left once every cut is removed. */
export function keptDuration(cuts: Cut[], durationMs: number): number {
	const removed = cuts.reduce(
		(sum, cut) =>
			sum + Math.max(0, Math.min(cut.endMs, durationMs) - cut.startMs),
		0,
	);
	return Math.max(0, durationMs - removed);
}

/** Position of take time `ms` in the final (cut) video. */
export function toOutputMs(cuts: Cut[], ms: number): number {
	let removed = 0;
	for (const cut of cuts) {
		if (cut.startMs >= ms) break;
		removed += Math.min(cut.endMs, ms) - cut.startMs;
	}
	return Math.max(0, ms - removed);
}

/** The stretches that survive the cuts, in take time. */
export function keptRanges(
	cuts: Cut[],
	durationMs: number,
): { startMs: number; endMs: number }[] {
	const ranges: { startMs: number; endMs: number }[] = [];
	let cursor = 0;
	for (const cut of cuts) {
		const start = Math.max(0, Math.min(cut.startMs, durationMs));
		if (start > cursor) ranges.push({ startMs: cursor, endMs: start });
		cursor = Math.max(cursor, Math.min(cut.endMs, durationMs));
	}
	if (cursor < durationMs) ranges.push({ startMs: cursor, endMs: durationMs });
	return ranges;
}

/** `m:ss.t`, or `h:mm:ss.t` past an hour. */
export function formatTime(ms: number, tenths = true): string {
	const safe = Math.max(0, ms);
	const totalSeconds = Math.floor(safe / 1000);
	const h = Math.floor(totalSeconds / 3600);
	const m = Math.floor((totalSeconds % 3600) / 60);
	const s = totalSeconds % 60;
	const tail = tenths ? `.${Math.floor((safe % 1000) / 100)}` : "";
	const ss = String(s).padStart(2, "0");
	return h > 0
		? `${h}:${String(m).padStart(2, "0")}:${ss}${tail}`
		: `${m}:${ss}${tail}`;
}

/**
 * The piece of timeline around `ms`, bounded by edit points, cut edges and
 * the ends of the take. Null inside a cut.
 */
export function segmentAt(
	cuts: Cut[],
	splits: number[],
	durationMs: number,
	ms: number,
): { startMs: number; endMs: number } | null {
	if (cutAt(cuts, ms)) return null;
	let start = 0;
	let end = durationMs;
	for (const at of splits) {
		if (at <= ms && at > start) start = at;
		if (at > ms && at < end) end = at;
	}
	for (const cut of cuts) {
		if (cut.endMs <= ms && cut.endMs > start) start = cut.endMs;
		if (cut.startMs > ms && cut.startMs < end) end = cut.startMs;
	}
	return { startMs: start, endMs: end };
}

/** The scene in effect at `ms`. */
export function sceneAt(scenes: Scene[], ms: number): Scene | undefined {
	let found = scenes[0];
	for (const scene of scenes) {
		if (scene.startMs <= ms) found = scene;
		else break;
	}
	return found;
}
