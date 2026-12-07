import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  FiEye,
  FiEyeOff,
  FiLayout,
  FiMic,
  FiMicOff,
  FiMonitor,
} from "react-icons/fi";
import { cn } from "@/lib/utils";
import { clipAt, trackClips } from "@editor-shared/trackClips";
import { cutAt, formatTime, segmentAt } from "./cutMath";
import { sceneAt, useEditorView, useEditStore, usePeaks } from "./editorStore";
import type { EditorTrack, Scene } from "./editorTypes";
import { type Playback, usePlayhead } from "./usePlayback";
import { useTrackPeaks } from "./useEditorApi";

const RULER_H = 28;
const SCENES_H = 30;
const ROW_H = 56;
const MEDIA_ROW_H = 28;
const ROWS_TOP = RULER_H + SCENES_H;
const HEADER_W = 200;
const DRAG_THRESHOLD_PX = 4;
const SNAP_PX = 6;
const BOUNDARY_GRAB_PX = 5;
/** Tick spacings (s); the smallest that keeps labels this far apart wins. */
const TICK_STEPS = [
  0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600,
];
const MIN_LABEL_GAP_PX = 72;

const cssVar = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const sceneLabel = (scene: Scene, tracks: EditorTrack[]) => {
  if (scene.layout === "grid") return "Grid";
  if (scene.layout === "screen") return "Screen share";
  const who = tracks.find((t) => t.id === scene.focusId)?.name;
  return who ? `Solo · ${who}` : "Solo";
};

// ---------------------------------------------------------------------------
// Track headers (left column)
// ---------------------------------------------------------------------------

const TrackHeader = ({ track }: { track: EditorTrack }) => {
  const settings = useEditStore((s) => s.tracks[track.id]);
  const setTrack = useEditStore((s) => s.setTrack);
  const iconBtn =
    "flex size-7 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-muted hover:text-foreground cursor-pointer";

  return (
    <div
      className="flex items-center gap-2 border-b border-border/60 px-3"
      style={{ height: ROW_H }}
    >
      <div className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-[11px] font-semibold text-fg-muted">
        {track.isScreenShare ? (
          <FiMonitor className="size-3.5" />
        ) : track.avatar ? (
          <img src={track.avatar} alt="" className="size-full object-cover" />
        ) : (
          track.name.slice(0, 1).toUpperCase()
        )}
      </div>
      <span
        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
        title={track.name}
      >
        {track.name}
      </span>
      {track.hasAudio && (
        <button
          type="button"
          className={cn(
            iconBtn,
            settings?.muted && "text-danger hover:text-danger",
          )}
          onClick={() => setTrack(track.id, { muted: !settings?.muted })}
          aria-label={settings?.muted ? "Unmute track" : "Mute track"}
          title={settings?.muted ? "Unmute" : "Mute"}
        >
          {settings?.muted ? (
            <FiMicOff className="size-3.5" />
          ) : (
            <FiMic className="size-3.5" />
          )}
        </button>
      )}
      {track.hasVideo && (
        <button
          type="button"
          className={cn(
            iconBtn,
            settings?.hidden && "text-danger hover:text-danger",
          )}
          onClick={() => setTrack(track.id, { hidden: !settings?.hidden })}
          aria-label={settings?.hidden ? "Show video" : "Hide video"}
          title={settings?.hidden ? "Show video" : "Hide video"}
        >
          {settings?.hidden ? (
            <FiEyeOff className="size-3.5" />
          ) : (
            <FiEye className="size-3.5" />
          )}
        </button>
      )}
    </div>
  );
};

/** Fetches one track's waveform into the peaks store; renders nothing. */
const PeaksLoader = ({
  sessionId,
  trackId,
}: {
  sessionId: string;
  trackId: string;
}) => {
  const { data } = useTrackPeaks(sessionId, trackId);
  useEffect(() => {
    if (data) usePeaks.getState().set(trackId, data);
  }, [data, trackId]);
  return null;
};

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

