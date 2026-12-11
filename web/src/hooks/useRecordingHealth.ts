import { useRoomContext } from "@livekit/components-react";
import { useQuery } from "@tanstack/react-query";
import { RoomEvent, Track } from "livekit-client";
import { useCallback, useEffect, useRef } from "react";

import api from "@/lib/axiosInstance";

type CaptureTrackKind = "audio" | "camera" | "screen";
const SOURCES = [
  [Track.Source.Microphone, "audio"],
  [Track.Source.Camera, "camera"],
  [Track.Source.ScreenShare, "screen"],
] as const;
const TRACK_EVENTS = [
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
] as const;

export interface CaptureWarning {
  identity: string;
  kind: CaptureTrackKind;
  reason: "no-chunks" | "stalled";
}

const TRACKS_PER_CHECK = 300;

export function useRecordingHealth(spaceId: string, sessionId: string, enabled: boolean) {
  const room = useRoomContext();
  const expectedSince = useRef(new Map<string, { trackSid: string; since: number }>());

  const getExpectedTracks = useCallback(() => {
    const now = performance.now();
    const current = new Map<string, { trackSid: string; since: number }>();
    const expected = [];
    const participants = [room.localParticipant, ...room.remoteParticipants.values()];
    for (const participant of participants) {
      for (const [source, kind] of SOURCES) {
        const publication = participant.getTrackPublication(source);
        if (!publication || publication.isMuted) continue;
        const key = JSON.stringify([participant.identity, kind]);
        const previous = expectedSince.current.get(key);
        const since = previous?.trackSid === publication.trackSid ? previous.since : now;
        current.set(key, { trackSid: publication.trackSid, since });
        expected.push({
          identity: participant.identity,
          kind,
          expectedForMs: Math.floor(now - since),
        });
      }
    }
    expectedSince.current = current;
    return expected;
  }, [room]);

  useEffect(() => {
    if (!enabled) return;
    const update = () => { getExpectedTracks(); };
    update();
    TRACK_EVENTS.forEach((event) => room.on(event, update));
    return () => {
      TRACK_EVENTS.forEach((event) => room.off(event, update));
    };
  }, [enabled, getExpectedTracks, room]);

  return useQuery({
    queryKey: ["recording-health", spaceId, sessionId],
    queryFn: async ({ signal }) => {
      const expectedTracks = getExpectedTracks();
      if (expectedTracks.length === 0) return [];
      const requests = [];
      for (let offset = 0; offset < expectedTracks.length; offset += TRACKS_PER_CHECK) {
        requests.push(api.post<{ data: CaptureWarning[] }>(
          `/recording/space/${spaceId}/session/${sessionId}/capture-health`,
          { expectedTracks: expectedTracks.slice(offset, offset + TRACKS_PER_CHECK) },
          { signal },
        ));
      }
      const responses = await Promise.all(requests);
      return responses.flatMap(({ data }) => data.data);
    },
    enabled,
    refetchInterval: 3000,
    retry: false,
  });
}
