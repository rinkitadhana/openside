import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const managerUrl = new URL(
  "../src/hooks/useRecordingManager.ts",
  import.meta.url,
);
const noop = () => {};
const now = Date.UTC(2026, 0, 1);
let fixture;

const recordingDependencies = {
  "@/context/socket": { useSocket: () => fixture.socket },
  "@/context/clockSync": {
    useClockSync: () => ({
      getServerTime: Date.now,
      waitUntilSynced: async () => {},
    }),
  },
  "@/lib/axiosInstance": {
    default: { post: (...args) => fixture.post(...args) },
  },
  "@/lib/toast": { toast: { error: noop } },
  "@/lib/callSounds": { callSoundLengthMs: () => 0, playCallSound: noop },
  "@/lib/recordingDb": { getMaxBufferedSequence: async () => -1 },
  "@/lib/blackVideoTrack": {
    createBlackVideoTrack: () => ({
      track: mediaTrack("video", "black"),
      stop: noop,
    }),
  },
  "./useUsage": { sendUsageHeartbeat: async () => null },
  "./useRecording": {
    useStartRecordingSession: () => ({}),
    useStopRecordingSession: () => ({}),
    useGetActiveRecordingSession: () => ({ data: fixture.activeSession }),
  },
  "./usePcmCapture": { default: (callbacks) => fixture.pcmCapture(callbacks) },
  "./useLocalRecording": {
    default: (callbacks) => fixture.localRecording(callbacks),
  },
  "./useChunkUploader": {
    default: () => ({
      enqueue: (chunk) => fixture.uploads.push(chunk),
      resumeOrphans: async () => {},
      setConcurrency: noop,
      waitUntilDrained: async () => {},
    }),
  },
};

const dependencyUrls = new Map(
  Object.keys(recordingDependencies).map((name) => [
    name,
    `recording-test:${name}`,
  ]),
);
const dependencyKey = Symbol.for("openside.recording-test.dependencies");
globalThis[dependencyKey] = recordingDependencies;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const url =
      context.parentURL === managerUrl.href && dependencyUrls.get(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith("recording-test:")) return nextLoad(url, context);
    const name = url.slice("recording-test:".length);
    const exports = Object.keys(recordingDependencies[name]);
    return {
      format: "module",
      shortCircuit: true,
      source: [
        `const dependency = globalThis[Symbol.for("openside.recording-test.dependencies")][${JSON.stringify(name)}];`,
        ...exports.map((key) =>
          key === "default"
            ? "export default dependency.default;"
            : `export const ${key} = dependency.${key};`,
        ),
      ].join("\n"),
    };
  },
});

const { default: useRecordingManager } = await import(managerUrl.href).finally(
  () => {
    hooks.deregister();
    delete globalThis[dependencyKey];
  },
);

class TestMediaStream {
  constructor(tracks) {
    this.tracks = tracks;
  }

  getTracks() {
    return this.tracks;
  }
}

function mediaTrack(kind, id) {
  return {
    kind,
    id,
    readyState: "live",
    getSettings: () => ({ deviceId: id }),
  };
}

