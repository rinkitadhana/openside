import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  FiChevronDown,
  FiChevronUp,
  FiDownload,
  FiEdit2,
  FiFileText,
  FiLoader,
  FiSearch,
} from "react-icons/fi";
import {
  buildCaptionCues,
  CAPTION_MAX_CHARS,
  captionWordKey,
  cutTimeMapper,
} from "@editor-shared/captions";
import { cn } from "@/lib/utils";
import { cutAt, formatTime } from "./cutMath";
import { useEditorView, useEditStore } from "./editorStore";
import type { Cut, EditorTrack, Selection } from "./editorTypes";
import {
  type TranscriptState,
  useTranscriptWords,
  type Word,
  wordIndexAt,
} from "./transcriptStore";
import { type Playback, usePlayhead } from "./usePlayback";

/** A pause this long (or a speaker change) starts a new paragraph. */
const PARAGRAPH_GAP_MS = 1500;

interface Paragraph {
  trackId: string;
  words: Word[];
}

const normalize = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "");

const Paragraph = memo(
  ({
    paragraph,
    speaker,
    cuts,
    selStart,
    selEnd,
    matches,
  }: {
    paragraph: Paragraph;
    speaker: string;
    cuts: Cut[];
    /** Selected take range, only when it touches this paragraph. */
    selStart: number | null;
    selEnd: number | null;
    /** Word indices that match the search. */
    matches: Set<number> | null;
  }) => {
    const first = paragraph.words[0];
    return (
      <div className="space-y-1">
        <div className="flex items-baseline gap-2 text-[11px]">
          <span className="font-semibold text-foreground">{speaker}</span>
          {first && (
            <span className="font-mono text-fg-faint">
              {formatTime(first.startMs, false)}
            </span>
          )}
        </div>
        <p className="text-[13px] leading-relaxed text-fg-muted">
          {paragraph.words.map((word) => {
            const mid = (word.startMs + word.endMs) / 2;
            const cut = cutAt(cuts, mid);
            const selected =
              selStart !== null &&
              selEnd !== null &&
              mid >= selStart &&
              mid <= selEnd;
            return (
              <span key={word.i}>
                <span
                  data-i={word.i}
                  className={cn(
                    "cursor-pointer rounded-sm transition-colors hover:bg-muted data-[active=true]:bg-foreground data-[active=true]:text-background",
                    word.filler && "text-fg-subtle italic",
                    cut && "text-fg-faint line-through decoration-danger/70",
                    selected && "bg-brand/25 text-foreground",
                    matches?.has(word.i) && "bg-warning/30 text-foreground",
                  )}
                >
                  {word.text}
                </span>{" "}
              </span>
            );
          })}
        </p>
      </div>
    );
  },
);
Paragraph.displayName = "Paragraph";

