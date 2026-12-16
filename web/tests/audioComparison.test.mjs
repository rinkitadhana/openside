import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../scripts/audio-comparison.mjs";

test("distinguishes gain and start delay from lost speech", () => {
  const frameBytes = 480 * 3;
  const source = Buffer.alloc(400 * frameBytes);
  const recorded = Buffer.alloc(410 * frameBytes);
  for (let i = 0; i < source.length; i += 3) {
    const sample = 100000 + Math.floor(i / frameBytes) ** 2 * 10;
    source.writeIntLE(sample, i, 3);
    recorded.writeIntLE(sample * 2, i + 10 * frameBytes, 3);
  }
  const result = compare(source, recorded);
  assert.equal(result.gainDb, 6.02);
  assert.equal(result.offsetMs, 100);
  assert.equal(result.silentSpeechMs, 0);
  recorded.fill(0, 180 * frameBytes, 190 * frameBytes);
  assert.equal(compare(source, recorded).silentSpeechMs, 100);
});
