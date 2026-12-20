import assert from "node:assert/strict";
import test from "node:test";
import {
  projectRetentionExpiryMs,
  retentionExpiryMs,
  retentionLabel,
} from "../src/lib/retention.ts";

const now = Date.parse("2026-01-02T00:00:00.000Z");
const ready = (retentionExpiresAt) => ({
  status: "READY",
  recordingSession: { retentionExpiresAt },
});

test("a managed deadline survives a switch to Self-host", () => {
  const deadline = "2026-01-31T00:00:00.000Z";
  assert.equal(retentionExpiryMs(deadline), Date.parse(deadline));
});

test("only an explicit null means unlimited retention", () => {
  assert.equal(retentionExpiryMs(null), null);
  assert.equal(retentionExpiryMs(undefined), undefined);
  assert.equal(retentionExpiryMs("bad date"), undefined);
  assert.equal(retentionLabel(null, "recording", now), null);
  assert.equal(retentionLabel(undefined, "recording", now), "Expiry unknown");
});

test("the project shows the earliest known deadline among ready outputs", () => {
  const outputs = [
    ready(null),
    ready("2026-01-31T00:00:00.000Z"),
    { ...ready("2026-01-02T00:10:00.000Z"), status: "PROCESSING" },
    ready("2026-01-03T02:00:00.000Z"),
    ready("bad date"),
    { status: "READY" },
  ];
  for (const order of [outputs, outputs.toReversed()]) {
    const expiry = projectRetentionExpiryMs(order);
    assert.equal(retentionLabel(expiry, "project", now), "Next deletion in 1d 2h");
  }
});

test("a project with missing deadlines differs from an unlimited project", () => {
  assert.equal(projectRetentionExpiryMs([]), null);
  assert.equal(projectRetentionExpiryMs([ready(null)]), null);
  const unknown = projectRetentionExpiryMs([{ status: "READY" }, ready(null)]);
  assert.equal(retentionLabel(unknown, "project", now), "Expiry unknown");
});

test("a shorter deadline after Pro ends can already be due", () => {
  const pro = retentionExpiryMs("2026-01-30T00:00:00.000Z");
  const demo = retentionExpiryMs("2026-01-02T00:00:00.000Z");
  assert.equal(retentionLabel(pro, "recording", now), "Deletes in 28d");
  assert.equal(retentionLabel(demo, "recording", now), "Deletes soon");
  assert.equal(retentionLabel(demo, "recording", now + 1), "Deletes soon");
});
