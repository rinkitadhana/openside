import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	buildCaptionCues,
	placeCaptionWords,
} from "../editor-shared/captions.ts";
import { buildRenderPlan, planTimeMapper } from "../editor-shared/timeline.ts";
import { defaultEditState } from "../editor-shared/types.ts";
import { buildAss } from "../lib/captions-ass.ts";
import { ffmpegPath } from "../lib/ffmpeg-path.ts";
import { runFfmpeg } from "../lib/ffmpeg-run.ts";
import { probeMedia } from "../lib/video-geometry.ts";
import {
	planChunks,
	renderAudio,
	renderChunk,
} from "./editor-export-service.ts";
import type { TrackSource } from "./editor-service.ts";

test("WAV and MP3 render the edited samples as 48 kHz audio-only files", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "openside-audio-export-"));
	try {
		const source = path.join(dir, "source.wav");
		await runFfmpeg([
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"aevalsrc=if(between(t\\,1\\,2)\\,0\\,0.4*sin(2*PI*440*t)):s=48000:d=3",
			"-c:a",
			"pcm_s16le",
			source,
		]);
		const track: TrackSource = {
			id: "host",
			name: "Host",
			avatar: null,
			hasAudio: true,
			hasVideo: false,
			isScreenShare: false,
			offsetMs: 0,
			durationMs: 3000,
			width: null,
			height: null,
			fps: null,
			mimeType: "audio/wav",
			masterKey: source,
			audioKey: source,
			audioOffsetMs: 0,
			fileSize: null,
		};
		const inputs = new Map([
			[track.id, { track, url: source, audioUrl: source, width: 0, height: 0 }],
		]);
		const edit = defaultEditState();
		edit.cuts = [{ id: "remove-silence", startMs: 1000, endMs: 2000 }];
		const plan = buildRenderPlan(edit, [track], 3000, 24, {
			width: 160,
			height: 90,
		});
		const params = {
			dir,
			plan,
			edit,
			inputs,
			layerInputs: new Map(),
			normalize: false,
		};
		for (const format of ["wav", "mp3"] as const) {
			const output = path.join(dir, `export.${format}`);
			await renderAudio({
				...params,
				output,
				format,
				normalize: format === "mp3",
			});
			const header = (await readFile(output)).subarray(0, 4).toString("ascii");
			assert.ok(
				format === "wav" ? header === "RIFF" : header.startsWith("ID3"),
			);
			const probe = await probeMedia(output);
			assert.equal(probe.hasVideo, false);
			assert.equal(probe.hasAudio, true);
			assert.equal(probe.sampleRate, 48000);
			assert.equal(probe.channels, 2);
			const pcm = execFileSync(ffmpegPath, [
				"-v",
				"error",
				"-i",
				output,
				"-f",
				"s16le",
				"pipe:1",
			]);
			assert.equal(pcm.length, 48000 * 2 * 2 * 2);
			for (const from of [48000 / 2, 48000 * 1.5]) {
				const samples = Array.from({ length: 256 }, (_, i) =>
					pcm.readInt16LE((from + i) * 4),
				);
				assert.ok(samples.some((sample) => Math.abs(sample) > 1000));
			}
		}
		edit.tracks.host = { muted: true };
		await assert.rejects(
			renderAudio({
				...params,
				output: path.join(dir, "muted.wav"),
				format: "wav",
			}),
			/no audible audio/,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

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

test("export keeps moved video, audio, and corrected captions together through a linked cut", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "openside-sync-test-"));
	try {
		const source = path.join(dir, "source.mp4");
		await runFfmpeg([
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=red:s=320x180:r=24:d=2",
			"-f",
			"lavfi",
			"-i",
			"color=blue:s=320x180:r=24:d=2",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=220:duration=2",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=660:duration=2",
			"-filter_complex",
			"[0:v][2:a][1:v][3:a]concat=n=2:v=1:a=1[v][a]",
			"-map",
			"[v]",
			"-map",
			"[a]",
			"-c:v",
			"libx264",
			"-c:a",
			"aac",
			source,
		]);
		const track = {
			id: "speaker",
			name: "Speaker",
			avatar: null,
			hasVideo: true,
			hasAudio: true,
			isScreenShare: false,
			width: 320,
			height: 180,
			fps: 24,
			offsetMs: 0,
			audioOffsetMs: 0,
			durationMs: 4000,
			masterKey: "",
			audioKey: "",
			mimeType: "video/mp4",
			fileSize: null,
		};
		const edit = defaultEditState();
		edit.canvas.showNames = false;
		edit.canvas.radius = 0;
		edit.canvas.spacing = 0;
		edit.captions.enabled = true;
		edit.captions.position = "middle";
		edit.denoise = true;
		edit.tracks.speaker = {
			clips: [
				{ sourceMs: 2000, startMs: 0, durationMs: 2000 },
				{ sourceMs: 0, startMs: 2000, durationMs: 2000 },
			],
		};
		edit.cuts = [{ id: "cut", startMs: 500, endMs: 1000 }];
		const plan = buildRenderPlan(edit, [track], 4000, 24, {
			width: 320,
			height: 180,
		});
		assert.equal(plan.totalFrames, 84);
		const [chunk] = planChunks(plan);
		assert.ok(chunk);
		const captionsFile = path.join(dir, "corrected captions.ass");
		const words = placeCaptionWords(
			[
				{
					trackId: track.id,
					startMs: 2150,
					endMs: 2350,
					text: "Corrected",
					filler: false,
				},
			],
			[track],
			edit.tracks,
		);
		const cues = buildCaptionCues(words, planTimeMapper(plan), 42);
		const captions = buildAss({
			cues,
			fromMs: 0,
			toMs: 3500,
			settings: edit.captions,
			width: 320,
			height: 180,
		});
		assert.ok(captions);
		await writeFile(captionsFile, captions);
		const inputs = new Map([
			[
				track.id,
				{ track, url: source, audioUrl: source, width: 320, height: 180 },
			],
		]);
		const layerInputs = new Map();
		const output = path.join(dir, "video.mp4");
		await renderChunk({
			chunk,
			plan,
			edit,
			inputs,
			layerInputs,
			output,
			captionsFile,
			helpers: { masks: new Map(), names: new Map() },
			quality: 720,
			watermark: false,
		});
		const rgb = (time: string, crop: string) =>
			execFileSync(ffmpegPath, [
				"-v",
				"error",
				"-ss",
				time,
				"-i",
				output,
				"-vf",
				`crop=${crop}`,
				"-frames:v",
				"1",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"pipe:1",
			]);
		assert.ok(
			(rgb("0.25", "2:2:20:20")[2] ?? 0) > 220,
			"the later blue clip now plays first",
		);
		assert.ok(
			(rgb("2", "2:2:20:20")[0] ?? 0) > 220,
			"the earlier red clip now plays second",
		);
		const center = rgb("0.25", "100:40:110:70");
		assert.ok(
			center.some(
				(r, i) => i % 3 === 0 && r > 200 && (center[i + 1] ?? 0) > 150,
			),
			"the moved word is highlighted",
		);
		const audio = path.join(dir, "audio.m4a");
		await renderAudio({
			dir,
			plan,
			edit,
			inputs,
			layerInputs,
			normalize: false,
			output: audio,
		});
		const crossings = (time: string) => {
			const pcm = execFileSync(ffmpegPath, [
				"-v",
				"error",
				"-ss",
				time,
				"-i",
				audio,
				"-t",
				"0.2",
				"-f",
				"s16le",
				"-ac",
				"1",
				"pipe:1",
			]);
			let count = 0;
			for (let i = 2; i < pcm.length; i += 2) {
				if (pcm.readInt16LE(i - 2) <= 0 && pcm.readInt16LE(i) > 0) count++;
			}
			return count;
		};
		assert.ok(crossings("0.25") > 100, "the blue clip's audio plays first");
		assert.ok(crossings("2") < 70, "the red clip's audio follows it");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
