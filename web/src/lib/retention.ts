import type { FinalOutput } from "@/types/outputTypes";

// Only an explicit null means unlimited. Older responses may omit the deadline.
export function retentionExpiryMs(
  expiresAt: string | null | undefined,
): number | null | undefined {
  if (expiresAt == null) return expiresAt;
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(expiry) ? expiry : undefined;
}

export function projectRetentionExpiryMs(
  outputs: readonly FinalOutput[],
): number | null | undefined {
  let soonest: number | null | undefined = null;
  for (const output of outputs) {
    if (output.status !== "READY") continue;
    const expiry = retentionExpiryMs(output.recordingSession?.retentionExpiresAt);
    if (expiry === null) continue;
    if (soonest == null || (expiry !== undefined && expiry < soonest)) {
      soonest = expiry;
    }
  }
  return soonest;
}

export function retentionLabel(
  expiresAtMs: number | null | undefined,
  scope: "recording" | "project",
  now = Date.now(),
): string | null {
  if (expiresAtMs === null) return null;
  if (expiresAtMs === undefined) return "Expiry unknown";
  const label = scope === "project" ? "Next deletion" : "Deletes";
  const ms = expiresAtMs - now;
  return ms <= 0 ? `${label} soon` : `${label} in ${formatRemaining(ms)}`;
}

function formatRemaining(ms: number): string {
  const hours = ms / (60 * 60 * 1000);
  if (hours < 1) return "<1h";
  if (hours < 24) return `${Math.floor(hours)}h`;
  const days = Math.floor(hours / 24);
  const remHours = Math.floor(hours % 24);
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
