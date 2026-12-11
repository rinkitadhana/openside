import { useConnectionState, useLocalParticipant, useParticipants } from "@livekit/components-react";
import { ConnectionState, RoomEvent, Track } from "livekit-client";
import { useEffect } from "react";
import type { PcmCaptureState } from "@/hooks/usePcmCapture";
import { useRecordingHealth } from "@/hooks/useRecordingHealth";

const AUDIO_RECOVERY_ATTRIBUTE = "recordingAudioRecovery";
const RECOVERY_EVENTS = [
  RoomEvent.ParticipantAttributesChanged,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
];

export function useReportAudioRecovery(sessionId: string | null, state: PcmCaptureState) {
  const { localParticipant } = useLocalParticipant();
  const connectionState = useConnectionState();
  const hasWarning = state === "needs-start" || state === "needs-resume" ||
    state === "resuming" || state === "recovering";
  const value = sessionId && hasWarning ? `${sessionId}:${state}` : "";

  useEffect(() => {
    if (connectionState !== ConnectionState.Connected) return;

    void localParticipant.setAttributes({ [AUDIO_RECOVERY_ATTRIBUTE]: value })
      .catch((error) => console.error("Unable to share audio recording status:", error));
  }, [connectionState, localParticipant, value]);
}

export function HostRecordingWarnings({
  spaceId,
  sessionId,
  canVerifyUploads,
}: {
  spaceId: string;
  sessionId: string;
  canVerifyUploads: boolean;
}) {
  const participants = useParticipants({ updateOnlyOn: RECOVERY_EVENTS });
  const health = useRecordingHealth(spaceId, sessionId, canVerifyUploads);
  const prefix = `${sessionId}:`;
  const warnings = participants.flatMap((participant) => {
    if (!participant.isMicrophoneEnabled) return [];
    const attribute = participant.attributes[AUDIO_RECOVERY_ATTRIBUTE];
    if (!attribute?.startsWith(prefix)) return [];
    const state = attribute.slice(prefix.length);
    const name = participant.name || "A participant";
    switch (state) {
      case "needs-start":
        return [{ id: participant.identity, text: `${name}: Audio hasn’t started. Ask them to tap Start audio recording.` }];
      case "needs-resume":
        return [{ id: participant.identity, text: `${name}: Audio was interrupted. Ask them to tap Resume audio recording.` }];
      case "resuming":
      case "recovering":
        return [{ id: participant.identity, text: `${name}: Waiting for an audio upload to confirm recovery.` }];
      default:
        return [];
    }
  });

  const audioWarnings = new Set(warnings.map(({ id }) => id));
  const participantsByIdentity = new Map(participants.map((participant) => [participant.identity, participant]));
  const uploadWarnings = (health.data ?? []).flatMap(({ identity, kind, reason }) => {
    const participant = participantsByIdentity.get(identity);
    if (!participant || (kind === "audio" && audioWarnings.has(identity))) return [];
    const source = kind === "audio" ? Track.Source.Microphone
      : kind === "camera" ? Track.Source.Camera : Track.Source.ScreenShare;
    const track = participant.getTrackPublication(source);
    if (!track || track.isMuted) return [];
    const name = participant.name || "A participant";
    const label = kind === "screen" ? "screen share" : kind;
    const message = reason === "no-chunks" ? "no recording chunks received" : "recording uploads have stalled";
    return [{ id: `${identity}:${kind}`, text: `${name} (${label}): ${message}.` }];
  });
  const allWarnings = [...warnings, ...uploadWarnings];

  return (
    <div role="status" className="pointer-events-none fixed inset-x-4 top-16 z-30 mx-auto max-w-md">
      {(allWarnings.length > 0 || health.isError || !canVerifyUploads) && (
        <ul className="pointer-events-auto max-h-[35dvh] space-y-1 overflow-y-auto rounded-lg border border-amber-500/50 bg-background p-3 text-sm text-foreground">
          {allWarnings.map(({ id, text }) => <li key={id}>{text}</li>)}
          {!canVerifyUploads && <li>Sign in to verify recording uploads.</li>}
          {health.isError && <li>Unable to verify recording uploads right now.</li>}
        </ul>
      )}
    </div>
  );
}
