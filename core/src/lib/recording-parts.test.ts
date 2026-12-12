import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { downloadRecordingParts } from "./recording-parts.ts";

test("prefetches chunks and assembles them in recording order across restarts", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "openside-recording-parts-"));
	try {
		const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
		const chunks = [
			header,
			Buffer.from("first"),
			null,
			header,
			Buffer.from("second"),
			Buffer.from("-part"),
			Buffer.from("-end"),
		];
		let releaseFirst = () => {};
		const first = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const started: number[] = [];
		const assembly = downloadRecordingParts(
			"track",
			chunks.map((_, index) => ({
				assetKey: String(index),
				startMs: index * 5000,
			})),
			dir,
			async (key) => {
				const index = Number(key);
				started.push(index);
				if (index === 0) await first;
				return chunks[index] ?? null;
			},
		);
		const prefetched = [...started];
		releaseFirst();
		const { parts, missing } = await assembly;

		assert.deepEqual(prefetched, [0, 1, 2, 3, 4, 5]);
		assert.equal(missing, 1);
		assert.deepEqual(
			parts.map((part) => part.startMs),
			[0, 15000],
		);
		assert.deepEqual(
			await Promise.all(parts.map((part) => readFile(part.rawPath))),
			[
				Buffer.concat([header, Buffer.from("first")]),
				Buffer.concat([header, Buffer.from("second-part-end")]),
			],
		);
	} finally {
		await rm(dir, { force: true, recursive: true });
	}
});
