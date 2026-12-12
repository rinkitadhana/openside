/** Keeps only the primary track for immediate playback in the recording tab. */
const MAX_PREVIEW_BYTES = 128 * 1024 * 1024;

export interface LocalRecordingPreview {
  ownerId: string;
  sessionId: string;
  parts: Blob[];
}

/** Each recorder restart opens a new container and must play as its own file. */
export function createLocalRecordingPreview(maxBytes = MAX_PREVIEW_BYTES) {
  const parts: Blob[] = [];
  let current: { id: number; mimeType: string; chunks: Blob[] } | undefined;
  let bytes = 0;
  let tooLarge = false;

  function sealPart() {
    if (!current) return;
    parts.push(new Blob(current.chunks, { type: current.mimeType }));
    current = undefined;
  }

  return {
    append(partId: number, blob: Blob, mimeType: string) {
      if (tooLarge || blob.size === 0) return;
      bytes += blob.size;
      if (bytes > maxBytes) {
        tooLarge = true;
        parts.length = 0;
        current = undefined;
        return;
      }
      if (current?.id !== partId) {
        sealPart();
        const container = (blob.type || mimeType).split(";")[0];
        current = { id: partId, mimeType: container, chunks: [] };
      }
      current.chunks.push(blob);
    },
    finish() {
      sealPart();
      return parts;
    },
  };
}
