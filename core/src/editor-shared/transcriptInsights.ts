import type { CaptionWord } from "./captions";
import { formatTime, keptDuration, keptRanges } from "./cutMath";
import type { Cut } from "./types";

const SENTENCE_END = /[.!?。！？؟।॥…][\p{Pe}\p{Pf}"']*$/u;
const HAS_LETTER = /[\p{L}\p{N}]/u;
const JOIN_WITHOUT_SPACES =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

interface Passage {
	startMs: number;
	endMs: number;
	outputMs: number;
	trackId: string;
	rangeIndex: number;
	text: string;
	wordCount: number;
	complete: boolean;
}

interface Chapter {
	startMs: number;
	outputMs: number;
	title: string;
	note: string;
}

interface Highlight {
	name: string;
	excerpt: string;
	startMs: number;
	endMs: number;
	outputMs: number;
}

function joinText(left: string, right: string): string {
	if (!left) return right;
	const last = left[left.length - 1] ?? "";
	const first = right[0] ?? "";
	const noSpace =
		/^[,.;:!?，。！？、：；\p{Pe}\p{Pf}]/u.test(first) ||
		/[\p{Ps}\p{Pi}]/u.test(last) ||
		(JOIN_WITHOUT_SPACES.test(last) && JOIN_WITHOUT_SPACES.test(first));
	return `${left}${noSpace ? "" : " "}${right}`;
}

function shorten(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const slice = text.slice(0, limit - 1);
	const breakAt = slice.lastIndexOf(" ");
	const end = breakAt >= limit * 0.6 ? breakAt : slice.length;
	return `${slice.slice(0, end).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

function openingText(text: string): string {
	return shorten(text.replace(/[\s.!?,;:。！？؟।॥]+$/u, ""), 76);
}

/** The input is sorted by take time and already includes clip moves and corrections. */
function retainedPassages(
	words: readonly CaptionWord[],
	cuts: Cut[],
	durationMs: number,
): Passage[] {
	const result: Passage[] = [];
	const ranges = keptRanges(cuts, durationMs);
	let rangeIndex = 0;
	let retainedBefore = 0;
	let active: Passage | undefined;
	for (const word of words) {
		const text = word.text.trim().replace(/\s+/g, " ");
		if (word.filler || !text || word.endMs <= word.startMs) continue;
		for (
			let range = ranges[rangeIndex];
			range && word.startMs >= range.endMs;
			range = ranges[rangeIndex]
		) {
			retainedBefore += range.endMs - range.startMs;
			rangeIndex++;
		}
		const range = ranges[rangeIndex];
		if (!range) break;
		if (word.startMs < range.startMs || word.endMs > range.endMs) continue;
		if (
			!active ||
			active.rangeIndex !== rangeIndex ||
			active.trackId !== word.trackId ||
			word.startMs - active.endMs > 1500 ||
			word.endMs - active.startMs > 16000
		) {
			active = {
				startMs: word.startMs,
				endMs: word.endMs,
				outputMs: retainedBefore + word.startMs - range.startMs,
				trackId: word.trackId,
				rangeIndex,
				text: "",
				wordCount: 0,
				complete: false,
			};
			result.push(active);
		}
		active.endMs = Math.max(active.endMs, word.endMs);
		active.text = joinText(active.text, text);
		active.wordCount += HAS_LETTER.test(text) ? 1 : 0;
		active.complete = SENTENCE_END.test(text);
		if (active.complete) active = undefined;
	}
	return result.filter((passage) => passage.wordCount > 0);
}

function chapterSampleScore(item: Passage): number {
	return Math.min(item.text.length, 130) + (item.complete ? 30 : 0);
}

function chapterList(passages: Passage[], editedDuration: number): Chapter[] {
	const first = passages[0];
	if (!first) return [];
	const result: Chapter[] = [];
	const stride = Math.max(30_000, editedDuration / 10);
	const latestStart =
		passages.reduce(
			(lastEnd, item) =>
				Math.max(lastEnd, item.outputMs + item.endMs - item.startMs),
			0,
		) - 8000;
	let start = first;
	let representative = first;
	const finish = () => {
		result.push({
			startMs: start.startMs,
			outputMs: start.outputMs,
			title: openingText(representative.text),
			note: shorten(representative.text, 260),
		});
	};
	let next = first.outputMs + stride;
	for (const passage of passages) {
		if (
			passage.outputMs >= next &&
			passage.outputMs <= latestStart &&
			passage.text.length >= 6
		) {
			finish();
			start = representative = passage;
			next = passage.outputMs + stride;
		}
		// Favor a substantive opening passage within the new chapter's first few seconds.
		if (
			passage.outputMs - start.outputMs <= 12000 &&
			chapterSampleScore(passage) > chapterSampleScore(representative)
		) {
			representative = passage;
		}
	}
	finish();
	return result;
}

function rankHighlights(passages: Passage[]): Highlight[] {
	const candidates: (Highlight & { score: number })[] = [];
	for (let index = 0; index < passages.length; index++) {
		const first = passages[index];
		if (!first) continue;
		let text = first.text;
		let wordCount = first.wordCount;
		let last = first;
		// A short sentence can be paired with the same speaker's next sentence.
		for (
			let nextIndex = index + 1;
			nextIndex <= index + 2 && last.endMs - first.startMs < 8000;
			nextIndex++
		) {
			const next = passages[nextIndex];
			if (
				!next ||
				next.rangeIndex !== first.rangeIndex ||
				next.trackId !== first.trackId ||
				next.startMs - last.endMs > 1400 ||
				next.endMs - first.startMs > 24000
			)
				break;
			last = next;
			text = joinText(text, next.text);
			wordCount += next.wordCount;
		}
		const length = last.endMs - first.startMs;
		const wordsEnough =
			wordCount >= 6 || (JOIN_WITHOUT_SPACES.test(text) && text.length >= 12);
		if (!wordsEnough || length < 3000 || length > 24000) continue;
		candidates.push({
			name: openingText(first.text),
			excerpt: shorten(text, 240),
			startMs: first.startMs,
			endMs: last.endMs,
			outputMs: first.outputMs,
			score:
				(last.complete ? 4 : 0) +
				Math.min(wordCount, 32) / 8 +
				2 -
				Math.abs(length - 12000) / 12000,
		});
	}
	const selected: Highlight[] = [];
	for (const { score: _, ...candidate } of candidates.sort(
		(a, b) => b.score - a.score || a.startMs - b.startMs,
	)) {
		if (
			selected.some(
				(highlight) =>
					candidate.startMs < highlight.endMs &&
					candidate.endMs > highlight.startMs,
			)
		)
			continue;
		selected.push(candidate);
		if (selected.length === 3) break;
	}
	return selected;
}

export function buildTranscriptInsights(
	words: readonly CaptionWord[],
	cuts: Cut[],
	durationMs: number,
) {
	const retained = retainedPassages(words, cuts, durationMs);
	const chapters = chapterList(retained, keptDuration(cuts, durationMs));
	return {
		chapters,
		highlights: rankHighlights(retained),
		showNotes: chapters
			.map(({ outputMs, note }) => `${formatTime(outputMs, false)} ${note}`)
			.join("\n\n"),
	};
}
