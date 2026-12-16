/**
 * RecordingProvider
 *
 * Runs the per-participant recording orchestration (useRecordingManager) inside
 * the LiveKit room so it can read the local camera/mic tracks, and exposes a
 * tiny context that the controls + indicator consume.
 *
 * The recording captures the local participant's live camera + mic
 * MediaStreamTracks (the full-quality source tracks LiveKit holds), assembled
 * into a single MediaStream that the MediaRecorders consume.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { useLocalParticipant } from "@livekit/components-react";
import { Track } from "livekit-client";
import { getOrCreateSessionId } from "@/utils/ParticipantSessionId";
import { useSocket, type UploadProgressData } from "@/context/socket";
import useUnloadWarning from "@/hooks/useUnloadWarning";
import useRecordingManager, {
  type RecordingState,
} from "@/hooks/useRecordingManager";
import { useGetRecordingSession } from "@/hooks/useRecording";
import { useEntitlements } from "@/hooks/useUsage";
import { useGetMe } from "@/hooks/useUserQuery";
import type { RecordingSessionStatus } from "@/types/recordingTypes";
import CountdownOverlay from "./CountdownOverlay";
import PcmRecoveryPrompt from "./PcmRecoveryPrompt";
import { HostRecordingWarnings, useReportAudioRecovery } from "./RecordingHealthAlerts";

/** Another participant's post-stop upload, as last reported over the socket. */
export interface ParticipantUpload {
  progress: number;
  done: boolean;
  /** Chunks of the take uploaded / recorded, when the client reports them. */
  uploaded?: number;
  total?: number;
}

interface RecordingContextValue {
  activeRecordingMode: ReturnType<
    typeof useRecordingManager
  >["activeRecordingMode"];
  isAudioStarting: boolean;
  recordingState: RecordingState;
  /** True while a recording is active anywhere in its lifecycle. */
  isActive: boolean;
  /** The take is paused for everyone (recordingState stays "recording"). */
  isPaused: boolean;
  /** A pause/resume request is on its way. */
  isPauseRequestPending: boolean;
  recordingDurationMs: number;
  pendingUploads: number;
  /** Chunk upload progress, 0–100. */
  uploadProgress: number;
  /** This participant's chunks in the current take: recorded vs uploaded. */
  takeChunks: { total: number; uploaded: number };
  /** Hosts only: everyone else's upload for this session, keyed by LiveKit identity. */
  participantUploads: Record<string, ParticipantUpload>;
  /** Seconds left in the synced 3-2-1 lead-in, or null when not counting down. */
  countdownValue: number | null;
  canControl: boolean;
  error: string | null;
  /** The previous recording needs its server-side stop retried before starting another. */
  stopRequestFailed: boolean;
  backendStatus: RecordingSessionStatus | null;
  /** The space this recording belongs to (for looking up per-track thumbnails). */
  spaceId: string | undefined;
  /** The current recording session id (used to remember dismissed UI per run). */
  sessionId: string | null;
  /** Whether the host's plan offers the per-session cloud backup toggle. */
  cloudBackupAllowed: boolean;
  /** Per-session cloud backup opt-in (always defaults to OFF). */
  cloudBackup: boolean;
  setCloudBackup: (enabled: boolean) => void;
  draftTranscriptAllowed: boolean;
  draftTranscriptRequested: boolean;
  setDraftTranscriptRequested: (enabled: boolean) => void;
  draftTranscriptActive: boolean;
  openRecording: () => void;
  stopRecording: () => Promise<void>;
  /** Hosts/co-hosts: pause or resume the take for everyone. */
  togglePause: () => void;
  toggleRecording: () => void;
}

const RecordingContext = createContext<RecordingContextValue | null>(null);

export const useRecordingContext = (): RecordingContextValue => {
  const ctx = useContext(RecordingContext);
  if (!ctx) {
    throw new Error(
      "useRecordingContext must be used within a RecordingProvider",
    );
  }
  return ctx;
};

interface RecordingProviderProps {
  spaceId: string | undefined;
  roomCode: string;
  isHost: boolean;
  /** Populated with a "finish my recording now" function so the parent's leave
   *  handler can flush + upload + complete before disconnecting. */
  finalizeOnLeaveRef?: MutableRefObject<(() => Promise<void>) | null>;
  /** Mirrors the pre-join headphones choice: speakers request PCM AEC. */
  recordingEchoCancellation?: boolean;
  children: ReactNode;
}

