import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaptionWord } from "./captions";
import { buildTranscriptInsights } from "./transcriptInsights";

function passage(text: string, startMs: number): CaptionWord[] {
	return text.split(" ").map((word, index) => ({
		text: word,
		startMs: startMs + index * 550,
		endMs: startMs + index * 550 + 450,
		trackId: "speaker",
		filler: word === "um",
	}));
}

test("highlight suggestions stay within retained footage and omit filler words from names", () => {
	const words = [
		...passage("um the first useful sentence is still here.", 500),
		...passage("this full passage has already been cut away.", 7000),
		...passage("this final passage is also worth keeping.", 15000),
	];
	const { highlights } = buildTranscriptInsights(
		words,
		[{ id: "cut", startMs: 6500, endMs: 12000 }],
		24000,
	);
	assert.equal(highlights.length, 2);
	assert.ok(
		highlights.every((item) => item.endMs <= 6500 || item.startMs >= 12000),
	);
	assert.ok(highlights.every((item) => !item.name.startsWith("um ")));
});

test("chapters seek take time while show notes use the shortened video's timestamps", () => {
	const words = [
		...passage("um Corrected topic appears in the opening transcript.", 1000),
		...passage("This part cannot appear in the edited notes.", 19000),
		...passage("私たちは 録音を 編集します 。", 45000),
		...passage("次に 設定を 確認します 。", 52000),
	];
	const insights = buildTranscriptInsights(
		words,
		[{ id: "cut", startMs: 14000, endMs: 27000 }],
		72000,
	);
	assert.deepEqual(
		insights.chapters.map(({ startMs, outputMs }) => [startMs, outputMs]),
		[
			[1550, 1550],
			[45000, 32000],
		],
	);
	assert.match(insights.showNotes, /0:01 Corrected topic/);
	assert.match(insights.showNotes, /0:32 私たちは録音を編集します。/);
	assert.doesNotMatch(insights.showNotes, /cannot appear|\bum\b/);
});

test("highlight ranking returns non-overlapping excerpts and clip bounds", () => {
	const words = [
		...passage("We begin by describing the first practical example.", 0),
		...passage(
			"The important result helps us explain the next concrete step.",
			5000,
		),
		...passage("We finish that example with one more observation.", 10800),
		...passage("The final passage introduces an independent subject.", 29000),
	];
	const { highlights } = buildTranscriptInsights(words, [], 39000);
	assert.equal(highlights.length, 3);
	assert.match(
		highlights[0]?.excerpt ?? "",
		/first practical example.*important result/,
	);
	assert.equal(highlights[0]?.startMs, 0);
	assert.ok(highlights.some((item) => item.outputMs === 29000));
	const chronological = highlights.sort(
		(left, right) => left.startMs - right.startMs,
	);
	assert.ok(
		chronological
			.slice(1)
			.every(
				(item, index) => item.startMs >= (chronological[index]?.endMs ?? 0),
			),
	);
});

test("sparse and filler-only edits do not invent text or clips", () => {
	assert.deepEqual(buildTranscriptInsights(passage("um um um", 0), [], 4000), {
		chapters: [],
		highlights: [],
		showNotes: "",
	});
	const single = buildTranscriptInsights(passage("Hola!", 1000), [], 5000);
	assert.equal(single.showNotes, "0:01 Hola!");
	assert.equal(single.chapters[0]?.title, "Hola");
	assert.deepEqual(single.highlights, []);
});
