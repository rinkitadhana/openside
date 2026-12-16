import assert from "node:assert/strict";

const samplesPerFrame = 480;
const frameBytes = samplesPerFrame * 3;

function envelope(bytes) {
  const levels = [];
  let clipped = 0;
  for (let start = 0; start + frameBytes <= bytes.length; start += frameBytes) {
    let power = 0;
    for (let i = start; i < start + frameBytes; i += 3) {
      const sample = bytes.readIntLE(i, 3);
      if (Math.abs(sample) >= 8388607) clipped++;
      power += (sample / 8388608) ** 2;
    }
    levels.push(Math.sqrt(power / samplesPerFrame));
  }
  return { levels, clipped };
}

export function compare(reference, captured) {
  const { levels: a } = envelope(reference);
  const { levels: b, clipped } = envelope(captured);
  const power = a.reduce((sum, x) => sum + x * x, 0);
  assert(power > 0 && b.some((x) => x > 0), "Silent audio");
  let best = -1,
    shift = 0;
  for (let offset = -100; offset <= 100; offset++) {
    let dot = 0,
      energy = 0;
    for (let i = 0; i < a.length; i++) {
      const y = b[i + offset] ?? 0;
      dot += a[i] * y;
      energy += y * y;
    }
    const score = dot / Math.sqrt(power * energy);
    if (score > best) {
      best = score;
      shift = offset;
    }
  }
  const active = a
    .map((x, i) => ({ x, y: b[i + shift] ?? 0 }))
    .filter(({ x }) => x > 0.01);
  assert(active.length, "No speech above -40 dBFS");
  const gain = Math.sqrt(
    active.reduce((s, f) => s + f.y ** 2, 0) /
      active.reduce((s, f) => s + f.x ** 2, 0),
  );
  assert(gain > 0);
  const errors = active
    .map(({ x, y }) =>
      Math.abs(20 * Math.log10(Math.max(1e-8, y) / (x * gain))),
    )
    .sort((x, y) => x - y);
  return {
    durationMs: Math.round(captured.length / 144),
    offsetMs: shift * 10,
    clipped,
    silentSpeechMs: active.filter(({ y }) => y / gain < 0.0001).length * 10,
    gainDb: Number((20 * Math.log10(gain)).toFixed(2)),
    medianLevelErrorDb: Number(
      errors[Math.floor(errors.length / 2)].toFixed(2),
    ),
  };
}
