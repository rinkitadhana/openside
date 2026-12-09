import { useEffect, useId, useRef, useState } from "react";
import { Pause, Pencil, Play, RotateCcw, X } from "lucide-react";

const MAX_SCRIPT_LENGTH = 20_000;
const secondaryButton =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-call-border bg-primary px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

type TeleprompterProps = {
  storageKey: string;
  onClose: () => void;
};

export default function Teleprompter({
  storageKey,
  onClose,
}: TeleprompterProps) {
  const titleId = useId();
  const reader = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [script, setScript] = useState(() => {
    try {
      return (
        sessionStorage.getItem(storageKey)?.slice(0, MAX_SCRIPT_LENGTH) ?? ""
      );
    } catch {
      return "";
    }
  });
  const [editing, setEditing] = useState(() => !script.trim());
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(35);
  const [fontSize, setFontSize] = useState(28);
  const [canScroll, setCanScroll] = useState(false);

  useEffect(() => {
    if (editing) {
      editor.current?.focus({ preventScroll: true });
      return;
    }
    const viewport = reader.current;
    const text = viewport?.firstElementChild;
    if (!viewport || !text) return;
    viewport.focus({ preventScroll: true });
    const measure = () =>
      setCanScroll(viewport.scrollHeight > viewport.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(text);
    return () => observer.disconnect();
  }, [editing]);

  useEffect(() => {
    const viewport = reader.current;
    if (!playing || !viewport) return;
    let frame: number;
    let previousTime: number | undefined;
    let position = viewport.scrollTop;
    const advance = (time: number) => {
      const end = viewport.scrollHeight - viewport.clientHeight;
      if (previousTime !== undefined) {
        position += (Math.min(time - previousTime, 50) / 1000) * speed;
      }
      previousTime = time;
      viewport.scrollTop = Math.min(position, end);
      if (position >= end) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed]);

  return (
    <section
      aria-labelledby={titleId}
      className="absolute inset-x-2 top-2 z-[45] mx-auto flex max-h-[calc(100%-1rem)] w-auto max-w-xl flex-col overflow-hidden rounded-2xl border border-call-border bg-call-background text-foreground shadow-lg sm:inset-x-4 sm:top-4 sm:max-h-[calc(100%-2rem)] md:z-30"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-call-border px-3 py-2 sm:px-4">
        <h2 id={titleId} className="flex-1 text-sm font-semibold">
          Teleprompter
        </h2>
        {!editing && (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => {
              setPlaying(false);
              setEditing(true);
            }}
          >
            <Pencil className="size-4" aria-hidden />
            Edit script
          </button>
        )}
        <button
          type="button"
          aria-label="Close teleprompter"
          className={secondaryButton}
          onClick={onClose}
        >
          <X className="size-4" aria-hidden />
        </button>
      </header>

      {editing ? (
        <>
          <label className="sr-only" htmlFor={`${titleId}-script`}>
            Script
          </label>
          <textarea
            ref={editor}
            id={`${titleId}-script`}
            value={script}
            maxLength={MAX_SCRIPT_LENGTH}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setScript(value);
              try {
                sessionStorage.setItem(storageKey, value);
              } catch {
                // The current panel can still be used when browser storage is blocked.
              }
            }}
            placeholder="Paste or write your script…"
            className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3 text-base leading-relaxed placeholder:text-fg-subtle focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-brand"
            rows={7}
          />
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-call-border px-3 py-2 sm:px-4">
            <p className="text-xs text-fg-subtle">
              This script stays in this browser tab.
            </p>
            <button
              type="button"
              disabled={!script.trim()}
              className={secondaryButton}
              onClick={() => setEditing(false)}
            >
              Read script
            </button>
          </div>
        </>
      ) : (
        <>
          <div
            ref={reader}
            tabIndex={0}
            role="region"
            aria-label="Script reader"
            onWheel={() => setPlaying(false)}
            onTouchStart={() => setPlaying(false)}
            onKeyDown={(event) => {
              if (
                [
                  "ArrowUp",
                  "ArrowDown",
                  "PageUp",
                  "PageDown",
                  "Home",
                  "End",
                ].includes(event.key)
              )
                setPlaying(false);
            }}
            className="h-[min(32dvh,16rem)] min-h-0 shrink overflow-y-auto overscroll-contain px-5 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-brand sm:px-7"
          >
            <p
              className="whitespace-pre-wrap break-words py-5 font-medium leading-relaxed"
              style={{ fontSize }}
            >
              {script}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-call-border px-3 py-2 sm:px-4">
            <button
              type="button"
              className={secondaryButton}
              disabled={!canScroll}
              onClick={() => {
                if (playing) {
                  setPlaying(false);
                  return;
                }
                const viewport = reader.current;
                if (!viewport) return;
                if (
                  viewport.scrollHeight -
                    viewport.clientHeight -
                    viewport.scrollTop <=
                  1
                )
                  viewport.scrollTop = 0;
                setPlaying(true);
              }}
            >
              {playing ? (
                <Pause className="size-4" aria-hidden />
              ) : (
                <Play className="size-4" aria-hidden />
              )}
              {playing ? "Pause" : "Scroll"}
            </button>
            <button
              type="button"
              aria-label="Restart script"
              className={secondaryButton}
              onClick={() => {
                setPlaying(false);
                if (reader.current) reader.current.scrollTop = 0;
              }}
            >
              <RotateCcw className="size-4" aria-hidden />
            </button>
            <label className="flex min-w-24 flex-1 items-center gap-2 text-xs text-fg-subtle">
              Speed
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={speed}
                onChange={(event) =>
                  setSpeed(event.currentTarget.valueAsNumber)
                }
                className="min-w-0 flex-1 accent-brand"
              />
            </label>
            <label className="flex min-w-24 flex-1 items-center gap-2 text-xs text-fg-subtle">
              Text size
              <input
                type="range"
                min={18}
                max={48}
                step={2}
                value={fontSize}
                onChange={(event) =>
                  setFontSize(event.currentTarget.valueAsNumber)
                }
                className="min-w-0 flex-1 accent-brand"
              />
            </label>
          </div>
        </>
      )}
    </section>
  );
}
