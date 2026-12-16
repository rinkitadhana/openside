import { expect, mock, test } from "bun:test";

let mode = "AUDIO_ONLY";
const startEgress = mock(async () => null);
const prisma = {
	space: {
		findUnique: async () => ({
			status: "LIVE",
			selfHosted: false,
			livekitRoomName: "room",
			host: { recordingMode: mode, cloudBackupEnabled: true },
		}),
		updateMany: async () => ({ count: 1 }),
	},
	recordingSession: {
		count: async () => 0,
		create: async ({ data }) => ({ id: "session", ...data }),
		findUnique: async ({ select }) => ({
			status: "ACTIVE",
			spaceId: "space",
			recordingMode: select.recordingMode ? mode : undefined,
		}),
	},
	spaceParticipant: {
		findMany: async () => [{ id: "guest", livekitIdentity: "guest" }],
		findFirst: async () => ({ id: "guest" }),
		update: async () => ({}),
	},
	participantRecording: { create: async ({ data }) => data },
	$transaction: async (op) =>
		typeof op === "function" ? op(prisma) : Promise.all(op),
};

mock.module("../src/db/index.ts", () => ({ prisma }));
mock.module("../src/services/usage-service.ts", () => ({
	meterSessionById: undefined,
	pauseSessionMetering: undefined,
	resumeSessionMetering: undefined,
	assertCanRecord: async () => ({ cloudBackupAllowed: true }),
}));
mock.module("../src/services/egress-service.ts", () => ({
	buildCloudRecordingKey: () => "backup.mp4",
	startParticipantEgress: startEgress,
	buildScreenCloudRecordingKey: undefined,
	stopParticipantEgress: undefined,
}));
mock.module("../src/lib/queue.ts", () => ({ isQueueConfigured: () => false }));
mock.module("../src/services/chunk-cleanup-service.ts", () => ({
	deleteTrackChunks: undefined,
}));
mock.module("../src/services/finalization-service.ts", () => ({
	generateEarlyThumbnailFromChunk: undefined,
	maybeFinalizeSession: undefined,
	requestTrackFinalize: undefined,
}));
mock.module("../src/services/infra-service.ts", () => ({
	invalidateSpaceInfraCache: undefined,
	isSelfHostActive: undefined,
}));
mock.module("../src/services/recording-cleanup-service.ts", () => ({
	planRecordingCleanup: undefined,
}));
mock.module("../src/services/screen-finalization-service.ts", () => ({
	maybeFinalizeScreenSession: undefined,
	recoverScreenFinalize: undefined,
	reopenScreenSession: undefined,
}));
mock.module("../src/services/storage-service.ts", () => ({
	addStoredKey: undefined,
	sessionStoragePrefix: undefined,
}));
mock.module("../src/services/studio-preview-service.ts", () => ({
	requestStudioPreviews: undefined,
}));
mock.module("../src/services/studio-transcription-service.ts", () => ({
	requestStudioTranscript: undefined,
}));
const { startRecordingSession, createParticipantRecording } = await import(
	"../src/services/recording-service.ts"
);
const room = { spaceId: "space", spaceRecordingSessionId: "take" };
const mic = {
	recordingSessionId: "session",
	participantId: "guest",
	type: "AUDIO" as const,
	container: "pcm",
	hasVideo: false,
};

test("audio-only skips camera backup even with saved or explicit opt-in", async () => {
	mode = "AUDIO_ONLY";
	startEgress.mockClear();
	for (const cloudBackup of [undefined, true]) {
		const session = await startRecordingSession({ ...room, cloudBackup });
		expect(session.cloudBackup).toBe(false);
	}
	expect(startEgress).not.toHaveBeenCalled();
});

test("audio-only accepts the mic and rejects camera and screen tracks", async () => {
	mode = "AUDIO_ONLY";
	expect(await createParticipantRecording(mic)).toMatchObject(mic);
	for (const track of [
		{ ...mic, type: "VIDEO" as const },
		{ ...mic, hasVideo: true },
		{ ...mic, isScreenShare: true },
		{ ...mic, container: "webm" },
	]) {
		await expect(createParticipantRecording(track)).rejects.toThrow(
			"AUDIO_ONLY_SESSION",
		);
	}
});

test("video sessions still accept cameras and start cloud backup", async () => {
	mode = "VIDEO_AND_AUDIO";
	startEgress.mockClear();
	const session = await startRecordingSession(room);
	expect(session.cloudBackup).toBe(true);
	expect(startEgress).toHaveBeenCalledTimes(1);
	const camera = {
		...mic,
		type: "VIDEO" as const,
		container: "webm",
		hasVideo: true,
	};
	expect(await createParticipantRecording(camera)).toMatchObject(camera);
});
