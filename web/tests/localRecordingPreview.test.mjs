import assert from "node:assert/strict";
import test from "node:test";
import { createLocalRecordingPreview } from "../src/lib/localRecordingPreview.ts";

test("assembles chunks in capture order without joining different recorder containers", async () => {
  const preview = createLocalRecordingPreview();
  preview.append(0, new Blob(["header"], { type: "video/mp4;codecs=avc1.640033" }), "");
  preview.append(0, new Blob(["tail"]), "video/mp4");
  preview.append(1, new Blob(["restart"]), "video/webm");

  const parts = preview.finish();
  assert.deepEqual(
    parts.map((part) => part.type),
    ["video/mp4", "video/webm"],
  );
  assert.deepEqual(await Promise.all(parts.map((part) => part.text())), [
    "headertail",
    "restart",
  ]);
});

test("releases all local preview parts after reaching the byte limit", () => {
  const preview = createLocalRecordingPreview(5);
  preview.append(0, new Blob(["abc"]), "video/mp4");
  preview.append(1, new Blob(["de"]), "video/mp4");
  preview.append(1, new Blob(["f"]), "video/mp4");
  preview.append(2, new Blob(["g"]), "video/mp4");

  assert.deepEqual(preview.finish(), []);
});
