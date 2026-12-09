import { useEffect, useRef } from "react";
import {
  buildCaptionCues,
  CAPTION_MAX_CHARS,
  type CaptionCue,
  cueAt,
  cutTimeMapper,
} from "@editor-shared/captions";
import { cutAt, toOutputMs } from "./cutMath";
import { sceneAt, useEditStore } from "./editorStore";
import type { CaptionSettings, Cut } from "./editorTypes";
import { type Word, useTranscriptWords } from "./transcriptStore";
import type { EditorTrack } from "./editorTypes";
import {
  ASPECT_SIZE,
  fitRect,
  layoutScene,
  unitScale,
  visibleTracks,
} from "./layoutEngine";
import { type Playback, usePlayhead } from "./usePlayback";

// The export burns captions with this exact font (core/assets/fonts), so the
// preview loads the same file instead of relying on a system font.
const CAPTION_FONT = "Openside Captions";
let captionFont: Promise<void> | null = null;
function loadCaptionFont() {
  captionFont ??= new FontFace(
    CAPTION_FONT,
    "url(/fonts/DejaVuSans-Bold.ttf)",
    { weight: "700" },
  )
    .load()
    .then((face) => {
      document.fonts.add(face);
    })
    .catch(() => undefined);
  return captionFont;
}

/** Same yellow as the export's highlight. */
const HIGHLIGHT = "#FFD60A";

/** Draw one caption like the export's ASS style does. */
function drawCaption(
  ctx: CanvasRenderingContext2D,
  cue: CaptionCue,
  outMs: number,
  settings: CaptionSettings,
  W: number,
  H: number,
  unit: number,
) {
  const fontPx = settings.size * unit;
  ctx.font = `700 ${fontPx}px "${CAPTION_FONT}", "DejaVu Sans", sans-serif`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const space = ctx.measureText(" ").width;
  const maxWidth = W - W * 0.12;

  // Wrap words into lines.
  const lines: {
    words: { text: string; width: number; index: number }[];
    width: number;
  }[] = [];
  cue.words.forEach((word, index) => {
    const width = ctx.measureText(word.text).width;
    const line = lines[lines.length - 1];
    if (line && line.width + space + width <= maxWidth) {
      line.words.push({ text: word.text, width, index });
      line.width += space + width;
    } else {
      lines.push({ words: [{ text: word.text, width, index }], width });
    }
  });

  let active = -1;
  if (settings.highlight) {
    cue.words.forEach((word, i) => {
      if (word.startMs <= outMs) active = i;
    });
  }

  const lineHeight = fontPx * 1.2;
  const block = lines.length * lineHeight;
  const margin = H * 0.08;
  const top =
    settings.position === "top"
      ? margin
      : settings.position === "middle"
        ? (H - block) / 2
        : H - margin - block;
  const box = settings.style === "box";
  const outline = Math.max(2, fontPx * 0.09);

  lines.forEach((line, li) => {
    const baseline = top + li * lineHeight + fontPx * 0.95;
    let x = (W - line.width) / 2;
    if (box) {
      const pad = fontPx * 0.28;
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.fillRect(
        x - pad,
        baseline - fontPx * 0.95 - pad * 0.4,
        line.width + pad * 2,
        lineHeight + pad * 0.8,
      );
    }
    for (const word of line.words) {
      if (!box) {
        ctx.lineJoin = "round";
        ctx.lineWidth = outline * 2;
        ctx.strokeStyle = "#000000";
        ctx.strokeText(word.text, x, baseline);
      }
      ctx.fillStyle = word.index === active ? HIGHLIGHT : "#ffffff";
      ctx.fillText(word.text, x, baseline);
      x += word.width + space;
    }
  });
}

/** Every track's media element. Invisible: the canvas shows the picture. */
const MediaPool = ({
  tracks,
  sources,
  playback,
}: {
  tracks: EditorTrack[];
  /** Per-track URL to play (the light proxy once it exists). */
  sources: Record<string, string>;
  playback: Playback;
}) => {
  const settings = useEditStore((s) => s.tracks);
  const refs = useRef(new Map<string, HTMLMediaElement>());
  // One stable callback ref per track: an inline function would detach and
  // re-attach the element every render, re-seeking it mid-playback.
  const callbacks = useRef(
    new Map<string, (el: HTMLMediaElement | null) => void>(),
  );
  const refFor = (id: string) => {
    let cb = callbacks.current.get(id);
    if (!cb) {
      cb = (el) => {
        if (el) {
          refs.current.set(id, el);
          el.volume = useEditStore.getState().tracks[id]?.volume ?? 1;
        } else {
          refs.current.delete(id);
        }
        playback.register(id)(el);
      };
      callbacks.current.set(id, cb);
    }
    return cb;
  };

  // Volume isn't an attribute; apply it whenever settings change.
  useEffect(() => {
    for (const track of tracks) {
      const el = refs.current.get(track.id);
      if (el) el.volume = settings[track.id]?.volume ?? 1;
    }
  }, [settings, tracks]);

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed left-0 top-0 -z-10 h-24 w-40 overflow-hidden opacity-0"
    >
      {tracks.map((track) => {
        const register = refFor(track.id);
        const muted = !!settings[track.id]?.muted;
        return track.hasVideo ? (
          <video
            key={track.id}
            ref={register}
            data-track={track.id}
            src={sources[track.id] ?? track.url}
            preload="auto"
            playsInline
            // A swapped-in proxy starts at 0: put it back where the clock is.
            onLoadedMetadata={() =>
              playback.seek(usePlayhead.getState().currentMs)
            }
            muted={muted}
            className="absolute inset-0 size-full"
          />
        ) : (
          <audio
            key={track.id}
            ref={register}
            src={sources[track.id] ?? track.url}
            preload="auto"
            muted={muted}
          />
        );
      })}
    </div>
  );
};

