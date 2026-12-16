import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { compare } from "./audio-comparison.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = fileURLToPath(new URL("../", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "openside-audio-"));
const file = (name) => join(out, name);
const ff = (...args) =>
  execFileSync("ffmpeg", ["-v", "error", ...args], { maxBuffer: 32e6 });
const decode = (path) =>
  ff("-i", path, "-ac", "1", "-ar", "48000", "-f", "s24le", "-");
assert(process.argv[2], "Usage: node web/scripts/audio-probe.mjs speech.wav");
const sample = resolve(process.argv[2]);
console.log(out);
ff(
  "-i",
  sample,
  "-af",
  "adelay=1200:all=1,apad=pad_dur=0.5",
  "-ar",
  "48000",
  "-ac",
  "1",
  "-c:a",
  "pcm_s16le",
  file("input.wav"),
);
const source = decode(file("input.wav"));
const duration = source.length / 144;
assert(duration >= 6000 && duration <= 30000, "Use 5 to 28 seconds of speech");
const bundle = await build({
  root: web,
  configFile: false,
  publicDir: false,
  logLevel: "error",
  resolve: { alias: { "@": join(web, "src") } },
  build: {
    write: false,
    lib: {
      entry: join(web, "scripts/audio-probe-client.js"),
      name: "Probe",
      formats: ["iife"],
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const code = (Array.isArray(bundle) ? bundle[0] : bundle).output[0].code;
const server = createServer((req, res) => {
  if (req.url === "/pcm-worklet.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.end(readFileSync(join(web, "public/pcm-worklet.js")));
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end("<body></body>");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
server.unref();
for (const mode of ["legacy", "headphones", "speakers", "clone"]) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--use-file-for-fake-audio-capture=" + file("input.wav") + "%noloop",
    ],
  });
  try {
    const page = await browser.newPage(
      mode === "clone" ? { userAgent: "iPhone" } : {},
    );
    page.on("pageerror", console.error);
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.addScriptTag({ content: code });
    const { settings, chunks, mime, pcm, video, call } = await page.evaluate(
      (options) => window.capture(options),
      { duration, mode },
    );
    assert.equal(settings.length, mode === "clone" ? 1 : 2);
    if (mode !== "legacy") {
      for (const { actual } of settings) {
        assert.equal(actual.echoCancellation, mode === "speakers");
        assert.equal(actual.noiseSuppression, false);
        assert.equal(actual.autoGainControl, false);
      }
    }
    const path = (name) => file(mode + "-" + name);
    writeFileSync(
      path("capture.json"),
      JSON.stringify({ settings, chunks, mime }, null, 2),
    );
    const raw = Buffer.from(pcm, "base64");
    writeFileSync(path("mic.pcm"), raw);
    writeFileSync(path("call.f32"), Buffer.from(call, "base64"));
    writeFileSync(path("video.bin"), Buffer.from(video, "base64"));
    ff(
      "-f",
      "s24le",
      "-ar",
      String(chunks[0].sampleRate),
      "-ac",
      "1",
      "-i",
      path("mic.pcm"),
      "-c:a",
      "copy",
      path("master.wav"),
    );
    assert(decode(path("master.wav")).equals(raw), "WAV changed PCM samples");
    ff(
      "-f",
      "f32le",
      "-ar",
      "48000",
      "-ac",
      "1",
      "-i",
      path("call.f32"),
      "-c:a",
      "pcm_s24le",
      path("call.wav"),
    );
    ff("-i", path("video.bin"), "-vn", "-c:a", "pcm_s24le", path("video.wav"));
    ff(
      "-i",
      path("master.wav"),
      "-c:a",
      "libmp3lame",
      "-q:a",
      "2",
      path("download.mp3"),
    );
    const results = {};
    for (const name of [
      "call.wav",
      "master.wav",
      "video.wav",
      "download.mp3",
    ]) {
      const result = compare(source, decode(path(name)));
      results[name] = result;
      const align =
        result.offsetMs < 0
          ? "adelay=" + -result.offsetMs + ":all=1"
          : "atrim=start=" + result.offsetMs / 1000;
      ff(
        "-i",
        path(name),
        "-af",
        align + ",volume=" + -result.gainDb + "dB",
        "-c:a",
        "pcm_f32le",
        path(name + "-matched.wav"),
      );
    }
    writeFileSync(path("results.json"), JSON.stringify(results, null, 2));
    console.log(mode, JSON.stringify(settings), mime, chunks.length);
    console.table(results);
  } finally {
    await browser.close();
  }
}
