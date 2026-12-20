import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIcs } from "./ics.ts";

const event = {
	uid: "calendar-test",
	start: new Date("2026-12-20T10:00:00Z"),
	end: new Date("2026-12-20T11:00:00Z"),
	url: "https://example.com/join/test",
};

for (const [name, title] of [
	["ASCII at the first fold", "a".repeat(67)],
	["ASCII across several folds", "a".repeat(220)],
	["accented text", "é".repeat(34)],
	["CJK text", "会議".repeat(12)],
	["emoji at the first fold", `${"a".repeat(66)}🎙️ interview`],
	["emoji at a continuation fold", `${"a".repeat(140)}🎙️ interview`],
] as const) {
	test(`calendar invite preserves ${name} within 75 UTF-8 octets per line`, () => {
		const calendar = buildIcs({ ...event, title });
		const encoded = Buffer.from(calendar, "utf8").toString("utf8");
		for (const line of encoded.split("\r\n")) {
			assert.ok(Buffer.byteLength(line, "utf8") <= 75);
		}
		const unfolded = encoded.replace(/\r\n[ \t]/g, "");
		assert.ok(unfolded.split("\r\n").includes(`SUMMARY:${title}`));
	});
}

test("folding also preserves escaped descriptions and their join link", () => {
	const description = `${"会議 🎙️; notes, ".repeat(15)}\nNext line`;
	const encoded = Buffer.from(
		buildIcs({ ...event, title: "Meeting", description }),
		"utf8",
	).toString("utf8");
	assert.ok(
		encoded.split("\r\n").every((line) => Buffer.byteLength(line) <= 75),
	);
	const unfolded = encoded.replace(/\r\n[ \t]/g, "");
	const escaped = `${"会議 🎙️\\; notes\\, ".repeat(15)}\\nNext line`;
	assert.ok(
		unfolded.includes(`DESCRIPTION:${escaped}\\nJoin: ${event.url}\r\n`),
	);
});

for (const [name, parameter] of [
	["Jane: Engineering", '"Jane: Engineering"'],
	["Jane; Engineering", '"Jane; Engineering"'],
	["Doe, Jane", '"Doe, Jane"'],
	["Jane Doe", "Jane Doe"],
	['Jane "JJ" Doe', "Jane ^'JJ^' Doe"],
	["Jane^nDoe", "Jane^^nDoe"],
	["Jane\r\nEngineering\rEast\nTeam", "Jane^nEngineering^nEast^nTeam"],
	["Jane\\Doe", "Jane\\Doe"],
	["研究室: 🎙️".repeat(12), `"${"研究室: 🎙️".repeat(12)}"`],
] as const) {
	test(`organizer address survives name ${JSON.stringify(name)}`, () => {
		const calendar = buildIcs({
			...event,
			title: "Meeting",
			organizerName: name,
			organizerEmail: "jane@example.com",
		});
		const unfolded = calendar.replace(/\r\n[ \t]/g, "");
		assert.equal(
			unfolded.split("\r\n").find((line) => line.startsWith("ORGANIZER")),
			`ORGANIZER;CN=${parameter}:mailto:jane@example.com`,
		);
	});
}
