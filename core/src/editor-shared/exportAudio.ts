import { type RenderPlan, msToFrame } from "./timeline";
import type { EditState, LayoutTrack } from "./types";

export const NO_AUDIBLE_EXPORT_AUDIO = "The edit has no audible audio.";

export function isAudibleTrack(edit: EditState, track: LayoutTrack): boolean {
	const settings = edit.tracks[track.id];
	return track.hasAudio && !settings?.muted && (settings?.volume ?? 1) > 0;
}

export function hasRetainedTrackAudio(
	plan: RenderPlan,
	edit: EditState,
	track: LayoutTrack,
): boolean {
	if (!isAudibleTrack(edit, track)) return false;
	if (edit.tracks[track.id]?.clips) {
		return plan.pieces.some(
			(piece) => piece.trackShifts[track.id] !== undefined,
		);
	}
	const start = msToFrame(track.offsetMs, plan.fps);
	const end = msToFrame(track.offsetMs + track.durationMs, plan.fps);
	return plan.pieces.some(
		(piece) => piece.startFrame < end && piece.endFrame > start,
	);
}

export function hasRetainedMusic(plan: RenderPlan): boolean {
	return plan.pieces.some((piece) =>
		piece.layers.some((layer) => layer.kind === "music" && layer.volume > 0),
	);
}
