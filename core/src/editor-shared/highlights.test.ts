import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaptionWord } from "./captions";
import { suggestHighlights } from "./highlights";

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
	const suggestions = suggestHighlights(
		words,
		[{ id: "cut", startMs: 6500, endMs: 12000 }],
		24000,
	);
	assert.equal(suggestions.length, 2);
	assert.ok(
		suggestions.every((item) => item.endMs <= 6500 || item.startMs >= 12000),
	);
	assert.ok(suggestions.every((item) => !item.name.startsWith("um ")));
});
