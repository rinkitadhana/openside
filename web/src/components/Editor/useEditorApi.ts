import { useQueries, useQuery } from "@tanstack/react-query";
import type { EditorExportFormat } from "@editor-shared/exportFormats";
import type { EditLayer } from "@editor-shared/types";
import api from "@/lib/axiosInstance";
import type { EditState, EditorProject, TrackPeaks } from "./editorTypes";

interface ApiResponse<T> {
  success: boolean;
  data: T;
  message: string;
}

export const useEditorProject = (
  sessionId: string | undefined,
  editId?: string,
) =>
  useQuery({
    queryKey: ["editor-project", sessionId, editId],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<EditorProject>>(
        `/editor/${sessionId}`,
        { params: { edit: editId } },
      );
      return data.data;
    },
    enabled: !!sessionId,
    // Presigned media URLs expire; never refetch underneath a playing editor.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

export async function createClip(
  sessionId: string,
  body: { editId: string; name: string; startMs: number; endMs: number },
): Promise<{ id: string }> {
  const { data } = await api.post<ApiResponse<{ id: string }>>(
    `/editor/${sessionId}/clips`,
    body,
  );
  return data.data;
}

export async function uploadEditorAsset(
  sessionId: string,
  file: File,
): Promise<string> {
  const { data } = await api.post<
    ApiResponse<{ id: string; uploadUrl: string }>
  >(`/editor/${sessionId}/assets`, { mime: file.type, size: file.size });
  const response = await fetch(data.data.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": file.type },
    body: file,
  });
  if (!response.ok) throw new Error("Could not upload the selected media.");
  return data.data.id;
}

export function useEditorAssetUrls(sessionId: string, layers: EditLayer[]) {
  const ids = [
    ...new Set(
      layers.flatMap((layer) => (layer.kind === "text" ? [] : [layer.assetId])),
    ),
  ];
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ["editor-asset", sessionId, id],
      queryFn: async () => {
        const { data } = await api.get<ApiResponse<string>>(
          `/editor/${sessionId}/assets/${id}`,
        );
        return { id, url: data.data };
      },
      staleTime: 60 * 60 * 1000,
    })),
    combine: (results) =>
      Object.fromEntries(
        results.flatMap(({ data }) => (data ? [[data.id, data.url]] : [])),
      ),
  });
}

const decodePeaks = (base64: string): Uint8Array => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** A track's waveform. The server builds it on first ask, so poll until then. */
export const useTrackPeaks = (sessionId: string, outputId: string) =>
  useQuery({
    queryKey: ["editor-peaks", sessionId, outputId],
    queryFn: async (): Promise<TrackPeaks | null> => {
      const { data, status } = await api.get<
        ApiResponse<{ peaksPerSecond: number; data: string } | null>
      >(`/editor/${sessionId}/peaks/${outputId}`, {
        validateStatus: (s) => s === 200 || s === 202,
      });
      if (status === 202 || !data.data) return null;
      return {
        peaksPerSecond: data.data.peaksPerSecond,
        data: decodePeaks(data.data.data),
      };
    },
    refetchInterval: (query) =>
      query.state.data === null && !query.state.error ? 3000 : false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });

export type SaveResult = { ok: true; version: number } | { ok: false };

/** Save the edit; `ok: false` means another tab saved a newer version first. */
export async function saveEdit(
  sessionId: string,
  body: { editId: string; version: number; state: EditState },
): Promise<SaveResult> {
  const { data, status } = await api.put<ApiResponse<{ version: number }>>(
    `/editor/${sessionId}/edit`,
    body,
    { validateStatus: (s) => s === 200 || s === 409 },
  );
  if (status === 409) return { ok: false };
  return { ok: true, version: data.data.version };
}

/** Preview proxies, polled until every video track has one. */
export const useEditorMedia = (sessionId: string, enabled: boolean) =>
  useQuery({
    queryKey: ["editor-media", sessionId],
    queryFn: async () => {
      const { data } = await api.get<
        ApiResponse<{ id: string; proxyUrl: string | null }[]>
      >(`/editor/${sessionId}/media`);
      return data.data;
    },
    enabled,
    refetchInterval: 5000,
    refetchOnWindowFocus: false,
    retry: false,
  });

export type ExportStatus =
  | "QUEUED"
  | "RENDERING"
  | "READY"
  | "FAILED"
  | "CANCELED";

export interface EditorExport {
  id: string;
  format?: EditorExportFormat;
  quality: number | null;
  status: ExportStatus;
  progress: number;
  editVersion: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  fileSize: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  downloadUrl: string | null;
}

export const isActiveExport = (e: EditorExport) =>
  e.status === "QUEUED" || e.status === "RENDERING";

/** Exports of the take's edit; polls while one is rendering. */
export const useExports = (sessionId: string, editId: string) =>
  useQuery({
    queryKey: ["editor-exports", sessionId, editId],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<EditorExport[]>>(
        `/editor/${sessionId}/exports`,
        { params: { edit: editId } },
      );
      return data.data;
    },
    refetchInterval: (query) =>
      query.state.data?.some(isActiveExport) ? 3000 : false,
    refetchOnWindowFocus: false,
  });

export async function startExport(
  sessionId: string,
  body: {
    format?: EditorExportFormat;
    quality?: number;
    normalizeAudio: boolean;
    editId: string;
  },
): Promise<{ exportId: string }> {
  const { data } = await api.post<ApiResponse<{ exportId: string }>>(
    `/editor/${sessionId}/exports`,
    body,
  );
  return data.data;
}

/** Cancel a queued/running export, or remove a finished one and its file. */
export async function removeExport(sessionId: string, exportId: string) {
  await api.delete(`/editor/${sessionId}/exports/${exportId}`);
}

// ---------------------------------------------------------------------------
// Transcript
// ---------------------------------------------------------------------------

export type TranscriptStatus =
  | "NONE"
  | "QUEUED"
  | "PROCESSING"
  | "READY"
  | "FAILED";

/** [startMs, endMs, text, filler (0|1)] in the track file's own time. */
export type ApiWord = [number, number, string, number];

export interface TranscriptResponse {
  /** Whether a transcription key is available for this recording. */
  configured: boolean;
  tracks: {
    trackId: string;
    status: TranscriptStatus;
    error: string | null;
    language: string | null;
    words: ApiWord[] | null;
  }[];
}

export const isTranscribing = (t: TranscriptResponse | undefined) =>
  !!t?.tracks.some((x) => x.status === "QUEUED" || x.status === "PROCESSING");

export const useTranscript = (sessionId: string) =>
  useQuery({
    queryKey: ["editor-transcript", sessionId],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<TranscriptResponse>>(
        `/editor/${sessionId}/transcript`,
      );
      return data.data;
    },
    refetchInterval: (query) =>
      isTranscribing(query.state.data) ? 3000 : false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

export async function startTranscript(sessionId: string) {
  await api.post(`/editor/${sessionId}/transcript`);
}