type Drag =
  | { kind: "scrub" }
  | {
      kind: "rows";
      startX: number;
      startMs: number;
      moved: boolean;
      trackId?: string;
    }
  | { kind: "scene"; startX: number; ms: number; moved: boolean }
  | {
      kind: "trim";
      startMs: number;
      endMs: number;
      edge: "start" | "end";
      trackId: string | null;
      ms: number;
    }
  | {
      kind: "boundary";
      sceneId: string;
      minMs: number;
      maxMs: number;
      ms: number;
    };

const CompactTimeline = ({
  durationMs,
  playback,
}: {
  durationMs: number;
  playback: Playback;
}) => {
  const currentMs = usePlayhead((state) => state.currentMs);
  return (
    <div className="flex h-9 items-center border-t border-border bg-background px-4">
      <input
        type="range"
        aria-label="Timeline playhead"
        aria-valuetext={formatTime(currentMs)}
        min={0}
        max={durationMs}
        value={Math.round(currentMs)}
        onChange={(event) => playback.seek(event.currentTarget.valueAsNumber)}
        className="w-full cursor-pointer accent-brand"
      />
    </div>
  );
};

const EditorTimeline = ({
  sessionId,
  tracks,
  durationMs,
  playback,
  collapsed,
  onTrim,
}: {
  sessionId: string;
  tracks: EditorTrack[];
  durationMs: number;
  playback: Playback;
  collapsed: boolean;
  onTrim: (startMs: number, endMs: number, trackId?: string | null) => void;
}) => {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frame = useRef<number | null>(null);
  const drag = useRef<Drag | null>(null);
  /** Time (s) + x (px) to hold still across the next zoom change. */
  const zoomAnchor = useRef<{ sec: number; x: number } | null>(null);
  const pxPerSec = useEditorView((s) => s.pxPerSec);
  const layers = useEditStore((s) => s.layers);
  const pxPerSecRef = useRef(pxPerSec);
  const fitted = useRef(false);

  const tracksEnd = ROWS_TOP + tracks.length * ROW_H;
  const height = tracksEnd + layers.length * MEDIA_ROW_H;
  const totalWidth = Math.ceil((durationMs / 1000) * pxPerSec) + 1;

  // --- drawing -------------------------------------------------------------

  const draw = useCallback(() => {
    frame.current = null;
    const canvas = canvasRef.current;
    const scroller = scrollerRef.current;
    if (!canvas || !scroller) return;
    const width = scroller.clientWidth;
    if (!width) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.style.width = `${width}px`;
    }
    if (canvas.height !== Math.round(height * dpr)) {
      canvas.height = Math.round(height * dpr);
      canvas.style.height = `${height}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pps = pxPerSecRef.current;
    const scroll = scroller.scrollLeft;
    const xOf = (ms: number) => (ms / 1000) * pps - scroll;
    const fg = cssVar("--foreground");
    const bg = cssVar("--background");
    const muted = cssVar("--muted");
    const border = cssVar("--border");
    const brand = cssVar("--brand");
    const danger = cssVar("--danger");
    const sceneColor = {
      grid: cssVar("--info"),
      solo: brand,
      screen: cssVar("--success"),
    };

    const edit = useEditStore.getState();
    const view = useEditorView.getState();
    const peaks = usePeaks.getState().peaks;
    const d = drag.current;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    const endX = xOf(durationMs);

    // Ruler
    const step =
      TICK_STEPS.find((s) => s * pps >= MIN_LABEL_GAP_PX) ??
      TICK_STEPS[TICK_STEPS.length - 1];
    const minor = step / 5;
    ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const firstSec = Math.floor(scroll / pps / minor) * minor;
    const lastSec = Math.min(durationMs / 1000, (scroll + width) / pps);
    for (let sec = firstSec; sec <= lastSec; sec += minor) {
      const x = Math.round(sec * pps - scroll) + 0.5;
      const major = Math.abs(sec / step - Math.round(sec / step)) < 1e-6;
      ctx.fillStyle = border;
      ctx.fillRect(x, major ? RULER_H - 10 : RULER_H - 5, 1, major ? 10 : 5);
      if (major) {
        ctx.fillStyle = fg;
        ctx.globalAlpha = 0.55;
        ctx.fillText(formatTime(sec * 1000, step < 1), x + 4, RULER_H / 2 - 2);
        ctx.globalAlpha = 1;
      }
    }
    ctx.fillStyle = border;
    ctx.fillRect(0, RULER_H - 1, width, 1);

    // Scene bar
    ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
    edit.scenes.forEach((scene, i) => {
      const next = edit.scenes[i + 1];
      let start = scene.startMs;
      if (d?.kind === "boundary" && d.sceneId === scene.id) start = d.ms;
      let end = next ? next.startMs : durationMs;
      if (next && d?.kind === "boundary" && d.sceneId === next.id) end = d.ms;
      const x0 = Math.max(0, xOf(start));
      const x1 = Math.min(width, xOf(end));
      if (x1 <= x0) return;
      const selected = scene.id === view.selectedSceneId;
      const color = sceneColor[scene.layout];
      ctx.fillStyle = color;
      ctx.globalAlpha = selected ? 0.4 : 0.2;
      ctx.beginPath();
      ctx.roundRect(
        x0 + 1,
        RULER_H + 4,
        Math.max(1, x1 - x0 - 2),
        SCENES_H - 8,
        5,
      );
      ctx.fill();
      ctx.globalAlpha = 1;
      if (selected) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (x1 - x0 > 40) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 6, RULER_H, x1 - x0 - 12, SCENES_H);
        ctx.clip();
        ctx.fillStyle = fg;
        ctx.globalAlpha = 0.8;
        ctx.fillText(sceneLabel(scene, tracks), x0 + 8, RULER_H + SCENES_H / 2);
        ctx.restore();
      }
    });
    ctx.fillStyle = border;
    ctx.fillRect(0, ROWS_TOP - 1, width, 1);

    // Track rows
    tracks.forEach((track, i) => {
      const top = ROWS_TOP + i * ROW_H;
      ctx.fillStyle = border;
      ctx.globalAlpha = 0.6;
      ctx.fillRect(0, top + ROW_H - 1, width, 1);
      ctx.globalAlpha = 1;

      const settings = edit.tracks[track.id];
      for (const clip of trackClips(track, settings?.clips)) {
        const x0 = Math.max(0, xOf(clip.startMs));
        const x1 = Math.min(width, xOf(clip.startMs + clip.durationMs));
        if (x1 <= x0) continue;
        const pad = 6;
        ctx.fillStyle = muted;
        ctx.beginPath();
        ctx.roundRect(x0, top + pad, x1 - x0, ROW_H - pad * 2 - 1, 6);
        ctx.fill();

        const p = peaks[track.id];
        if (!p || p.data.length === 0) continue;
        const mid = top + ROW_H / 2;
        const maxHalf = (ROW_H - pad * 2 - 8) / 2;
        const gain = settings?.muted ? 0 : (settings?.volume ?? 1);
        ctx.fillStyle = settings?.muted ? border : fg;
        ctx.globalAlpha = settings?.muted ? 1 : 0.5;
        for (let x = Math.floor(x0); x < x1; x++) {
          const shift = (clip.sourceMs - clip.startMs) / 1000;
          const t0 = (x + scroll) / pps + shift;
          const t1 = (x + 1 + scroll) / pps + shift;
          const i0 = Math.max(0, Math.floor(t0 * p.peaksPerSecond));
          const i1 = Math.min(
            p.data.length,
            Math.max(i0 + 1, Math.ceil(t1 * p.peaksPerSecond)),
          );
          let peak = 0;
          for (let k = i0; k < i1; k++) peak = Math.max(peak, p.data[k] ?? 0);
          const h = Math.max(
            0.5,
            (peak / 255) *
              maxHalf *
              (settings?.muted ? 1 : Math.max(0.15, gain)),
          );
          ctx.fillRect(x, mid - h, 1, h * 2);
        }
        ctx.globalAlpha = 1;
      }
    });

    edit.layers.forEach((layer, i) => {
      const y = tracksEnd + i * MEDIA_ROW_H;
      const x0 = Math.max(0, xOf(layer.startMs));
      const x1 = Math.min(width, xOf(layer.endMs));
      if (x1 <= x0) return;
      ctx.fillStyle = sceneColor[layer.kind === "music" ? "solo" : "screen"];
      ctx.globalAlpha = 0.3;
      ctx.fillRect(x0, y + 4, x1 - x0, MEDIA_ROW_H - 8);
      ctx.globalAlpha = 1;
    });

    const selectedRow = view.selectedTrackId
      ? tracks.findIndex((track) => track.id === view.selectedTrackId)
      : -1;
    const selectionTop =
      selectedRow < 0 ? ROWS_TOP : ROWS_TOP + selectedRow * ROW_H;
    const selectionHeight = selectedRow < 0 ? height - selectionTop : ROW_H;
    // Selected piece
    if (view.selectedSegment) {
      const x0 = xOf(
        d?.kind === "trim" && d.edge === "start"
          ? d.ms
          : view.selectedSegment.startMs,
      );
      const x1 = xOf(
        d?.kind === "trim" && d.edge === "end"
          ? d.ms
          : view.selectedSegment.endMs,
      );
      ctx.fillStyle = brand;
      ctx.globalAlpha = 0.12;
      ctx.fillRect(x0, selectionTop, x1 - x0, selectionHeight);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = brand;
      ctx.lineWidth = 2;
      ctx.strokeRect(
        x0 + 1,
        selectionTop + 1,
        x1 - x0 - 2,
        selectionHeight - 2,
      );
      ctx.fillRect(x0, selectionTop + 8, 3, Math.max(0, selectionHeight - 16));
      ctx.fillRect(
        x1 - 3,
        selectionTop + 8,
        3,
        Math.max(0, selectionHeight - 16),
      );
    }

    // Edit points
    for (const at of edit.splits) {
      const x = Math.round(xOf(at)) + 0.5;
      if (x < -1 || x > width + 1) continue;
      ctx.fillStyle = fg;
      ctx.globalAlpha = 0.7;
      ctx.fillRect(x - 0.5, ROWS_TOP, 1, height - ROWS_TOP);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(x - 4, ROWS_TOP);
      ctx.lineTo(x + 4, ROWS_TOP);
      ctx.lineTo(x, ROWS_TOP + 5);
      ctx.closePath();
      ctx.fill();
    }

    // Cuts
    for (const cut of edit.cuts) {
      const x0 = xOf(cut.startMs);
      const x1 = xOf(cut.endMs);
      if (x1 < 0 || x0 > width) continue;
      const selected = cut.id === view.selectedCutId;
      ctx.fillStyle = danger;
      ctx.globalAlpha = selected ? 0.32 : 0.18;
      ctx.fillRect(x0, RULER_H, Math.max(1, x1 - x0), height - RULER_H);
      // Hatching reads as "removed" even where the tint is faint.
      ctx.globalAlpha = selected ? 0.5 : 0.28;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, ROWS_TOP, x1 - x0, height - ROWS_TOP);
      ctx.clip();
      ctx.lineWidth = 1;
      ctx.strokeStyle = danger;
      const start = Math.floor(x0 / 8) * 8 - height;
      for (let x = start; x < x1; x += 8) {
        ctx.beginPath();
        ctx.moveTo(x, height);
        ctx.lineTo(x + height, 0);
        ctx.stroke();
      }
      ctx.restore();
      ctx.globalAlpha = 1;
      ctx.fillStyle = danger;
      ctx.fillRect(x0, RULER_H, 1, height - RULER_H);
      ctx.fillRect(x1 - 1, RULER_H, 1, height - RULER_H);
    }

    // Range selection
    if (view.selection) {
      const x0 = xOf(view.selection.startMs);
      const x1 = xOf(view.selection.endMs);
      ctx.fillStyle = brand;
      ctx.globalAlpha = 0.2;
      ctx.fillRect(x0, selectionTop, x1 - x0, selectionHeight);
      ctx.globalAlpha = 1;
      ctx.fillRect(x0, selectionTop, 1.5, selectionHeight);
      ctx.fillRect(x1 - 1.5, selectionTop, 1.5, selectionHeight);
    }

    // Past the end of the take
    if (endX < width) {
      ctx.fillStyle = muted;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(endX, RULER_H, width - endX, height - RULER_H);
      ctx.globalAlpha = 1;
    }

    // Playhead
    const px = xOf(usePlayhead.getState().currentMs);
    if (px >= -6 && px <= width + 6) {
      ctx.fillStyle = fg;
      ctx.fillRect(Math.round(px) - 0.75, 0, 1.5, height);
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px, 8);
      ctx.closePath();
      ctx.fill();
    }
  }, [height, tracks, durationMs]);

  const invalidate = useCallback(() => {
    if (frame.current === null) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  // Redraw on any edit/view/peaks change; follow the playhead while playing.
  useEffect(() => {
    const unsubs = [
      useEditStore.subscribe(invalidate),
      useEditorView.subscribe(invalidate),
      usePeaks.subscribe(invalidate),
      usePlayhead.subscribe((s) => {
        invalidate();
        const scroller = scrollerRef.current;
        if (!s.playing || !scroller || drag.current) return;
        const x = (s.currentMs / 1000) * pxPerSecRef.current;
        const view = scroller.clientWidth;
        if (x > scroller.scrollLeft + view - 24 || x < scroller.scrollLeft) {
          scroller.scrollLeft = Math.max(0, x - 24);
        }
      }),
    ];
    const resize = new ResizeObserver(invalidate);
    if (scrollerRef.current) resize.observe(scrollerRef.current);
    // Theme switches flip the CSS variables the canvas reads.
    const theme = new MutationObserver(invalidate);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    invalidate();
    return () => {
      for (const unsub of unsubs) unsub();
      resize.disconnect();
      theme.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [invalidate]);

  // Start zoomed to fit the whole take.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (fitted.current || !scroller || durationMs <= 0) return;
    fitted.current = true;
    useEditorView
      .getState()
      .setPxPerSec((scroller.clientWidth - 16) / (durationMs / 1000));
  }, [durationMs]);

  // Keep the anchor still when zoom changes (cursor for wheel, else playhead).
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const prev = pxPerSecRef.current;
    pxPerSecRef.current = pxPerSec;
    if (!scroller || prev === pxPerSec) return;
    let anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!anchor) {
      const playSec = usePlayhead.getState().currentMs / 1000;
      const playX = playSec * prev - scroller.scrollLeft;
      anchor =
        playX >= 0 && playX <= scroller.clientWidth
          ? { sec: playSec, x: playX }
          : { sec: scroller.scrollLeft / prev, x: 0 };
    }
    scroller.scrollLeft = Math.max(0, anchor.sec * pxPerSec - anchor.x);
    invalidate();
  }, [pxPerSec, invalidate]);

  // --- interaction ---------------------------------------------------------

  const msAt = (clientX: number) => {
    const canvas = canvasRef.current;
    const scroller = scrollerRef.current;
    if (!canvas || !scroller) return 0;
    const x = clientX - canvas.getBoundingClientRect().left;
    const ms = ((x + scroller.scrollLeft) / pxPerSecRef.current) * 1000;
    return Math.max(0, Math.min(durationMs, ms));
  };

  /** Pull `ms` onto a nearby edit point, cut edge, scene edge or the playhead. */
  const snap = (ms: number) => {
    const { splits, cuts, scenes } = useEditStore.getState();
    const targets = [
      0,
      durationMs,
      usePlayhead.getState().currentMs,
      ...splits,
      ...cuts.flatMap((c) => [c.startMs, c.endMs]),
      ...scenes.map((s) => s.startMs),
    ];
    const tolerance = (SNAP_PX / pxPerSecRef.current) * 1000;
    let best = ms;
    let bestDist = tolerance;
    for (const t of targets) {
      const dist = Math.abs(t - ms);
      if (dist < bestDist) {
        best = t;
        bestDist = dist;
      }
    }
    return best;
  };

  /** A scene boundary (not the first) within grab distance of `ms`. */
  const boundaryNear = (ms: number) => {
    const { scenes } = useEditStore.getState();
    const tolerance = (BOUNDARY_GRAB_PX / pxPerSecRef.current) * 1000;
    const index = scenes.findIndex(
      (s, i) => i > 0 && Math.abs(s.startMs - ms) <= tolerance,
    );
    if (index <= 0) return null;
    const scene = scenes[index];
    if (!scene) return null;
    return {
      sceneId: scene.id,
      minMs: (scenes[index - 1]?.startMs ?? 0) + 200,
      maxMs: (scenes[index + 1]?.startMs ?? durationMs) - 200,
    };
  };

  const trimEdgeNear = (ms: number, y: number) => {
    if (y < ROWS_TOP) return null;
    const { selectedSegment, selectedTrackId } = useEditorView.getState();
    const row = tracks[Math.floor((y - ROWS_TOP) / ROW_H)];
    if (
      !selectedSegment ||
      !row ||
      (selectedTrackId && row.id !== selectedTrackId)
    )
      return null;
    const tolerance = (BOUNDARY_GRAB_PX / pxPerSecRef.current) * 1000;
    const startDistance = Math.abs(selectedSegment.startMs - ms);
    const endDistance = Math.abs(selectedSegment.endMs - ms);
    if (Math.min(startDistance, endDistance) > tolerance) return null;
    const edge =
      startDistance <= endDistance ? ("start" as const) : ("end" as const);
    return {
      kind: "trim" as const,
      ...selectedSegment,
      edge,
      trackId: selectedTrackId,
      ms: edge === "start" ? selectedSegment.startMs : selectedSegment.endMs,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const ms = msAt(e.clientX);
    const trim = trimEdgeNear(ms, y);
    if (trim) {
      drag.current = trim;
    } else if (y < RULER_H) {
      drag.current = { kind: "scrub" };
      useEditorView.getState().clearSelection();
      playback.seek(ms);
    } else if (y < ROWS_TOP) {
      const boundary = boundaryNear(ms);
      drag.current = boundary
        ? { kind: "boundary", ...boundary, ms }
        : { kind: "scene", startX: e.clientX, ms, moved: false };
    } else if (y >= tracksEnd) {
      drag.current = { kind: "scrub" };
      playback.seek(ms);
      useEditorView.getState().setPanel("media");
    } else {
      const track = useEditorView.getState().independent
        ? tracks[Math.floor((y - ROWS_TOP) / ROW_H)]
        : undefined;
      drag.current = {
        kind: "rows",
        startX: e.clientX,
        startMs: snap(ms),
        moved: false,
        trackId: track?.id,
      };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const canvas = e.currentTarget;
    if (!d) {
      // Resize cursor over a draggable scene edge.
      const y = e.clientY - canvas.getBoundingClientRect().top;
      const overEdge =
        (y >= RULER_H && y < ROWS_TOP && boundaryNear(msAt(e.clientX))) ||
        trimEdgeNear(msAt(e.clientX), y);
      canvas.style.cursor = overEdge
        ? "col-resize"
        : y < ROWS_TOP
          ? "pointer"
          : "text";
      return;
    }
    const ms = msAt(e.clientX);
    if (d.kind === "trim") {
      const minimum = Math.min(50, d.endMs - d.startMs);
      d.ms =
        d.edge === "start"
          ? Math.min(d.endMs - minimum, Math.max(d.startMs, snap(ms)))
          : Math.min(d.endMs, Math.max(d.startMs + minimum, snap(ms)));
      invalidate();
      return;
    }
    if (d.kind === "scrub") {
      playback.seek(ms);
      return;
    }
    if (d.kind === "boundary") {
      d.ms = Math.max(d.minMs, Math.min(d.maxMs, snap(ms)));
      invalidate();
      return;
    }
    if (d.kind === "scene") return;
    if (!d.moved && Math.abs(e.clientX - d.startX) < DRAG_THRESHOLD_PX) return;
    d.moved = true;
    const end = snap(ms);
    useEditorView.getState().setSelection(
      {
        startMs: Math.min(d.startMs, end),
        endMs: Math.max(d.startMs, end),
      },
      d.trackId,
    );
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const view = useEditorView.getState();
    const edit = useEditStore.getState();
    if (d.kind === "trim") {
      const a = d.edge === "start" ? d.startMs : d.ms;
      const b = d.edge === "start" ? d.ms : d.endMs;
      if (b > a) onTrim(a, b, d.trackId);
      view.clearSelection();
      invalidate();
      return;
    }
    if (d.kind === "boundary") {
      // One history step for the whole drag.
      edit.setScenes(
        edit.scenes.map((s) =>
          s.id === d.sceneId ? { ...s, startMs: Math.round(d.ms) } : s,
        ),
      );
      return;
    }
    if (d.kind === "scene") {
      const scene = sceneAt(edit.scenes, d.ms);
      if (scene) view.setSelectedScene(scene.id);
      playback.seek(d.ms);
      return;
    }
    if (d.kind !== "rows" || d.moved) return;
    // A click, not a drag: pick the cut under it, else the piece around it.
    const ms = msAt(e.clientX);
    const cut = cutAt(edit.cuts, ms);
    if (cut) view.setSelectedCut(cut.id);
    else if (d.trackId) {
      const track = tracks.find((item) => item.id === d.trackId);
      const clip =
        track && clipAt(trackClips(track, edit.tracks[track.id]?.clips), ms);
      view.setSelectedSegment(
        clip
          ? { startMs: clip.startMs, endMs: clip.startMs + clip.durationMs }
          : null,
        d.trackId,
      );
    } else
      view.setSelectedSegment(
        segmentAt(edit.cuts, edit.splits, durationMs, ms),
      );
    playback.seek(ms);
  };

  // Wheel: ctrl/⌘ (and trackpad pinch) zooms at the cursor, else scrolls.
  useEffect(() => {
    const canvas = canvasRef.current;
    const scroller = scrollerRef.current;
    if (!canvas || !scroller) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const x = e.clientX - canvas.getBoundingClientRect().left;
        zoomAnchor.current = {
          sec: (x + scroller.scrollLeft) / pxPerSecRef.current,
          x,
        };
        const view = useEditorView.getState();
        view.setPxPerSec(view.pxPerSec * Math.exp(-e.deltaY * 0.01));
      } else {
        scroller.scrollLeft +=
          Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div id="editor-timeline" className="min-h-0 shrink-0">
      {tracks.map((track) => (
        <PeaksLoader key={track.id} sessionId={sessionId} trackId={track.id} />
      ))}
      {collapsed && (
        <CompactTimeline durationMs={durationMs} playback={playback} />
      )}
      <div
        hidden={collapsed}
        className="max-h-[40vh] overflow-x-hidden overflow-y-auto border-t border-border bg-background not-hidden:flex"
      >
        <div
          className="shrink-0 border-r border-border bg-primary"
          style={{ width: HEADER_W }}
        >
          <div className="border-b border-border" style={{ height: RULER_H }} />
          <div
            className="flex items-center gap-2 border-b border-border px-3 text-[11px] font-medium text-fg-subtle"
            style={{ height: SCENES_H }}
          >
            <FiLayout className="size-3.5" />
            Scenes
          </div>
          {tracks.map((track) => (
            <TrackHeader key={track.id} track={track} />
          ))}
          {layers.map((layer) => (
            <div
              key={layer.id}
              style={{ height: MEDIA_ROW_H }}
              className="truncate border-b border-border px-3 py-1 text-xs text-fg-subtle"
            >
              {layer.kind === "text" ? layer.text : layer.name}
            </div>
          ))}
        </div>
        <div
          className="relative min-w-0 flex-1"
          style={{ height: height + 12 }}
        >
          <div
            ref={scrollerRef}
            onScroll={invalidate}
            className="absolute inset-0 overflow-x-auto overflow-y-hidden"
          >
            <div style={{ width: totalWidth, height: 1 }} />
          </div>
          <canvas
            ref={canvasRef}
            aria-label="Editing timeline"
            className="absolute left-0 top-0 touch-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              drag.current = null;
              invalidate();
            }}
          />
        </div>
      </div>
    </div>
  );
};

export default EditorTimeline;