function installGlobals(t) {
  const window = { HTMLIFrameElement: class {} };
  const document = Object.assign(new EventTarget(), { defaultView: window });
  const globals = {
    window,
    document,
    MediaStream: TestMediaStream,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return Object.assign(new EventTarget(), {
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document,
  });
}

function recordingFixture({ recordingMode, joinsLate }) {
  const socket = new EventEmitter();
  const uploads = [];
  const registrations = [];
  const completions = [];
  const videoStreams = [];
  const micSources = [];
  let emitPcm;
  let combinedStarted = false;
  const take = {
    sessionId: "take",
    spaceRecordingSessionId: "space-take",
    startedAt: now - 4000,
    videoResolution: 1080,
    audioSampleRate: 48000,
    noiseSuppression: false,
    autoGainControl: false,
    echoCancellation: false,
    recordingMode,
  };

  return {
    socket,
    uploads,
    registrations,
    completions,
    videoStreams,
    micSources,
    take,
    activeSession: joinsLate
      ? {
          ...take,
          id: take.sessionId,
          startedAt: new Date(take.startedAt - 3000).toISOString(),
        }
      : undefined,
    async post(url, payload) {
      if (url === "/recording/participant") {
        registrations.push(payload);
        return { data: { data: { id: payload.type } } };
      }
      completions.push({ url, expectedSegments: payload.expectedSegments });
    },
    pcmCapture({ onPcmChunk }) {
      return {
        async start({ callTrack }) {
          micSources.push(callTrack.id);
          emitPcm = onPcmChunk;
        },
        isRunning: () => !!emitPcm,
        setPaused: noop,
        setMuted: noop,
        stop: async () => {},
        getChunkCount: () => 3,
      };
    },
    emitPcm(sequenceNumber) {
      const bytes = new Uint8Array([sequenceNumber, 2, 3]);
      emitPcm(new Blob([bytes]), {
        sequenceNumber,
        startMs: sequenceNumber * 500,
        durationMs: 500,
        sampleRate: 48000,
        bitDepth: 24,
        channelCount: 1,
      });
    },
    localRecording({ onCombinedPartStart, onCombinedChunkReady }) {
      return {
        startRecording() {
          combinedStarted = true;
        },
        async setCombinedStream(stream) {
          const tracks = stream.getTracks().map((track) => track.id);
          videoStreams.push(tracks);
          if (!combinedStarted) return;
          onCombinedPartStart({ container: "webm", codec: "vp8" });
          onCombinedChunkReady({
            blob: new Blob([tracks.join(",")]),
            sequenceNumber: videoStreams.length - 1,
            mimeType: "video/webm",
            startMs: (videoStreams.length - 1) * 500,
            durationMs: 500,
          });
        },
        getCombinedTrackIds: () => videoStreams.at(-1) ?? [],
        stopRecording: async () => ({ combinedChunks: videoStreams.length }),
      };
    },
  };
}

async function recordTake(t, { recordingMode, withCamera, joinsLate = false }) {
  const container = installGlobals(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now });
  fixture = recordingFixture({ recordingMode, joinsLate });
  const mic = mediaTrack("audio", "mic");
  let stream = new MediaStream(
    withCamera ? [mic, mediaTrack("video", "camera")] : [mic],
  );
  let cameraEnabled = withCamera;
  let manager;
  function RecordingParticipant() {
    manager = useRecordingManager({
      spaceId: "space",
      participantSessionId: "participant",
      isHost: false,
      cameraEnabled,
      getLiveStream: () => stream,
    });
    return null;
  }

  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(RecordingParticipant)));
    assert.equal(manager.activeRecordingMode, joinsLate ? recordingMode : null);
    if (joinsLate)
      assert.equal(manager.recordingState, "recording", manager.error);
    await act(async () =>
      fixture.socket.emit("recording-started", fixture.take),
    );
    assert.equal(manager.recordingState, "recording", manager.error);
    assert.equal(manager.activeRecordingMode, recordingMode);
    await act(async () => fixture.emitPcm(0));

    for (const [sequenceNumber, tracks] of [
      [1, [mic]],
      [2, withCamera ? [mic, mediaTrack("video", "camera-restarted")] : [mic]],
    ]) {
      await act(async () => {
        cameraEnabled = tracks.some((track) => track.kind === "video");
        stream = new MediaStream(tracks);
        root.render(createElement(RecordingParticipant));
        manager.setStream(stream);
        t.mock.timers.tick(500);
        fixture.emitPcm(sequenceNumber);
      });
    }

    await act(async () =>
      fixture.socket.emit("recording-stopped", fixture.take.sessionId),
    );
    assert.equal(manager.recordingState, "complete", manager.error);
    assert.equal(manager.activeRecordingMode, null);
    return fixture;
  } finally {
    await act(async () => root.unmount());
  }
}

async function pcmPayload(uploads) {
  return Promise.all(
    uploads
      .filter((chunk) => chunk.trackType === "pcm")
      .map(async (chunk) => ({
        sequenceNumber: chunk.sequenceNumber,
        startMs: chunk.startMs,
        durationMs: chunk.durationMs,
        mimeType: chunk.mimeType,
        bytes: Array.from(new Uint8Array(await chunk.blob.arrayBuffer())),
      })),
  );
}

test("keeps live and toggled camera tracks out of an audio-only recording", async (t) => {
  let baseline;
  await t.test("with the camera off", async (t) => {
    const result = await recordTake(t, {
      recordingMode: "AUDIO_ONLY",
      withCamera: false,
    });
    baseline = await pcmPayload(result.uploads);
    assert.deepEqual(
      baseline.map((chunk) => chunk.bytes),
      [
        [0, 2, 3],
        [1, 2, 3],
        [2, 2, 3],
      ],
    );
  });

  for (const joinsLate of [false, true]) {
    await t.test(
      joinsLate ? "after joining an active take" : "after the socket start",
      async (t) => {
        const result = await recordTake(t, {
          recordingMode: "AUDIO_ONLY",
          withCamera: true,
          joinsLate,
        });
        assert.deepEqual(result.micSources, ["mic"]);
        assert.deepEqual(result.videoStreams, []);
        assert.deepEqual(
          result.registrations.map(({ type, container, hasVideo }) => ({
            type,
            container,
            hasVideo,
          })),
          [{ type: "AUDIO", container: "pcm", hasVideo: false }],
        );
        assert.deepEqual(
          result.uploads.map((chunk) => chunk.trackType),
          ["pcm", "pcm", "pcm"],
        );
        assert.deepEqual(await pcmPayload(result.uploads), baseline);
        assert.deepEqual(result.completions, [
          { url: "/recording/participant/AUDIO/complete", expectedSegments: 3 },
        ]);
      },
    );
  }
});

test("routes camera video as well as PCM in a video recording", async (t) => {
  const result = await recordTake(t, {
    recordingMode: "VIDEO_AND_AUDIO",
    withCamera: true,
  });
  assert.deepEqual(result.videoStreams, [
    ["mic", "camera"],
    ["black", "mic"],
    ["mic", "camera-restarted"],
  ]);
  assert.deepEqual(
    result.registrations.map(({ type }) => type),
    ["VIDEO", "AUDIO"],
  );
  assert.deepEqual(
    result.uploads.map((chunk) => chunk.trackType),
    ["combined", "pcm", "combined", "pcm", "combined", "pcm"],
  );
});
