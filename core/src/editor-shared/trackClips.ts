import type { LayoutTrack, TrackClip } from "./types";

export function trackClips(
	track: LayoutTrack,
	clips?: TrackClip[],
): TrackClip[] {
	return (
		clips ?? [
			{ sourceMs: 0, startMs: track.offsetMs, durationMs: track.durationMs },
		]
	);
}

export function clipAt(clips: TrackClip[], ms: number): TrackClip | undefined {
	return clips.find(
		(clip) => ms >= clip.startMs && ms < clip.startMs + clip.durationMs,
	);
}

export function trackSourceMs(
	track: LayoutTrack,
	clips: TrackClip[] | undefined,
	ms: number,
): number | null {
	if (!clips) {
		const source = ms - track.offsetMs;
		return source >= 0 && source < track.durationMs ? source : null;
	}
	const clip = clipAt(clips, ms);
	if (!clip) return null;
	const source = clip.sourceMs + ms - clip.startMs;
	return source < track.durationMs ? source : null;
}

export function splitTrackClip(clips: TrackClip[], ms: number): TrackClip[] {
	const at = Math.round(ms);
	const clip = clipAt(clips, at);
	if (!clip || at === clip.startMs) return clips;
	const left = at - clip.startMs;
	return clips.flatMap((item) =>
		item === clip
			? [
					{ ...item, durationMs: left },
					{
						startMs: at,
						sourceMs: item.sourceMs + left,
						durationMs: item.durationMs - left,
					},
				]
			: [item],
	);
}

export function swapTrackClips(
	clips: TrackClip[],
	startMs: number,
	direction: -1 | 1,
): TrackClip[] {
	const index = clips.findIndex((clip) => clip.startMs === startMs);
	const leftIndex = Math.min(index, index + direction);
	const first = clips[leftIndex];
	const second = clips[leftIndex + 1];
	if (index === -1 || !first || !second) return clips;
	const end = second.startMs + second.durationMs;
	return clips.map((clip, i) => {
		if (i === leftIndex) return { ...second, startMs: first.startMs };
		if (i === leftIndex + 1)
			return { ...first, startMs: end - first.durationMs };
		return clip;
	});
}

export function cutTrackRange(
	clips: TrackClip[],
	startMs: number,
	endMs: number,
): TrackClip[] {
	const start = Math.round(startMs);
	const end = Math.round(endMs);
	if (end <= start) return clips;
	return splitTrackClip(splitTrackClip(clips, start), end).filter(
		(clip) => clip.startMs < start || clip.startMs >= end,
	);
}
