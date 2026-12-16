import assert from "node:assert/strict";
import test from "node:test";
import {
  callAudioProcessing,
  matchesAudioProcessing,
} from "../src/lib/callAudioProcessing.ts";

test("headphones keep speech unprocessed unless the host opts in", () => {
  for (const noiseSuppression of [false, true]) {
    for (const autoGainControl of [false, true]) {
      const preferences = { noiseSuppression, autoGainControl };
      assert.deepEqual(callAudioProcessing(true, preferences), {
        echoCancellation: false,
        ...preferences,
      });
    }
  }
  assert.deepEqual(callAudioProcessing(true), {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
});

test("speakers retain live echo protection regardless of recording preferences", () => {
  assert.deepEqual(
    callAudioProcessing(false, {
      noiseSuppression: false,
      autoGainControl: false,
    }),
    {
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
    },
  );
  assert.deepEqual(callAudioProcessing(false, { autoGainControl: true }), {
    echoCancellation: true,
    noiseSuppression: false,
    autoGainControl: true,
  });
});

test("preview reuse requires all three processing settings to match", () => {
  const raw = callAudioProcessing(true);
  assert(matchesAudioProcessing(raw, raw));
  for (const key of Object.keys(raw)) {
    assert(!matchesAudioProcessing({ ...raw, [key]: true }, raw));
    assert(!matchesAudioProcessing({ ...raw, [key]: undefined }, raw));
  }
});