const ACTIVE_STATES: RecordingState[] = [
  "starting",
  "countdown",
  "recording",
  "stopping",
  "uploading",
];

// LiveKit publishes the screen-share video and its (optional) system-audio
// track as two separate operations, so the audio track lands a beat after the
// video track. The screen MediaRecorder can't add a track once it has started,
// so when a share begins we wait this long for the audio track before attaching
// the recorder. If none arrives in the window, the share has no audio (e.g. a
// macOS window/screen share, where the OS never exposes it) and we attach
// video-only. Kept short so audioless shares lose minimal leading footage.
const SCREEN_AUDIO_ATTACH_GRACE_MS = 600;

// join-room retry: wait this long for the server's ack, then back off from
// 1s up to 10s between attempts.
const JOIN_ROOM_ACK_TIMEOUT_MS = 5_000;
const JOIN_ROOM_RETRY_BASE_MS = 1_000;
const JOIN_ROOM_RETRY_MAX_MS = 10_000;

// Transitional states where a button press should be ignored (mid-flight).
// Not "uploading": the previous take keeps uploading in the background while
// the next one records.
const BUSY_STATES: RecordingState[] = ["starting", "countdown", "stopping"];

const RecordingProvider = ({
  spaceId,
  roomCode,
  isHost,
  finalizeOnLeaveRef,
  recordingEchoCancellation,
  children,
}: RecordingProviderProps) => {
  const {
    localParticipant,
    isCameraEnabled,
    isMicrophoneEnabled,
    isScreenShareEnabled,
  } = useLocalParticipant();
  const socket = useSocket();

  const participantSessionId = useMemo(
    () => getOrCreateSessionId(roomCode),
    [roomCode],
  );

  // Join the Socket.IO room so recording start/stop broadcasts reach us. The
  // server refuses until we're an active participant (a network drop can mark
  // us inactive for a moment) and on a failed lookup, so keep retrying.
  useEffect(() => {
    if (!socket) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const join = () => {
      socket
        .timeout(JOIN_ROOM_ACK_TIMEOUT_MS)
        .emit("join-room", roomCode, participantSessionId, (err, joined) => {
          if (cancelled || (!err && joined)) return;
          const delay = Math.min(
            JOIN_ROOM_RETRY_MAX_MS,
            JOIN_ROOM_RETRY_BASE_MS * 2 ** attempt,
          );
          attempt += 1;
          retryTimer = setTimeout(join, delay);
        });
    };
    join();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      socket.emit("leave-room", roomCode);
    };
  }, [socket, roomCode, participantSessionId]);

  const role = localParticipant.attributes.role;
  const canControl = isHost || role === "HOST" || role === "CO_HOST";

  // Cloud backup is a per-session choice, seeded from the host's saved default
  // (Settings → Recording) and still OFF unless the plan allows it. The server
  // re-checks the plan on start, so this is UI gating only.
  const { data: entitlements } = useEntitlements(canControl);
  const { data: me } = useGetMe();
  const cloudBackupAllowed = entitlements?.cloudBackupAllowed === true;
  const [cloudBackup, setCloudBackup] = useState(false);
  const draftTranscriptAllowed = isHost && entitlements?.studioPreview === true;
  const [draftTranscriptRequested, setDraftTranscriptRequested] = useState(false);
  // Seed from the saved default once, before any recording starts and only
  // while the toggle hasn't been touched for this mount.
  const seededBackupRef = useRef(false);
  useEffect(() => {
    if (seededBackupRef.current) return;
    if (me?.cloudBackupEnabled === undefined) return;
    seededBackupRef.current = true;
    if (me.cloudBackupEnabled) setCloudBackup(true);
  }, [me?.cloudBackupEnabled]);

  // Stable live-stream getter for the manager. buildLocalStream is defined below
  // (it needs the track snapshots), so the manager reads it through this ref -
  // letting a late-join start poll for the current tracks on demand.
  const buildLocalStreamRef = useRef<(() => MediaStream | null) | null>(null);
  const getLiveStream = useCallback(
    () => buildLocalStreamRef.current?.() ?? null,
    [],
  );

  const manager = useRecordingManager({
    spaceId: spaceId ?? "",
    participantSessionId,
    isHost: canControl,
    cloudBackup: cloudBackupAllowed && cloudBackup,
    studioDraftTranscript: draftTranscriptAllowed && draftTranscriptRequested,
    getLiveStream,
    cameraEnabled: isCameraEnabled,
    micEnabled: isMicrophoneEnabled,
    recordingEchoCancellation,
  });

  // Expose "finish my recording now" to the parent leave handler. Kept fresh each
  // render so it captures the current recording state / finalizer. Only does work
  // while a recording is active, so a normal leave is unaffected.
  if (finalizeOnLeaveRef) {
    finalizeOnLeaveRef.current = async () => {
      if (ACTIVE_STATES.includes(manager.recordingState)) {
        await manager.finishLocalRecording();
      }
    };
  }

  const {
    setStream,
    setScreenStream,
    attachScreenStream,
    detachScreenStream,
    startRecording,
    stopRecording,
    recordingState,
  } = manager;
  const shouldPollBackend =
    !!manager.sessionId &&
    ["stopping", "uploading", "complete"].includes(manager.recordingState);
  const { data: backendSession } = useGetRecordingSession(
    manager.sessionId ?? "",
    shouldPollBackend,
  );

  // Read the live source tracks directly so their identity changes the moment a
  // track is (un)published - a late-join recorder starts the instant a stream is
  // available, so the effect below must re-run as soon as the camera track lands.
  const cameraTrack =
    localParticipant.getTrackPublication(Track.Source.Camera)?.track
      ?.mediaStreamTrack ?? null;
  const micTrack =
    localParticipant.getTrackPublication(Track.Source.Microphone)?.track
      ?.mediaStreamTrack ?? null;

  // Returns whatever source tracks are attached right now. The recorder start
  // (useRecordingManager) decides whether to wait for a not-yet-attached camera
  // track - a late joiner's video track can land a beat after recording begins -
  // so this stays a plain snapshot and never returns null while audio exists.
  const buildLocalStream = useCallback((): MediaStream | null => {
    const tracks: MediaStreamTrack[] = [];
    if (cameraTrack) tracks.push(cameraTrack);
    if (micTrack) tracks.push(micTrack);

    return tracks.length > 0 ? new MediaStream(tracks) : null;
  }, [cameraTrack, micTrack]);
  // Keep the manager's live-stream getter pointed at the current builder.
  buildLocalStreamRef.current = buildLocalStream;

  // Read the screen tracks reactively (like camera/mic above) so their identity
  // changes the moment each is (un)published - this is what lets the attach
  // effect below re-fire when the system-audio track lands after the video one.
  const screenVideoTrack =
    localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track
      ?.mediaStreamTrack ?? null;
  const screenAudioTrack =
    localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track
      ?.mediaStreamTrack ?? null;

  const buildLocalScreenStream = useCallback((): MediaStream | null => {
    const tracks: MediaStreamTrack[] = [];
    if (screenVideoTrack) tracks.push(screenVideoTrack);
    if (screenAudioTrack) tracks.push(screenAudioTrack);

    return tracks.length > 0 ? new MediaStream(tracks) : null;
  }, [screenVideoTrack, screenAudioTrack]);

  // Keep the manager's stream reference fresh as camera/mic come and go, so the
  // moment recording starts it captures the current source tracks.
  useEffect(() => {
    setStream(buildLocalStream());
    setScreenStream(buildLocalScreenStream());
  }, [
    buildLocalStream,
    buildLocalScreenStream,
    setStream,
    setScreenStream,
    isCameraEnabled,
    isMicrophoneEnabled,
    isScreenShareEnabled,
  ]);

  // Pending grace-window timer for the audio-less attach path. Held in a ref so
  // it survives re-renders: this effect's deps (attachScreenStream) churn
  // constantly during recording as the uploader's identity changes, so clearing
  // the timer in the effect cleanup would restart it every render and it would
  // never fire - starving a video-only share of its attach entirely.
  const screenAttachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clearScreenAttachTimer = useCallback(() => {
    if (screenAttachTimerRef.current) {
      clearTimeout(screenAttachTimerRef.current);
      screenAttachTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    // Not recording, or nothing being shared: cancel any pending grace attach.
    if (
      recordingState !== "recording" ||
      !isScreenShareEnabled ||
      !screenVideoTrack
    ) {
      clearScreenAttachTimer();
      return;
    }

    const attach = () => {
      clearScreenAttachTimer();
      const screenStream = buildLocalScreenStream();
      if (!screenStream || screenStream.getVideoTracks().length === 0) return;
      setScreenStream(screenStream);
      void attachScreenStream(screenStream);
    };

    // Audio already present: attach immediately with it. (attachScreenStream is
    // idempotent, so re-running this effect while sharing is harmless.)
    if (screenAudioTrack) {
      attach();
      return;
    }

    // No audio track yet: give it a short grace window to arrive (it's published
    // a beat after the video track) before committing to a video-only recorder -
    // the MediaRecorder can't add the audio track after it starts. Schedule
    // once, guarded by the ref, so re-renders don't restart the timer. When the
    // audio track lands within the window, screenAudioTrack changes, this effect
    // re-runs, and we attach with audio immediately.
    if (!screenAttachTimerRef.current) {
      screenAttachTimerRef.current = setTimeout(
        attach,
        SCREEN_AUDIO_ATTACH_GRACE_MS,
      );
    }
  }, [
    recordingState,
    isScreenShareEnabled,
    screenVideoTrack,
    screenAudioTrack,
    buildLocalScreenStream,
    setScreenStream,
    attachScreenStream,
    clearScreenAttachTimer,
  ]);

  // Cancel any pending grace attach on unmount.
  useEffect(() => clearScreenAttachTimer, [clearScreenAttachTimer]);

  // Screen share turned off while still recording - stop that screen track so a
  // later share records as its own track. detachScreenStream no-ops when there's
  // no active screen recording, so this is safe to fire whenever sharing is off.
  useEffect(() => {
    if (recordingState !== "recording" || isScreenShareEnabled) return;
    void detachScreenStream();
  }, [recordingState, isScreenShareEnabled, detachScreenStream]);

  const isActive = ACTIVE_STATES.includes(recordingState);

  // Closing/reloading this tab kills the capture (see useUnloadWarning), so
  // confirm first while anything is still recording or uploading.
  useUnloadWarning(isActive);

  const toggleRecording = useCallback(() => {
    if (!canControl) return;

    // Ignore clicks while a start/stop is mid-flight (incl. the lead-in).
    if (BUSY_STATES.includes(recordingState)) return;

    if (!spaceId) {
      return;
    }

    if (recordingState === "recording") {
      void stopRecording();
      return;
    }

    if (manager.stopRequestFailed) {
      void stopRecording();
      return;
    }

    // Camera and mic both off still records: the take is black until they're
    // turned on.
    const stream = buildLocalStream() ?? new MediaStream();
    setStream(stream);
    void startRecording(stream, buildLocalScreenStream());
    setDraftTranscriptRequested(false);
  }, [
    canControl,
    spaceId,
    recordingState,
    manager.stopRequestFailed,
    stopRecording,
    buildLocalStream,
    buildLocalScreenStream,
    setStream,
    startRecording,
  ]);

  // Upload progress: bytes sent for the chunk currently uploading. Chunks
  // stream up while recording, so this is the live 0-100 of each one in turn.
  const uploadProgress = manager.chunkUploadProgress;

  // Once a recording stops, report our upload to the room so the host can
  // show every participant's progress, not just their own.
  const recordingSessionId = manager.sessionId;
  const localIdentity = localParticipant.identity;
  const uploadDone = manager.recordingState === "complete";
  const { uploaded: chunksUploaded, total: chunksTotal } = manager.takeChunks;
  const isUploadPhase =
    uploadDone ||
    manager.recordingState === "stopping" ||
    manager.recordingState === "uploading";
  useEffect(() => {
    if (!socket || !recordingSessionId || !isUploadPhase) return;
    socket.emit("recording-upload-progress", roomCode, {
      identity: localIdentity,
      sessionId: recordingSessionId,
      progress: uploadDone ? 100 : uploadProgress,
      done: uploadDone,
      uploaded: chunksUploaded,
      total: chunksTotal,
    });
  }, [
    socket,
    roomCode,
    localIdentity,
    recordingSessionId,
    isUploadPhase,
    uploadDone,
    uploadProgress,
    chunksUploaded,
    chunksTotal,
  ]);

  // Tagged with its session so a new recording starts from an empty map.
  const [uploadsBySession, setUploadsBySession] = useState<{
    sessionId: string | null;
    uploads: Record<string, ParticipantUpload>;
  }>({ sessionId: null, uploads: {} });
  useEffect(() => {
    if (!socket || !canControl || !recordingSessionId) return;
    const handleProgress = (data: UploadProgressData) => {
      if (data.sessionId !== recordingSessionId) return;
      setUploadsBySession((prev) => ({
        sessionId: recordingSessionId,
        uploads: {
          ...(prev.sessionId === recordingSessionId ? prev.uploads : {}),
          [data.identity]: {
            progress: data.progress,
            done: data.done,
            uploaded: data.uploaded,
            total: data.total,
          },
        },
      }));
    };
    socket.on("participant-upload-progress", handleProgress);
    return () => {
      socket.off("participant-upload-progress", handleProgress);
    };
  }, [socket, canControl, recordingSessionId]);
  const participantUploads = useMemo(
    () =>
      uploadsBySession.sessionId === recordingSessionId
        ? uploadsBySession.uploads
        : {},
    [uploadsBySession, recordingSessionId],
  );

  const showAudioStatus =
    recordingState === "recording" && !manager.isPaused && isMicrophoneEnabled;
  const needsAudioTap =
    showAudioStatus &&
    (manager.pcmCaptureState === "needs-start" ||
      manager.pcmCaptureState === "needs-resume");
  const isAudioStarting =
    showAudioStatus &&
    (manager.pcmCaptureState === "starting" || manager.pcmCaptureState === "resuming");

  useReportAudioRecovery(manager.sessionId, showAudioStatus ? manager.pcmCaptureState : "idle");

  const value = useMemo<RecordingContextValue>(
    () => ({
      isAudioStarting,
      recordingState: manager.recordingState,
      activeRecordingMode: manager.activeRecordingMode,
      isActive,
      isPaused: manager.isPaused,
      isPauseRequestPending: manager.isPauseRequestPending,
      recordingDurationMs: manager.recordingDurationMs,
      pendingUploads: manager.pendingUploads,
      uploadProgress,
      takeChunks: manager.takeChunks,
      participantUploads,
      countdownValue: manager.countdownValue,
      canControl,
      error: manager.error,
      stopRequestFailed: manager.stopRequestFailed,
      backendStatus: backendSession?.status ?? null,
      spaceId,
      sessionId: manager.sessionId,
      cloudBackupAllowed,
      cloudBackup,
      setCloudBackup,
      draftTranscriptAllowed,
      draftTranscriptRequested,
      setDraftTranscriptRequested,
      draftTranscriptActive: manager.draftTranscriptActive,
      openRecording: () => {
        if (!spaceId || !manager.sessionId) return;
        const params = new URLSearchParams({
          recordingSessionId: manager.sessionId,
        });
        window.open(
          `/dashboard/project/${spaceId}?${params.toString()}`,
          "_blank",
          "noopener",
        );
      },
      stopRecording,
      togglePause: () => {
        if (manager.isPaused) void manager.resumeRecording();
        else void manager.pauseRecording();
      },
      toggleRecording,
    }),
    [
      manager,
      isAudioStarting,
      isActive,
      uploadProgress,
      participantUploads,
      canControl,
      backendSession?.status,

      draftTranscriptAllowed,
      draftTranscriptRequested,
      spaceId,
      cloudBackupAllowed,
      cloudBackup,
      stopRecording,
      toggleRecording,
    ],
  );

  return (
    <RecordingContext.Provider value={value}>
      {children}
      {canControl && spaceId && recordingState === "recording" && !manager.isPaused && manager.sessionId && (
        <HostRecordingWarnings
          key={manager.sessionId}
          spaceId={spaceId}
          sessionId={manager.sessionId}
          canVerifyUploads={!!me}
        />
      )}
      {needsAudioTap && (
        <PcmRecoveryPrompt
          key={manager.sessionId}
          interrupted={manager.pcmCaptureState === "needs-resume"}
          onResume={manager.resumePcmFromGesture}
        />
      )}
      {manager.recordingState === "countdown" && (
        <CountdownOverlay value={manager.countdownValue} />
      )}
    </RecordingContext.Provider>
  );
};

export default RecordingProvider;