const EditorCanvas = ({
  tracks,
  sources,
  playback,
}: {
  tracks: EditorTrack[];
  sources: Record<string, string>;
  playback: Playback;
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const aspect = useEditStore((s) => s.canvas.aspect);
  const size = ASPECT_SIZE[aspect];

  useEffect(() => {
    void loadCaptionFont();
    let raf = 0;
    // Captions are rebuilt only when the words, cuts or frame shape change.
    let cueKey: { words: Word[]; cuts: Cut[]; aspect: string } | null = null;
    let cues: CaptionCue[] = [];
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // Backing store at display resolution (capped at the output size).
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const {
        canvas: design,
        scenes,
        tracks: settings,
      } = useEditStore.getState();
      const out = ASPECT_SIZE[design.aspect];
      const scale = Math.min(1, (rect.width * dpr) / out.w);
      const bw = Math.max(1, Math.round(out.w * scale));
      const bh = Math.max(1, Math.round(out.h * scale));
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);

      const ms = usePlayhead.getState().currentMs;
      const visible = visibleTracks(tracks, settings, ms);
      const tiles = layoutScene(
        sceneAt(scenes, ms),
        visible,
        design,
        out.w,
        out.h,
      );
      const unit = unitScale(out.w, out.h);
      const radius = design.radius * unit;

      ctx.fillStyle = design.background;
      ctx.fillRect(0, 0, out.w, out.h);

      for (const tile of tiles) {
        const track = tracks.find((t) => t.id === tile.trackId);
        const el = document.querySelector<HTMLVideoElement>(
          `video[data-track="${tile.trackId}"]`,
        );
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(tile.x, tile.y, tile.w, tile.h, radius);
        ctx.clip();
        if (el && el.readyState >= 2 && el.videoWidth > 0) {
          if (tile.fit === "contain") {
            ctx.fillStyle = "rgba(0,0,0,0.35)";
            ctx.fillRect(tile.x, tile.y, tile.w, tile.h);
          }
          const r = fitRect(el.videoWidth, el.videoHeight, tile);
          ctx.drawImage(el, r.sx, r.sy, r.sw, r.sh, r.dx, r.dy, r.dw, r.dh);
        } else {
          // Still loading: a quiet placeholder with the speaker's initial.
          ctx.fillStyle = "rgba(255,255,255,0.06)";
          ctx.fillRect(tile.x, tile.y, tile.w, tile.h);
          ctx.fillStyle = "rgba(255,255,255,0.35)";
          ctx.font = `600 ${Math.round(Math.min(tile.w, tile.h) * 0.18)}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(
            (track?.name ?? "?").slice(0, 1).toUpperCase(),
            tile.x + tile.w / 2,
            tile.y + tile.h / 2,
          );
        }
        ctx.restore();

        if (design.showNames && track) {
          const fontPx = Math.round(26 * unit);
          ctx.font = `500 ${fontPx}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          const label = track.name;
          const padX = 14 * unit;
          const h = fontPx + 16 * unit;
          const w = Math.min(
            tile.w - 24 * unit,
            ctx.measureText(label).width + padX * 2,
          );
          const x = tile.x + 16 * unit;
          const y = tile.y + tile.h - h - 16 * unit;
          ctx.fillStyle = "rgba(0,0,0,0.55)";
          ctx.beginPath();
          ctx.roundRect(x, y, w, h, h / 2);
          ctx.fill();
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, w - padX / 2, h);
          ctx.clip();
          ctx.fillStyle = "#ffffff";
          ctx.fillText(label, x + padX, y + h / 2);
          ctx.restore();
        }
      }

      const { captions, cuts } = useEditStore.getState();
      if (captions.enabled && !cutAt(cuts, ms)) {
        const { words } = useTranscriptWords.getState();
        if (
          !cueKey ||
          cueKey.words !== words ||
          cueKey.cuts !== cuts ||
          cueKey.aspect !== design.aspect
        ) {
          cueKey = { words, cuts, aspect: design.aspect };
          cues = buildCaptionCues(
            words,
            cutTimeMapper(cuts),
            CAPTION_MAX_CHARS[design.aspect],
          );
        }
        const outMs = toOutputMs(cuts, ms);
        const cue = cueAt(cues, outMs);
        if (cue) drawCaption(ctx, cue, outMs, captions, out.w, out.h, unit);
      }

      if (tiles.length === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.4)";
        ctx.font = `500 ${Math.round(28 * unit)}px ui-sans-serif, system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("No video here", out.w / 2, out.h / 2);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [tracks]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <MediaPool tracks={tracks} sources={sources} playback={playback} />
      {/* Largest box of the chosen aspect that fits: sized off the container. */}
      <div
        className="flex size-full items-center justify-center"
        style={{ containerType: "size" }}
      >
        <canvas
          ref={canvasRef}
          onClick={playback.toggle}
          className="rounded-lg shadow-sm ring-1 ring-border/60 cursor-pointer"
          style={{
            width: `min(100cqw, calc(100cqh * ${size.w} / ${size.h}))`,
            aspectRatio: `${size.w} / ${size.h}`,
          }}
        />
      </div>
    </div>
  );
};

export default EditorCanvas;
