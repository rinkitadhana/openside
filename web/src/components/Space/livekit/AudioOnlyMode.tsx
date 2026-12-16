import {
  useConnectionState,
  useLocalParticipant,
  useRoomContext,
} from "@livekit/components-react";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ConnectionState, RoomEvent, type Room } from "livekit-client";
import { useRecordingContext } from "../recording/RecordingProvider";

const RECORDING_MODE_ATTRIBUTE = "recordingMode";
const AUDIO_ONLY = "AUDIO_ONLY";

const ROOM_EVENTS = [
  RoomEvent.ParticipantAttributesChanged,
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.Connected,
] as const;

const hostPrefersAudioOnly = (room: Room) =>
  [room.localParticipant, ...room.remoteParticipants.values()].some(
    (participant) =>
      participant.attributes.role === "HOST" &&
      participant.attributes[RECORDING_MODE_ATTRIBUTE] === AUDIO_ONLY,
  );

/** Active recording mode takes precedence over the host's preference. */
export function useIsAudioOnlyMode(): boolean {
  const room = useRoomContext();
  const { activeRecordingMode } = useRecordingContext();
  const subscribe = useCallback(
    (onChange: () => void) => {
      ROOM_EVENTS.forEach((event) => room.on(event, onChange));
      return () => {
        ROOM_EVENTS.forEach((event) => room.off(event, onChange));
      };
    },
    [room],
  );
  const preferredAudioOnly = useSyncExternalStore(subscribe, () =>
    hostPrefersAudioOnly(room),
  );
  return activeRecordingMode === null
    ? preferredAudioOnly
    : activeRecordingMode === AUDIO_ONLY;
}

interface AudioOnlyControllerProps {
  /** The host's recording mode; undefined for everyone else. */
  hostRecordingMode?: "VIDEO_AND_AUDIO" | "AUDIO_ONLY";
}

/** Shares the host's preference and stops screen shares in audio-only mode. */
export const AudioOnlyController = ({
  hostRecordingMode,
}: AudioOnlyControllerProps) => {
  const { localParticipant, isScreenShareEnabled } =
    useLocalParticipant();
  const connectionState = useConnectionState();
  const isConnected = connectionState === ConnectionState.Connected;
  const isAudioOnly = useIsAudioOnlyMode();

  useEffect(() => {
    if (!isConnected || !hostRecordingMode) return;
    if (
      localParticipant.attributes[RECORDING_MODE_ATTRIBUTE] ===
      hostRecordingMode
    ) {
      return;
    }
    void localParticipant
      .setAttributes({ [RECORDING_MODE_ATTRIBUTE]: hostRecordingMode })
      .catch((error) =>
        console.error("Unable to share the call's recording mode:", error),
      );
  }, [isConnected, hostRecordingMode, localParticipant]);

  useEffect(() => {
    if (isAudioOnly && isScreenShareEnabled) {
      void localParticipant.setScreenShareEnabled(false).catch(() => undefined);
    }
  }, [isAudioOnly, isScreenShareEnabled, localParticipant]);

  return null;
};
