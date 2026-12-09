import assert from "node:assert/strict";
import { test } from "node:test";
import {
	screenEditorSessionId,
	screenEditorTracks,
} from "./editor-screen-source.ts";

test("an uploaded video opens on its finalized media and reports no audio when silent", () => {
	const tracks = screenEditorTracks("upload-session", {
		uploaded: true,
		outputs: {
			screen: { key: "upload.mp4", durationMs: 2000, hasAudio: false },
		},
		participantRecordings: [
			{
				mergedFileKey: "upload.mp4",
				hasAudio: true,
				isScreenShare: true,
				mimeType: "video/mp4",
				fileSize: 1000n,
			},
		],
	});
	assert.equal(tracks.length, 1);
	assert.equal(tracks[0]?.name, "Uploaded video");
	assert.equal(tracks[0]?.masterKey, "upload.mp4");
	assert.equal(tracks[0]?.hasAudio, false);
	assert.equal(tracks[0]?.durationMs, 2000);
	assert.equal(screenEditorSessionId(tracks[0]?.id ?? ""), "upload-session");
});

test("a legacy screen recording uses its composed master when available", () => {
	const tracks = screenEditorTracks("screen-session", {
		uploaded: false,
		outputs: {
			both: { key: "composed.mp4", durationMs: 4000 },
			screen: { key: "screen.mp4", durationMs: 3800 },
		},
		participantRecordings: [
			{
				isScreenShare: true,
				hasAudio: true,
				mergedFileKey: null,
				mimeType: null,
				fileSize: null,
			},
		],
	});
	assert.deepEqual(
		tracks.map(({ name, masterKey, hasAudio }) => ({
			name,
			masterKey,
			hasAudio,
		})),
		[{ name: "Screen + camera", masterKey: "composed.mp4", hasAudio: true }],
	);
});

test("separate screen and camera masters preserve their recorded offsets", () => {
	const tracks = screenEditorTracks("screen-session", {
		uploaded: false,
		outputs: {
			screen: { key: "screen.mp4", durationMs: 3800, offsetMs: 0 },
			camera: { key: "camera.mp4", durationMs: 3000, offsetMs: 800 },
		},
		participantRecordings: [],
	});
	assert.deepEqual(
		tracks.map(({ offsetMs, audioOffsetMs }) => [offsetMs, audioOffsetMs]),
		[
			[0, 0],
			[800, 800],
		],
	);
});
