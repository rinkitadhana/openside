export const CAPTURE_WARNING_DELAY_MS = 30_000;

export type CaptureTrackKind = "audio" | "camera" | "screen";

export interface ExpectedCaptureTrack {
	identity: string;
	kind: CaptureTrackKind;
	expectedForMs: number;
}

export interface CaptureUpload {
	identity: string;
	kind: CaptureTrackKind;
	lastChunkAt: Date;
}

export interface CaptureWarning {
	identity: string;
	kind: CaptureTrackKind;
	reason: "no-chunks" | "stalled";
}

export function isExpectedCaptureTrack(
	value: unknown,
): value is ExpectedCaptureTrack {
	if (!value || typeof value !== "object") return false;
	const { identity, kind, expectedForMs } =
		value as Partial<ExpectedCaptureTrack>;
	return (
		typeof identity === "string" &&
		identity.length > 0 &&
		identity.length <= 256 &&
		(kind === "audio" || kind === "camera" || kind === "screen") &&
		typeof expectedForMs === "number" &&
		Number.isSafeInteger(expectedForMs) &&
		expectedForMs >= 0
	);
}

export function assessCaptureUploads(
	expected: readonly ExpectedCaptureTrack[],
	uploads: readonly CaptureUpload[],
	nowMs: number,
): CaptureWarning[] {
	const latestByParticipant = new Map<string, Map<CaptureTrackKind, number>>();
	for (const upload of uploads) {
		const tracks =
			latestByParticipant.get(upload.identity) ??
			new Map<CaptureTrackKind, number>();
		const timestamp = upload.lastChunkAt.getTime();
		if ((tracks.get(upload.kind) ?? Number.NEGATIVE_INFINITY) < timestamp) {
			tracks.set(upload.kind, timestamp);
		}
		latestByParticipant.set(upload.identity, tracks);
	}

	const warnings: CaptureWarning[] = [];
	for (const { identity, kind, expectedForMs } of expected) {
		if (expectedForMs < CAPTURE_WARNING_DELAY_MS) continue;
		const lastChunkAt = latestByParticipant.get(identity)?.get(kind);
		if (lastChunkAt === undefined) {
			warnings.push({ identity, kind, reason: "no-chunks" });
		} else if (nowMs - lastChunkAt >= CAPTURE_WARNING_DELAY_MS) {
			warnings.push({ identity, kind, reason: "stalled" });
		}
	}
	return warnings;
}
