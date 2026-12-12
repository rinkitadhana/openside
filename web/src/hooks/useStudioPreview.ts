import { useQuery } from "@tanstack/react-query";
import api from "@/lib/axiosInstance";

export interface StudioPreviewPart {
  id: string;
  recordingId: string;
  startMs: number;
  durationMs: number;
}

function previewPath(spaceId: string, sessionId: string) {
  return `/output/space/${spaceId}/preview/${sessionId}`;
}

export function useStudioPreviewParts(
  spaceId: string,
  sessionId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["studio-preview-parts", spaceId, sessionId],
    enabled: enabled && !!sessionId,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<{ data: { parts: StudioPreviewPart[] } }>(
        previewPath(spaceId, sessionId),
        { signal },
      );
      return data.data.parts;
    },
    refetchInterval: 4000,
    retry: false,
  });
}

export function useStudioPreviewUrl(
  spaceId: string,
  sessionId: string,
  partId: string,
) {
  return useQuery({
    queryKey: ["studio-preview-url", spaceId, sessionId, partId],
    enabled: !!partId,
    staleTime: 240_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<{ data: { url: string } }>(
        `${previewPath(spaceId, sessionId)}/${partId}`,
        { signal },
      );
      return data.data.url;
    },
  });
}
