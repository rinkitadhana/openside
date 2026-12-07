import {
  FiColumns,
  FiArrowLeft,
  FiArrowRight,
  FiLink,
  FiChevronDown,
  FiChevronUp,
  FiCornerUpLeft,
  FiCornerUpRight,
  FiPause,
  FiPlay,
  FiRotateCcw,
  FiScissors,
  FiSkipBack,
  FiSkipForward,
  FiZoomIn,
  FiZoomOut,
} from "react-icons/fi";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { formatTime, keptDuration, toOutputMs } from "./cutMath";
import { useEditorView, useEditStore } from "./editorStore";
import { type Playback, usePlayhead } from "./usePlayback";

const btn =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40 cursor-pointer";

const Clock = ({ durationMs }: { durationMs: number }) => {
  const currentMs = usePlayhead((s) => s.currentMs);
  const cuts = useEditStore((s) => s.cuts);
  return (
    <div className="flex items-baseline gap-1.5 font-mono text-xs tabular-nums">
      <span className="text-foreground">
        {formatTime(toOutputMs(cuts, currentMs))}
      </span>
      <span className="text-fg-faint">/</span>
      <span className="text-fg-subtle">
        {formatTime(keptDuration(cuts, durationMs))}
      </span>
    </div>
  );
};

const EditorToolbar = ({
  durationMs,
  playback,
  onSplit,
  onDelete,
  timelineOpen,
  onToggleTimeline,
  onMove,
}: {
  durationMs: number;
  playback: Playback;
  onSplit: () => void;
  onDelete: () => void;
  timelineOpen: boolean;
  onToggleTimeline: () => void;
  onMove: (direction: -1 | 1) => void;
}) => {
  const playing = usePlayhead((s) => s.playing);
  const selection = useEditorView((s) => s.selection);
  const selectedSegment = useEditorView((s) => s.selectedSegment);
  const selectedCutId = useEditorView((s) => s.selectedCutId);
  const selectedTrackId = useEditorView((s) => s.selectedTrackId);
  const independent = useEditorView((s) => s.independent);
  const setIndependent = useEditorView((s) => s.setIndependent);
  const pxPerSec = useEditorView((s) => s.pxPerSec);
  const setPxPerSec = useEditorView((s) => s.setPxPerSec);
  const temporal = useEditStore.temporal;
  const canUndo = useStore(temporal, (s) => s.pastStates.length > 0);
  const canRedo = useStore(temporal, (s) => s.futureStates.length > 0);
  const canCut = !!selection || !!selectedSegment;

  return (
    <div className="flex h-12 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-t border-border bg-primary px-3">
      <button
        type="button"
        className={btn}
        onClick={() => playback.seek(0)}
        aria-label="Jump to start"
        title="Jump to start (Home)"
      >
        <FiSkipBack className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={playback.toggle}
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85 cursor-pointer"
        aria-label={playing ? "Pause" : "Play"}
        title={playing ? "Pause (Space)" : "Play (Space)"}
      >
        {playing ? (
          <FiPause className="size-3.5" />
        ) : (
          <FiPlay className="ml-0.5 size-3.5" />
        )}
      </button>
      <button
        type="button"
        className={btn}
        onClick={() => playback.seek(durationMs)}
        aria-label="Jump to end"
        title="Jump to end (End)"
      >
        <FiSkipForward className="size-3.5" />
      </button>
      <div className="ml-1">
        <Clock durationMs={durationMs} />
      </div>

      <div className="mx-2 h-5 w-px bg-border" />

      <button
        type="button"
        aria-pressed={independent}
        aria-label="Edit tracks independently"
        onClick={() => setIndependent(!independent)}
        className={cn(btn, independent && "bg-muted")}
      >
        <FiLink className="size-3.5" />
        {independent ? "Independent" : "Linked tracks"}
      </button>
      {selectedTrackId && selectedSegment && (
        <>
          <button
            type="button"
            className={btn}
            onClick={() => onMove(-1)}
            aria-label="Move clip earlier"
          >
            <FiArrowLeft className="size-3.5" />
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => onMove(1)}
            aria-label="Move clip later"
          >
            <FiArrowRight className="size-3.5" />
          </button>
        </>
      )}

      <button
        type="button"
        className={btn}
        onClick={onSplit}
        title="Split at playhead (S)"
      >
        <FiColumns className="size-3.5" />
        Split
      </button>
      {selectedCutId ? (
        <button
          type="button"
          className={btn}
          onClick={onDelete}
          title="Restore the selected cut (Delete)"
        >
          <FiRotateCcw className="size-3.5" />
          Restore
        </button>
      ) : (
        <button
          type="button"
          className={cn(
            btn,
            canCut && "bg-danger/10 text-danger hover:bg-danger/15",
          )}
          disabled={!canCut}
          onClick={onDelete}
          title="Cut the selection (Delete)"
        >
          <FiScissors className="size-3.5" />
          Cut
        </button>
      )}

      <div className="mx-2 h-5 w-px bg-border" />

      <button
        type="button"
        className={btn}
        disabled={!canUndo}
        onClick={() => temporal.getState().undo()}
        aria-label="Undo"
        title="Undo (⌘Z)"
      >
        <FiCornerUpLeft className="size-3.5" />
      </button>
      <button
        type="button"
        className={btn}
        disabled={!canRedo}
        onClick={() => temporal.getState().redo()}
        aria-label="Redo"
        title="Redo (⇧⌘Z)"
      >
        <FiCornerUpRight className="size-3.5" />
      </button>

      <div className="ml-auto flex items-center gap-1">
        <span className="mr-2 hidden text-[11px] text-fg-subtle lg:inline">
          Drag on the tracks to select · S to split · Delete to cut
        </span>
        <button
          type="button"
          className={btn}
          onClick={() => setPxPerSec(pxPerSec / 1.5)}
          aria-label="Zoom out"
          title="Zoom out (−)"
        >
          <FiZoomOut className="size-3.5" />
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => setPxPerSec(pxPerSec * 1.5)}
          aria-label="Zoom in"
          title="Zoom in (+)"
        >
          <FiZoomIn className="size-3.5" />
        </button>
        <button
          type="button"
          className={btn}
          onClick={onToggleTimeline}
          aria-expanded={timelineOpen}
          aria-controls="editor-timeline"
          aria-label={timelineOpen ? "Collapse timeline" : "Expand timeline"}
          title={timelineOpen ? "Collapse timeline" : "Expand timeline"}
        >
          {timelineOpen ? (
            <FiChevronDown className="size-4" />
          ) : (
            <FiChevronUp className="size-4" />
          )}
        </button>
      </div>
    </div>
  );
};

export default EditorToolbar;
