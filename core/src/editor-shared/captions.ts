import { cutAt, toOutputMs } from "./cutMath";
import type { AspectRatio, Cut, LayoutTrack, TrackSettings } from "./types";

/** Take time → output time, or null where the take is cut away. */
export type TimeMapper = (takeMs: number) => number | null;

/** The editor's mapping (plain cut math). The export uses the render plan's
 *  frame-exact one instead (planTimeMapper in timeline.ts). */
export const cutTimeMapper =
	(cuts: Cut[]): TimeMapper =>
	(ms) =>
		cutAt(cuts, ms) ? null : toOutputMs(cuts, ms);

/** A transcript word on the take's timeline. */
export interface CaptionWord {
	startMs: number;
	endMs: number;
	text: string;
	filler: boolean;
	/** Which speaker's track it came from. */
	trackId: string;
	/** Stable source identity for corrections when the word is moved. */
	sourceKey?: string;
}

export function captionWordKey(word: CaptionWord): string {
	return (
		word.sourceKey ??
		`${word.trackId}:${Math.round(word.startMs)}:${Math.round(word.endMs)}`
	);
}

export function correctedWord<T extends CaptionWord>(
	word: T,
	corrections: Record<string, string>,
): T {
	const text = corrections[captionWordKey(word)];
	return text === undefined ? word : { ...word, text };
}

export function placeCaptionWords<T extends CaptionWord>(
	words: T[],
	tracks: LayoutTrack[],
	settings: Record<string, TrackSettings>,
): T[] {
	const offsets = new Map(tracks.map((track) => [track.id, track.offsetMs]));
	return words
		.flatMap((word) => {
			const clips = settings[word.trackId]?.clips;
			const offset = offsets.get(word.trackId) ?? 0;
			if (!clips) return [word];
			return clips.flatMap((clip) => {
				const start = Math.max(word.startMs - offset, clip.sourceMs);
				const end = Math.min(
					word.endMs - offset,
					clip.sourceMs + clip.durationMs,
				);
				if (end <= start) return [];
				return [
					{
						...word,
						sourceKey: captionWordKey(word),
						startMs: clip.startMs + start - clip.sourceMs,
						endMs: clip.startMs + end - clip.sourceMs,
					},
				];
			});
		})
		.sort((a, b) => a.startMs - b.startMs);
}

/** One caption on screen, in OUTPUT time (after cuts). */
export interface CaptionCue {
	startMs: number;
	endMs: number;
	words: { text: string; startMs: number; endMs: number }[];
}

/** Longest caption line set, by frame shape (portrait has little width). */
export const CAPTION_MAX_CHARS: Record<AspectRatio, number> = {
	"16:9": 42,
	"1:1": 30,
	"9:16": 22,
};

/** A silence this long ends a caption. */
const GAP_MS = 700;
const MAX_CUE_MS = 3200;
/** Keep the last caption up a little after the final word. */
const HOLD_MS = 300;

/**
 * Group transcript words into captions on the final video's timeline:
 * cut words and filler words are dropped, and a caption ends at a pause, a
 * speaker change, its length limit or after ~3 s. Shared by the editor
 * preview and the export, so both show the same captions at the same time.
 */
export function buildCaptionCues(
	words: CaptionWord[],
	mapTime: TimeMapper,
	maxChars: number,
): CaptionCue[] {
	const kept = words
		.filter((w) => !w.filler)
		.flatMap((w) => {
			// A word whose middle is cut away is gone from the video.
			if (mapTime((w.startMs + w.endMs) / 2) === null) return [];
			const start = mapTime(w.startMs) ?? mapTime((w.startMs + w.endMs) / 2);
			const end = mapTime(w.endMs) ?? mapTime((w.startMs + w.endMs) / 2);
			if (start === null || end === null) return [];
			return [{ ...w, startMs: start, endMs: Math.max(end, start + 1) }];
		})
		.sort((a, b) => a.startMs - b.startMs);

	const cues: (CaptionCue & { trackId: string; chars: number })[] = [];
	for (const word of kept) {
		const last = cues[cues.length - 1];
		const lastWord = last?.words[last.words.length - 1];
		const fits =
			last &&
			lastWord &&
			last.trackId === word.trackId &&
			word.startMs - lastWord.endMs < GAP_MS &&
			last.chars + 1 + word.text.length <= maxChars &&
			word.endMs - last.startMs <= MAX_CUE_MS &&
			// A sentence end starts the next caption fresh.
			!/[.?!]$/.test(lastWord.text);
		if (fits) {
			last.words.push({
				text: word.text,
				startMs: word.startMs,
				endMs: word.endMs,
			});
			last.endMs = word.endMs;
			last.chars += 1 + word.text.length;
		} else {
			cues.push({
				startMs: word.startMs,
				endMs: word.endMs,
				words: [{ text: word.text, startMs: word.startMs, endMs: word.endMs }],
				trackId: word.trackId,
				chars: word.text.length,
			});
		}
	}

	return cues.map((cue, i) => {
		const next = cues[i + 1];
		const end = Math.min(
			cue.endMs + HOLD_MS,
			next ? next.startMs : Number.POSITIVE_INFINITY,
		);
		return { startMs: cue.startMs, endMs: end, words: cue.words };
	});
}

/** The caption showing at output time `ms`. */
export function cueAt(cues: CaptionCue[], ms: number): CaptionCue | undefined {
	let lo = 0;
	let hi = cues.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const cue = cues[mid] as CaptionCue;
		if (ms < cue.startMs) hi = mid - 1;
		else if (ms >= cue.endMs) lo = mid + 1;
		else return cue;
	}
	return undefined;
}