const TranscriptPanel = ({
  tracks,
  playback,
  transcript,
  onCreateClip,
}: {
  tracks: EditorTrack[];
  playback: Playback;
  transcript: TranscriptState;
  onCreateClip: (name: string, selection: Selection) => Promise<void>;
}) => {
  const words = useTranscriptWords((s) => s.words);
  const cuts = useEditStore((s) => s.cuts);
  const aspect = useEditStore((s) => s.canvas.aspect);
  const selection = useEditorView((s) => s.selection);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [correction, setCorrection] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const [clipName, setClipName] = useState<string | null>(null);
  const [clipError, setClipError] = useState("");
  const [creatingClip, setCreatingClip] = useState(false);
  const word =
    selectedWord === null
      ? undefined
      : words.find((item) => captionWordKey(item) === selectedWord);
  const clipRange = selection ?? word;
  /** Pause auto-scroll for a moment after the user scrolls by hand. */
  const userScrolledAt = useRef(0);

  const names = useMemo(
    () => new Map(tracks.map((t) => [t.id, t.name])),
    [tracks],
  );

  const paragraphs = useMemo(() => {
    const list: Paragraph[] = [];
    for (const word of words) {
      const last = list[list.length - 1];
      const prev = last?.words[last.words.length - 1];
      if (
        last &&
        prev &&
        last.trackId === word.trackId &&
        word.startMs - prev.endMs < PARAGRAPH_GAP_MS
      ) {
        last.words.push(word);
      } else {
        list.push({ trackId: word.trackId, words: [word] });
      }
    }
    return list;
  }, [words]);

  // Search: every run of consecutive words matching the query's words.
  const matchRuns = useMemo(() => {
    const terms = query.split(/\s+/).map(normalize).filter(Boolean);
    if (terms.length === 0) return [];
    const runs: number[][] = [];
    const norm = words.map((w) => normalize(w.text));
    for (let i = 0; i + terms.length <= words.length; i++) {
      let ok = true;
      for (let k = 0; k < terms.length; k++) {
        const term = terms[k] as string;
        const word = norm[i + k] as string;
        // Last term may be a prefix (as you type).
        if (k === terms.length - 1 ? !word.startsWith(term) : word !== term) {
          ok = false;
          break;
        }
      }
      if (ok) runs.push(Array.from({ length: terms.length }, (_, k) => i + k));
    }
    return runs;
  }, [query, words]);
  const matchSet = useMemo(
    () => (matchRuns.length ? new Set(matchRuns.flat()) : null),
    [matchRuns],
  );

  const goToMatch = (index: number) => {
    if (matchRuns.length === 0) return;
    const wrapped = (index + matchRuns.length) % matchRuns.length;
    setMatchIndex(wrapped);
    const first = words[matchRuns[wrapped]?.[0] ?? 0];
    if (!first) return;
    playback.seek(first.startMs);
    bodyRef.current
      ?.querySelector(`[data-i="${first.i}"]`)
      ?.scrollIntoView({ block: "center" });
  };

  // Highlight the word being spoken (DOM only: no re-render per frame) and
  // keep it in view while playing.
  useEffect(() => {
    let lastActive: Element | null = null;
    const update = (ms: number, playing: boolean) => {
      const list = useTranscriptWords.getState().words;
      const index = wordIndexAt(list, ms);
      const word = list[index];
      const active =
        word && ms < word.endMs + 250
          ? bodyRef.current?.querySelector(`[data-i="${word.i}"]`)
          : null;
      if (active === lastActive) return;
      lastActive?.removeAttribute("data-active");
      active?.setAttribute("data-active", "true");
      lastActive = active ?? null;
      if (
        active &&
        playing &&
        Date.now() - userScrolledAt.current > 3000 &&
        bodyRef.current
      ) {
        const box = bodyRef.current.getBoundingClientRect();
        const r = active.getBoundingClientRect();
        if (r.top < box.top + 40 || r.bottom > box.bottom - 40) {
          active.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }
    };
    const unsub = usePlayhead.subscribe((s) => update(s.currentMs, s.playing));
    return () => {
      unsub();
      lastActive?.removeAttribute("data-active");
    };
  }, [words]);

  // Click a word to jump there; drag across words to select them (then
  // Delete cuts them, like on the timeline).
  const onMouseUp = () => {
    const sel = window.getSelection();
    const indexOf = (node: Node | null) => {
      const el = node instanceof Element ? node : (node?.parentElement ?? null);
      const span = el?.closest("[data-i]");
      return span ? Number(span.getAttribute("data-i")) : null;
    };
    const a = indexOf(sel?.anchorNode ?? null);
    const b = indexOf(sel?.focusNode ?? null);
    const view = useEditorView.getState();
    if (a === null) return;
    if (sel && !sel.isCollapsed && b !== null && a !== b) {
      setSelectedWord(null);
      setCorrecting(false);
      const first = words[Math.min(a, b)];
      const last = words[Math.max(a, b)];
      if (!first || !last) return;
      const endMs = words
        .slice(Math.min(a, b), Math.max(a, b) + 1)
        .reduce((end, item) => Math.max(end, item.endMs), last.endMs);
      view.setSelection({ startMs: first.startMs, endMs });
      playback.seek(first.startMs);
      sel.removeAllRanges();
      return;
    }
    const word = words[a];
    if (!word) return;
    setSelectedWord(captionWordKey(word));
    setCorrecting(false);
    const cut = cutAt(
      useEditStore.getState().cuts,
      (word.startMs + word.endMs) / 2,
    );
    if (cut) view.setSelectedCut(cut.id);
    else view.setSelection(null);
    playback.seek(word.startMs);
  };

  const downloadSrt = () => {
    const cues = buildCaptionCues(
      words,
      cutTimeMapper(cuts),
      CAPTION_MAX_CHARS[aspect],
    );
    const stamp = (ms: number) => {
      const t = Math.max(0, Math.round(ms));
      const h = Math.floor(t / 3600000);
      const m = Math.floor((t % 3600000) / 60000);
      const s = Math.floor((t % 60000) / 1000);
      const pad = (n: number, w = 2) => String(n).padStart(w, "0");
      return `${pad(h)}:${pad(m)}:${pad(s)},${pad(t % 1000, 3)}`;
    };
    const srt = cues
      .map(
        (cue, i) =>
          `${i + 1}\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${cue.words.map((w) => w.text).join(" ")}\n`,
      )
      .join("\n");
    const url = URL.createObjectURL(
      new Blob([srt], { type: "application/x-subrip" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "captions.srt";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <FiFileText className="size-4 text-fg-subtle" />
        <h2 className="text-sm font-semibold text-foreground">Transcript</h2>
        {transcript.status === "ready" && (
          <button
            type="button"
            onClick={downloadSrt}
            className="ml-auto flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-fg-muted transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            title="Download captions (.srt) for the edited video"
          >
            <FiDownload className="size-3.5" />
            SRT
          </button>
        )}
      </div>

      {transcript.status === "ready" && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
          <div className="relative min-w-0 flex-1">
            <FiSearch className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-fg-faint" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setMatchIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  goToMatch(matchIndex + (e.shiftKey ? -1 : 1));
                }
                if (e.key === "Escape") {
                  setQuery("");
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="Search the transcript"
              className="h-8 w-full rounded-lg border border-border/60 bg-primary pl-7 pr-2 text-xs text-foreground outline-none placeholder:text-fg-faint focus:border-fg-faint"
            />
          </div>
          {query && (
            <>
              <span className="w-12 text-center font-mono text-[11px] tabular-nums text-fg-subtle">
                {matchRuns.length
                  ? `${matchIndex + 1}/${matchRuns.length}`
                  : "0"}
              </span>
              <button
                type="button"
                onClick={() => goToMatch(matchIndex - 1)}
                aria-label="Previous match"
                className="flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <FiChevronUp className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => goToMatch(matchIndex + 1)}
                aria-label="Next match"
                className="flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <FiChevronDown className="size-3.5" />
              </button>
            </>
          )}
        </div>
      )}

      {clipRange && (
        <div className="flex shrink-0 flex-wrap gap-2 border-b border-border px-3 py-1.5">
          {correcting && word ? (
            <form
              className="flex min-w-0 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!correction.trim()) return;
                useEditStore
                  .getState()
                  .correctWord(captionWordKey(word), correction);
                setCorrecting(false);
              }}
            >
              <input
                autoFocus
                aria-label="Corrected transcript text"
                value={correction}
                onChange={(event) => setCorrection(event.target.value)}
                maxLength={120}
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-primary px-2 text-sm"
              />
              <button
                type="submit"
                className="rounded-md bg-foreground px-2 py-1.5 text-xs text-background"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setCorrecting(false)}
                className="px-1 text-xs text-fg-subtle"
              >
                Cancel
              </button>
            </form>
          ) : word && clipName === null ? (
            <button
              type="button"
              onClick={() => {
                setCorrection(word.text);
                setCorrecting(true);
              }}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-fg-subtle hover:bg-muted hover:text-foreground"
            >
              <FiEdit2 className="size-3" />
              Correct word
            </button>
          ) : null}
          {clipName !== null ? (
            <form
              className="flex min-w-0 flex-1 items-center gap-2"
              onSubmit={async (event) => {
                event.preventDefault();
                if (!clipName.trim() || creatingClip) return;
                setCreatingClip(true);
                setClipError("");
                try {
                  await onCreateClip(clipName.trim(), {
                    startMs: clipRange.startMs,
                    endMs: clipRange.endMs,
                  });
                } catch (error) {
                  const message = error as {
                    response?: { data?: { message?: string } };
                    message?: string;
                  };
                  setClipError(
                    message.response?.data?.message ??
                      message.message ??
                      "Could not create the clip.",
                  );
                  setCreatingClip(false);
                }
              }}
            >
              <input
                autoFocus
                aria-label="Clip name"
                required
                maxLength={80}
                value={clipName}
                onChange={(event) => setClipName(event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-primary px-2 text-sm"
              />
              <button
                type="submit"
                disabled={creatingClip}
                className="rounded-md bg-foreground px-2 py-1.5 text-xs text-background disabled:opacity-50"
              >
                Create
              </button>
              <button
                type="button"
                disabled={creatingClip}
                onClick={() => {
                  setClipName(null);
                  setClipError("");
                }}
                className="px-1 text-xs text-fg-subtle"
              >
                Cancel
              </button>
            </form>
          ) : !correcting ? (
            <button
              type="button"
              onClick={() => {
                setClipName("");
                setClipError("");
              }}
              className="rounded-md px-2 py-1 text-xs text-fg-subtle hover:bg-muted hover:text-foreground"
            >
              Create clip
            </button>
          ) : null}
          {clipError && (
            <p role="alert" className="basis-full text-xs text-danger">
              {clipError}
            </p>
          )}
        </div>
      )}
      <div
        ref={bodyRef}
        onMouseUp={transcript.status === "ready" ? onMouseUp : undefined}
        onWheel={() => {
          userScrolledAt.current = Date.now();
        }}
        className="min-h-0 flex-1 select-text space-y-4 overflow-y-auto p-4"
      >
        {transcript.status === "loading" && (
          <FiLoader className="mx-auto size-4 animate-spin text-fg-subtle" />
        )}
        {(transcript.status === "none" || transcript.status === "failed") && (
          <div className="space-y-3 pt-6 text-center">
            <p className="text-sm font-medium text-foreground">Edit by text</p>
            <p className="text-xs leading-relaxed text-fg-subtle">
              Transcribe this recording to cut by deleting words, remove filler
              words and add captions.
            </p>
            {transcript.error && (
              <p className="text-xs text-danger">{transcript.error}</p>
            )}
            {!transcript.configured && (
              <p className="text-xs text-warning">
                Transcription isn&apos;t set up for this recording yet.
              </p>
            )}
            <button
              type="button"
              onClick={transcript.start}
              className="mx-auto flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-85 cursor-pointer"
            >
              <FiFileText className="size-3.5" />
              {transcript.status === "failed" ? "Try again" : "Transcribe"}
            </button>
          </div>
        )}
        {transcript.status === "working" && (
          <div className="flex flex-col items-center gap-2 pt-6 text-center">
            <FiLoader className="size-4 animate-spin text-fg-subtle" />
            <p className="text-xs text-fg-subtle">
              Transcribing… {transcript.progress.done}/
              {transcript.progress.total} speakers done
            </p>
          </div>
        )}
        {transcript.status === "ready" && words.length === 0 && (
          <p className="pt-6 text-center text-xs text-fg-subtle">
            No speech was found in this recording.
          </p>
        )}
        {transcript.status === "ready" &&
          paragraphs.map((paragraph) => {
            const first = paragraph.words[0];
            const last = paragraph.words[paragraph.words.length - 1];
            const touches =
              selection &&
              first &&
              last &&
              selection.endMs >= first.startMs &&
              selection.startMs <= last.endMs;
            return (
              <Paragraph
                key={first?.i ?? 0}
                paragraph={paragraph}
                speaker={names.get(paragraph.trackId) ?? "Speaker"}
                cuts={cuts}
                selStart={touches ? selection.startMs : null}
                selEnd={touches ? selection.endMs : null}
                matches={matchSet}
              />
            );
          })}
      </div>
    </div>
  );
};

export default TranscriptPanel;
