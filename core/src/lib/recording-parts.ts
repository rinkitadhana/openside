import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { type TimelinePart, startsContainer } from "./media-compose.ts";

const DOWNLOAD_CONCURRENCY = 6;

/**
 * Download a track's chunks - several at a time, written in order - and split
 * them into recorder parts: every chunk that opens a fresh container is a
 * recorder restart (codec fallback, lost device, pause, periodic rotation).
 * Never holds more than a few chunks in memory.
 */
export async function downloadRecordingParts(
	recId: string,
	ordered: { assetKey: string; startMs: number }[],
	tmpDir: string,
	downloadChunk: (key: string) => Promise<Buffer | null>,
): Promise<{ parts: TimelinePart[]; missing: number }> {
	const parts: TimelinePart[] = [];
	let current: TimelinePart | null = null;
	let missing = 0;

	const pending: Promise<Buffer | null>[] = [];
	const remaining = ordered.values();
	const fill = () => {
		while (pending.length < DOWNLOAD_CONCURRENCY) {
			const next = remaining.next();
			if (next.done) return;
			const download = downloadChunk(next.value.assetKey);
			// Awaited below in order; this only keeps a failure that's still
			// queued behind an earlier one from going unhandled.
			download.catch(() => undefined);
			pending.push(download);
		}
	};
	fill();

	for (const seg of ordered) {
		const buf = await pending.shift();
		fill();
		if (!buf) {
			missing++;
			continue;
		}
		if (!current || startsContainer(buf)) {
			current = {
				rawPath: path.join(tmpDir, `${recId}-raw-${parts.length}.bin`),
				startMs: seg.startMs,
			};
			parts.push(current);
			await writeFile(current.rawPath, Buffer.alloc(0));
		}
		await appendFile(current.rawPath, buf);
	}
	return { parts, missing };
}
