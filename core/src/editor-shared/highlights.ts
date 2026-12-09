import type { CaptionWord } from "./captions";
import { keptRanges } from "./cutMath";
import type { Cut } from "./types";

interface Highlight {
	name: string;
	startMs: number;
	endMs: number;
}

/** Suggest complete stretches of speech from the material still in the edit. */
export function suggestHighlights(
	words: CaptionWord[],
	cuts: Cut[],
	durationMs: number,
): Highlight[] {
	const candidates: (Highlight & { score: number })[] = [];
	const ranges = keptRanges(cuts, durationMs);
	let rangeId = 0;
	let group: CaptionWord[] = [];
	let lastEnd = 0;
	const finish = () => {
		const first = group[0];
		const last = group[group.length - 1];
		const speech = group.filter((word) => !word.filler);
		if (
			first &&
			last &&
			speech.length >= 6 &&
			lastEnd - first.startMs >= 3000
		) {
			candidates.push({
				name: speech
					.slice(0, 7)
					.map((word) => word.text)
					.join(" ")
					.slice(0, 80),
				startMs: first.startMs,
				endMs: lastEnd,
				score:
					Math.min(speech.length, 40) / Math.max(1, group.length) +
					(/[.!?]["')\]]?$/.test(last.text) ? 0.5 : 0) +
					Math.min(speech.length, 25) / 25,
			});
		}
		group = [];
		lastEnd = 0;
	};

	for (const word of words) {
		while (
			ranges[rangeId] &&
			word.startMs >= (ranges[rangeId]?.endMs ?? Number.POSITIVE_INFINITY)
		) {
			finish();
			rangeId++;
		}
		const range = ranges[rangeId];
		if (!range || word.startMs < range.startMs || word.endMs > range.endMs)
			continue;
		const first = group[0];
		if (
			first &&
			(word.startMs - lastEnd > 1300 || word.endMs - first.startMs > 24000)
		)
			finish();
		group.push(word);
		lastEnd = Math.max(lastEnd, word.endMs);
		if (
			lastEnd - (group[0]?.startMs ?? 0) >= 9000 &&
			/[.!?]["')\]]?$/.test(word.text)
		)
			finish();
	}
	finish();
	return candidates
		.sort((a, b) => b.score - a.score)
		.slice(0, 3)
		.map(({ name, startMs, endMs }) => ({ name, startMs, endMs }));
}
