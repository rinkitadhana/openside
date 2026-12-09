import { prisma } from "../db/index.ts";
import type { TrackSource } from "./editor-service.ts";

type ScreenOutputKind = "both" | "screen" | "camera";

interface ScreenOutput {
	key: string;
	durationMs: number;
	width?: number;
	height?: number;
	fps?: number;
	hasAudio?: boolean;
	offsetMs?: number;
}

interface ScreenSource {
	outputs: unknown;
	uploaded: boolean;
	participantRecordings: {
		mergedFileKey: string | null;
		isScreenShare: boolean;
		hasAudio: boolean;
		mimeType: string | null;
		fileSize: bigint | null;
	}[];
}

export const screenEditorOutputId = (
	sessionId: string,
	kind: ScreenOutputKind,
) => `screen_${sessionId}_${kind}`;

export function screenEditorSessionId(outputId: string): string | undefined {
	return /^screen_(.+)_(?:both|screen|camera)$/.exec(outputId)?.[1];
}

export async function loadScreenEditorTracks(
	sessionId: string,
): Promise<TrackSource[]> {
	const session = await prisma.recordingSession.findFirst({
		where: { id: sessionId, source: "SCREEN_RECORDER", status: "READY" },
		select: {
			outputs: true,
			uploaded: true,
			participantRecordings: {
				select: {
					mergedFileKey: true,
					isScreenShare: true,
					hasAudio: true,
					mimeType: true,
					fileSize: true,
				},
			},
		},
	});
	return session ? screenEditorTracks(sessionId, session) : [];
}

export function screenEditorTracks(
	sessionId: string,
	session: ScreenSource,
): TrackSource[] {
	const outputs = session.outputs as Partial<
		Record<ScreenOutputKind, ScreenOutput>
	> | null;
	if (!outputs) return [];
	// Older screen + camera captures only retain the composed master.
	const kinds: ScreenOutputKind[] = outputs.both?.key
		? ["both"]
		: ["screen", "camera"];
	return kinds.flatMap((kind) => {
		const output = outputs[kind];
		if (!output?.key || !(output.durationMs > 0)) return [];
		const recording = session.participantRecordings.find(
			(track) => track.mergedFileKey === output.key,
		);
		const hasAudio =
			output.hasAudio ??
			recording?.hasAudio ??
			session.participantRecordings.some(
				(track) =>
					track.hasAudio &&
					(kind === "camera" ? !track.isScreenShare : track.isScreenShare),
			);
		return [
			{
				id: screenEditorOutputId(sessionId, kind),
				name: session.uploaded
					? "Uploaded video"
					: kind === "both"
						? "Screen + camera"
						: kind === "screen"
							? "Screen"
							: "Camera",
				avatar: null,
				isScreenShare: kind !== "camera",
				hasVideo: true,
				hasAudio,
				width: output.width ?? null,
				height: output.height ?? null,
				fps: output.fps ?? null,
				durationMs: output.durationMs,
				offsetMs: output.offsetMs ?? 0,
				mimeType:
					recording?.mimeType ??
					(output.key.endsWith(".webm") ? "video/webm" : "video/mp4"),
				masterKey: output.key,
				fileSize: recording?.fileSize ?? null,
				audioKey: output.key,
				audioOffsetMs: output.offsetMs ?? 0,
			},
		];
	});
}
