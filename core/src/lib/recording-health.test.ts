import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CAPTURE_WARNING_DELAY_MS,
	type ExpectedCaptureTrack,
	assessCaptureUploads,
	isExpectedCaptureTrack,
} from "./recording-health.ts";

const now = 100_000;
const audio: ExpectedCaptureTrack = {
	identity: "guest",
	kind: "audio",
	expectedForMs: CAPTURE_WARNING_DELAY_MS,
};
const camera: ExpectedCaptureTrack = { ...audio, kind: "camera" };

test("warns at 30 seconds even if the participant never registered a track", () => {
	assert.deepEqual(
		assessCaptureUploads(
			[{ ...audio, expectedForMs: CAPTURE_WARNING_DELAY_MS - 1 }],
			[],
			now,
		),
		[],
	);
	assert.deepEqual(assessCaptureUploads([audio], [], now), [
		{ identity: "guest", kind: "audio", reason: "no-chunks" },
	]);
});

test("a camera chunk and another participant's audio do not clear missing audio", () => {
	assert.deepEqual(
		assessCaptureUploads(
			[audio, camera],
			[
				{ identity: "guest", kind: "camera", lastChunkAt: new Date(now - 1) },
				{ identity: "host", kind: "audio", lastChunkAt: new Date(now - 1) },
			],
			now,
		),
		[{ identity: "guest", kind: "audio", reason: "no-chunks" }],
	);
});

test("warns after a mid-take upload stall and clears when that track uploads", () => {
	const lastChunk = {
		identity: "guest",
		kind: "audio" as const,
		lastChunkAt: new Date(now - CAPTURE_WARNING_DELAY_MS),
	};
	assert.deepEqual(assessCaptureUploads([audio], [lastChunk], now), [
		{ identity: "guest", kind: "audio", reason: "stalled" },
	]);
	assert.deepEqual(
		assessCaptureUploads(
			[audio],
			[{ ...lastChunk, lastChunkAt: new Date(now) }],
			now,
		),
		[],
	);
});

test("uses the latest chunk across separate screen-share recordings", () => {
	const screen: ExpectedCaptureTrack = { ...audio, kind: "screen" };
	assert.deepEqual(
		assessCaptureUploads(
			[screen],
			[
				{ identity: "guest", kind: "screen", lastChunkAt: new Date(now - 1) },
				{
					identity: "guest",
					kind: "screen",
					lastChunkAt: new Date(now - 60_000),
				},
			],
			now,
		),
		[],
	);
});

test("gives newly enabled tracks the full grace period and ignores unneeded tracks", () => {
	assert.deepEqual(
		assessCaptureUploads(
			[{ ...audio, expectedForMs: 2_000 }],
			[
				{
					identity: "guest",
					kind: "camera",
					lastChunkAt: new Date(now - 60_000),
				},
			],
			now,
		),
		[],
	);
});

test("rejects malformed and impossible expectation payloads", () => {
	for (const invalid of [
		null,
		{},
		{ ...audio, kind: "unknown" },
		{ ...audio, identity: "" },
		{ ...audio, expectedForMs: -1 },
		{ ...audio, expectedForMs: Number.POSITIVE_INFINITY },
		{ ...audio, expectedForMs: 0.5 },
	]) {
		assert.equal(isExpectedCaptureTrack(invalid), false);
	}
	assert.equal(isExpectedCaptureTrack(audio), true);
});
