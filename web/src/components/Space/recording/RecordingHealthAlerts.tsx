import { useConnectionState, useLocalParticipant, useParticipants } from "@livekit/components-react";
import { ConnectionState, RoomEvent } from "livekit-client";
import { useEffect } from "react";
import type { PcmCaptureState } from "@/hooks/usePcmCapture";

const AUDIO_RECOVERY_ATTRIBUTE = "recordingAudioRecovery";
const RECOVERY_EVENTS = [
  RoomEvent.ParticipantAttributesChanged,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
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

export function HostRecordingWarnings({ sessionId }: { sessionId: string }) {
  const participants = useParticipants({ updateOnlyOn: RECOVERY_EVENTS });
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

  return (
    <div role="status" className="pointer-events-none fixed inset-x-4 top-16 z-30 mx-auto max-w-md">
      {warnings.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-amber-500/50 bg-background p-3 text-sm text-foreground">
          {warnings.map(({ id, text }) => <li key={id}>{text}</li>)}
        </ul>
      )}
    </div>
  );
}
