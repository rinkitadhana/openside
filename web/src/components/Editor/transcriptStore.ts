import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import type { CaptionWord } from "@editor-shared/captions";
import { correctedWord, placeCaptionWords } from "@editor-shared/captions";
import { toast } from "@/lib/toast";
import type { EditorTrack } from "./editorTypes";
import { useEditStore } from "./editorStore";
import { isTranscribing, startTranscript, useTranscript } from "./useEditorApi";

/** A transcript word on the take's timeline; `i` is its index in `words`. */
export interface Word extends CaptionWord {
  i: number;
}

/** Every speaker's words merged and sorted by time. */
export const useTranscriptWords = create<{ words: Word[] }>()(() => ({
  words: [],
}));

/** Index of the last word starting at or before `ms` (-1 if none). */
export function wordIndexAt(words: Word[], ms: number): number {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((words[mid] as Word).startMs <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Loads the take's transcript (polling while it's being made), places every
 * track's words on the take timeline and keeps the word store filled. Returns
 * what the transcript UI needs to show its state and start one.
 */
export function useTranscriptSync(sessionId: string, tracks: EditorTrack[]) {
  const { data, isLoading } = useTranscript(sessionId);
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(false);
  const corrections = useEditStore((s) => s.wordCorrections);
  const trackSettings = useEditStore((s) => s.tracks);

  useEffect(() => {
    if (!data) return;
    const words: Word[] = [];
    for (const t of data.tracks) {
      const track = tracks.find((x) => x.id === t.trackId);
      if (!track || t.status !== "READY" || !t.words) continue;
      for (const [start, end, text, filler] of t.words) {
        words.push({
          i: 0,
          startMs: start + track.offsetMs,
          endMs: end + track.offsetMs,
          text,
          filler: filler === 1,
          trackId: track.id,
        });
      }
    }
    const placed = placeCaptionWords(words, tracks, trackSettings);
    placed.forEach((w, i) => {
      w.i = i;
    });
    useTranscriptWords.setState({
      words: placed.map((word) => correctedWord(word, corrections)),
    });
  }, [data, tracks, corrections, trackSettings]);

  const start = useCallback(async () => {
    setStarting(true);
    try {
      await startTranscript(sessionId);
      await queryClient.invalidateQueries({
        queryKey: ["editor-transcript", sessionId],
      });
    } catch (error) {
      const message =
        (error as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? "Couldn't start the transcript.";
      toast.error(message, 8000);
    } finally {
      setStarting(false);
    }
  }, [queryClient, sessionId]);

  const tracksDone =
    data?.tracks.filter((t) => t.status === "READY").length ?? 0;
  const failed = data?.tracks.find((t) => t.status === "FAILED");
  const status: "loading" | "none" | "working" | "ready" | "failed" = isLoading
    ? "loading"
    : starting || isTranscribing(data)
      ? "working"
      : data && data.tracks.length > 0 && tracksDone === data.tracks.length
        ? "ready"
        : failed
          ? "failed"
          : "none";

  return {
    status,
    configured: data?.configured ?? true,
    error: failed?.error ?? null,
    progress: { done: tracksDone, total: data?.tracks.length ?? 0 },
    start,
  };
}

export type TranscriptState = ReturnType<typeof useTranscriptSync>;
