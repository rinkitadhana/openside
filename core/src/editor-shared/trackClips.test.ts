import assert from "node:assert/strict";
import { test } from "node:test";
import { captionWordKey, placeCaptionWords } from "./captions";
import { buildRenderPlan } from "./timeline";
import {
	cutTrackRange,
	splitTrackClip,
	swapTrackClips,
	trackClips,
	trackSourceMs,
} from "./trackClips";
import { type LayoutTrack, defaultEditState } from "./types";

const track: LayoutTrack = {
	id: "speaker-a",
	offsetMs: 0,
	durationMs: 4000,
	hasVideo: true,
	hasAudio: true,
	isScreenShare: false,
};

test("moving a split clip changes only the selected speaker in the render plan", () => {
	const clips = swapTrackClips(
		splitTrackClip(trackClips(track), 2000),
		2000,
		-1,
	);
	const edit = defaultEditState();
	edit.tracks[track.id] = { clips };
	const plan = buildRenderPlan(
		edit,
		[track, { ...track, id: "speaker-b" }],
		4000,
		30,
		{ width: 1280, height: 720 },
	);
	assert.equal(trackSourceMs(track, clips, 500), 2500);
	assert.equal(plan.totalFrames, 120);
	assert.deepEqual(
		plan.pieces.map((piece) => piece.trackShifts),
		[{ "speaker-a": 2000 }, { "speaker-a": -2000 }],
	);
	assert.ok(
		plan.pieces.every((piece) =>
			piece.tiles.some((tile) => tile.trackId === "speaker-b"),
		),
	);
});

test("a track trim leaves a gap and moved captions retain their original correction key", () => {
	const clips = cutTrackRange(trackClips(track), 1000, 2000);
	assert.equal(trackSourceMs(track, clips, 1500), null);
	assert.equal(trackSourceMs(track, clips, 2500), 2500);
	const moved = swapTrackClips(clips, 2000, -1);
	const word = {
		trackId: track.id,
		startMs: 2250,
		endMs: 2450,
		text: "Hello",
		filler: false,
	};
	const [placed] = placeCaptionWords([word], [track], {
		[track.id]: { clips: moved },
	});
	assert.equal(placed?.startMs, 250);
	assert.equal(placed && captionWordKey(placed), captionWordKey(word));
});
