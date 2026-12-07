import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildRenderPlan } from "../editor-shared/timeline.ts";
import { defaultEditState } from "../editor-shared/types.ts";
import { ffmpegPath } from "../lib/ffmpeg-path.ts";
import { runFfmpeg } from "../lib/ffmpeg-run.ts";
import {
	planChunks,
	renderAudio,
	renderChunk,
} from "./editor-export-service.ts";

test("media export renders its timed text, image, video, and music layers", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "openside-export-test-"));
	try {
		const image = path.join(dir, "red.png");
		const video = path.join(dir, "blue.mp4");
		const music = path.join(dir, "tone.wav");
		const text = path.join(dir, "title.txt");
		await Promise.all([
			runFfmpeg([
				"-y",
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=red:s=36x36",
				"-frames:v",
				"1",
				image,
			]),
			runFfmpeg([
				"-y",
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=blue:s=36x36:r=24:d=0.5",
				"-c:v",
				"libx264",
				video,
			]),
			runFfmpeg([
				"-y",
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:duration=1",
				music,
			]),
			writeFile(text, "OpenSide"),
		]);
		const edit = defaultEditState();
		edit.layers = [
			{
				id: "red",
				kind: "image",
				startMs: 250,
				endMs: 1250,
				assetId: "red",
				name: "Image",
				position: "top-left",
				size: 0.25,
			},
			{
				id: "blue",
				kind: "video",
				startMs: 750,
				endMs: 1750,
				assetId: "blue",
				name: "Video",
				position: "top-right",
				size: 0.25,
			},
			{
				id: "title",
				kind: "text",
				startMs: 250,
				endMs: 1750,
				text: "OpenSide",
				position: "center",
				size: 0.75,
			},
			{
				id: "tone",
				kind: "music",
				startMs: 750,
				endMs: 1750,
				assetId: "tone",
				name: "Music",
				volume: 0.8,
			},
		];
		const plan = buildRenderPlan(edit, [], 2000, 24, {
			width: 320,
			height: 180,
		});
		const [chunk] = planChunks(plan);
		assert.ok(chunk);
		const layerInputs = new Map([
			["red", { file: image, width: 36, height: 36, durationMs: 0 }],
			["blue", { file: video, width: 36, height: 36, durationMs: 500 }],
			["title", { file: text, width: 0, height: 0, durationMs: 0 }],
			["tone", { file: music, width: 0, height: 0, durationMs: 1000 }],
		]);
		const output = path.join(dir, "rendered.mp4");
		await renderChunk({
			chunk,
			plan,
			edit,
			layerInputs,
			output,
			inputs: new Map(),
			helpers: { masks: new Map(), names: new Map() },
			quality: 720,
			watermark: false,
		});
		const bytes = (time: string, x: number, y: number, size = 2) =>
			execFileSync(ffmpegPath, [
				"-v",
				"error",
				"-ss",
				time,
				"-i",
				output,
				"-vf",
				`crop=${size}:${size}:${x}:${y}`,
				"-frames:v",
				"1",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"pipe:1",
			]);
		assert.ok(
			(bytes("0.1", 30, 30)[0] ?? 255) < 30,
			"image starts at its configured time",
		);
		assert.ok((bytes("0.5", 30, 30)[0] ?? 0) > 200, "image is rendered");
		assert.ok(
			(bytes("1.5", 270, 30)[2] ?? 0) > 200,
			"video retains its final frame within its layer",
		);
		assert.ok(
			bytes("1", 140, 80, 40).some((value) => value > 220),
			"overlay title is visible",
		);
		const audio = path.join(dir, "rendered.m4a");
		await renderAudio({
			dir,
			plan,
			edit,
			layerInputs,
			inputs: new Map(),
			normalize: false,
			output: audio,
		});
		const sample = (from: string) =>
			execFileSync(ffmpegPath, [
				"-v",
				"error",
				"-ss",
				from,
				"-i",
				audio,
				"-t",
				"0.1",
				"-f",
				"s16le",
				"-ac",
				"1",
				"pipe:1",
			]);
		assert.ok(
			sample("0.25").every((value) => value === 0),
			"music is silent before the layer",
		);
		assert.ok(
			sample("1").some((value) => value !== 0),
			"music is audible inside the layer",
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
