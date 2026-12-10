import type { ReactNode } from "react";
import {
  FiDroplet,
  FiEye,
  FiEyeOff,
  FiGrid,
  FiImage,
  FiLayout,
  FiMic,
  FiMicOff,
  FiMonitor,
  FiCopy,
  FiFileText,
  FiPlay,
  FiScissors,
  FiType,
  FiTrash2,
  FiUser,
  FiUsers,
  FiX,
  FiZap,
} from "react-icons/fi";
import { useStore } from "zustand";
import { buildTranscriptInsights } from "@editor-shared/transcriptInsights";
import { DEFAULT_CAPTION_HIGHLIGHT } from "@editor-shared/types";
import Switch from "@/components/shared/ui/switch";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import BrandPresets from "./BrandPresets";
import MediaPanel from "./MediaPanel";
import { findFillerCuts, findPauses, smartScenes } from "./autoEdit";
import { cutAt, formatTime, keptDuration } from "./cutMath";
import {
  beginGesture,
  endGesture,
  type PanelId,
  sceneAt,
  useEditorView,
  useEditStore,
  usePeaks,
} from "./editorStore";
import type {
  AspectRatio,
  CaptionPosition,
  CaptionStyle,
  EditorTrack,
  SceneLayout,
} from "./editorTypes";
import { sceneLabel } from "./EditorTimeline";
import { type TranscriptState, useTranscriptWords } from "./transcriptStore";
import { usePlayhead } from "./usePlayback";
import { useMemo, useState } from "react";

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

const Section = ({
  title,
  children,
  hint,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) => (
  <section className="space-y-2.5 border-b border-border/60 px-4 py-4 last:border-0">
    <div className="space-y-0.5">
      <h3 className="text-xs font-semibold text-foreground">{title}</h3>
      {hint && (
        <p className="text-[11px] leading-snug text-fg-subtle">{hint}</p>
      )}
    </div>
    {children}
  </section>
);

const Choice = ({
  active,
  disabled,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={cn(
      "flex flex-col items-center gap-1.5 rounded-lg border px-2 py-2.5 text-[11px] font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40",
      active
        ? "border-foreground bg-muted text-foreground"
        : "border-border text-fg-muted hover:bg-muted hover:text-foreground",
    )}
  >
    {icon}
    {label}
  </button>
);

/** A range input whose whole drag is one undo step. */
const Slider = ({
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  label,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  label: string;
}) => (
  <label className="flex items-center gap-3">
    <span className="w-16 shrink-0 text-[11px] text-fg-muted">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onPointerDown={beginGesture}
      onPointerUp={endGesture}
      onKeyUp={endGesture}
      onBlur={endGesture}
      onChange={(e) => onChange(Number(e.target.value))}
      className="h-1 min-w-0 flex-1 cursor-pointer accent-foreground"
    />
    <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums text-fg-subtle">
      {format ? format(value) : value}
    </span>
  </label>
);

const primaryBtn =
  "flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-85 disabled:pointer-events-none disabled:opacity-40 cursor-pointer";
const quietBtn =
  "flex h-8 items-center justify-center gap-1.5 rounded-lg bg-muted px-3 text-xs font-medium text-foreground transition-opacity hover:opacity-80 disabled:pointer-events-none disabled:opacity-40 cursor-pointer";

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

const LayoutPanel = ({ tracks }: { tracks: EditorTrack[] }) => {
  const scenes = useEditStore((s) => s.scenes);
  const durationMs = useEditStore((s) => s.durationMs);
  const selectedSceneId = useEditorView((s) => s.selectedSceneId);
  // The selected scene, else whichever one the playhead is in.
  const playheadSceneId = usePlayhead((s) => sceneAt(scenes, s.currentMs)?.id);
  const scene =
    scenes.find((s) => s.id === selectedSceneId) ??
    scenes.find((s) => s.id === playheadSceneId);
  const { setScene, splitScene, applyLayoutToAll, removeScene } =
    useEditStore.getState();
  if (!scene) return null;

  const index = scenes.indexOf(scene);
  const endMs = scenes[index + 1]?.startMs ?? durationMs;
  const cams = tracks.filter((t) => t.hasVideo && !t.isScreenShare);
  const screens = tracks.filter((t) => t.hasVideo && t.isScreenShare);
  const pick = (layout: SceneLayout) => {
    const focusId =
      layout === "solo"
        ? scene.focusId && cams.some((t) => t.id === scene.focusId)
          ? scene.focusId
          : cams[0]?.id
        : layout === "screen"
          ? screens[0]?.id
          : undefined;
    setScene(scene.id, { layout, focusId });
  };

  return (
    <>
      <Section
        title={`Scene ${index + 1} of ${scenes.length}`}
        hint={`${formatTime(scene.startMs, false)} – ${formatTime(endMs, false)} · ${sceneLabel(scene, tracks)}`}
      >
        <div className="grid grid-cols-3 gap-2">
          <Choice
            active={scene.layout === "grid"}
            onClick={() => pick("grid")}
            icon={<FiGrid className="size-4" />}
            label="Grid"
          />
          <Choice
            active={scene.layout === "solo"}
            disabled={cams.length === 0}
            onClick={() => pick("solo")}
            icon={<FiUser className="size-4" />}
            label="Solo"
          />
          <Choice
            active={scene.layout === "screen"}
            disabled={screens.length === 0}
            onClick={() => pick("screen")}
            icon={<FiMonitor className="size-4" />}
            label="Screen"
          />
        </div>
      </Section>

      {scene.layout === "solo" && (
        <Section title="On screen">
          <div className="flex flex-col gap-1">
            {cams.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setScene(scene.id, { focusId: t.id })}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-xs transition-colors cursor-pointer",
                  scene.focusId === t.id
                    ? "bg-muted font-medium text-foreground"
                    : "text-fg-muted hover:bg-muted hover:text-foreground",
                )}
              >
                <FiUser className="size-3.5 shrink-0" />
                <span className="truncate">{t.name}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {scene.layout === "screen" && screens.length > 1 && (
        <Section title="Screen share">
          <div className="flex flex-col gap-1">
            {screens.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setScene(scene.id, { focusId: t.id })}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-xs transition-colors cursor-pointer",
                  (scene.focusId ?? screens[0]?.id) === t.id
                    ? "bg-muted font-medium text-foreground"
                    : "text-fg-muted hover:bg-muted hover:text-foreground",
                )}
              >
                <FiMonitor className="size-3.5 shrink-0" />
                <span className="truncate">{t.name}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      <Section
        title="Scenes"
        hint="Each scene keeps its own layout. Click the scene bar on the timeline to pick one."
      >
        <div className="flex flex-col gap-2">
          <button
            type="button"
            className={quietBtn}
            onClick={() => splitScene(usePlayhead.getState().currentMs)}
          >
            <FiScissors className="size-3.5" />
            New scene at playhead
          </button>
          <button
            type="button"
            className={quietBtn}
            disabled={scenes.length < 2}
            onClick={() => applyLayoutToAll(scene)}
          >
            <FiLayout className="size-3.5" />
            Use this layout everywhere
          </button>
          {index > 0 && (
            <button
              type="button"
              className={cn(quietBtn, "bg-danger/10 text-danger")}
              onClick={() => {
                removeScene(scene.id);
                useEditorView.getState().setSelectedScene(null);
              }}
            >
              <FiTrash2 className="size-3.5" />
              Merge into previous scene
            </button>
          )}
        </div>
      </Section>
    </>
  );
};

// ---------------------------------------------------------------------------
// Design
// ---------------------------------------------------------------------------

const BACKGROUNDS = [
  "#0a0a0b",
  "#1f1f23",
  "#f4f4f5",
  "#0041aa",
  "#14532d",
  "#7c2d12",
  "#581c87",
];

const ASPECTS: { id: AspectRatio; label: string; hint: string }[] = [
  { id: "16:9", label: "16:9", hint: "YouTube" },
  { id: "1:1", label: "1:1", hint: "Feed" },
  { id: "9:16", label: "9:16", hint: "Shorts" },
];

const DesignPanel = ({ sessionId }: { sessionId: string }) => {
  const canvas = useEditStore((s) => s.canvas);
  const setCanvas = useEditStore((s) => s.setCanvas);
  return (
    <>
      <Section title="Brand presets">
        <BrandPresets sessionId={sessionId} />
      </Section>
      <Section title="Aspect ratio">
        <div className="grid grid-cols-3 gap-2">
          {ASPECTS.map((a) => (
            <Choice
              key={a.id}
              active={canvas.aspect === a.id}
              onClick={() => setCanvas({ aspect: a.id })}
              icon={
                <span
                  className="block rounded-[3px] border-[1.5px] border-current"
                  style={{
                    width: a.id === "9:16" ? 10 : a.id === "1:1" ? 14 : 20,
                    height: a.id === "16:9" ? 11 : a.id === "1:1" ? 14 : 18,
                  }}
                />
              }
              label={`${a.label} · ${a.hint}`}
            />
          ))}
        </div>
      </Section>
      <Section title="Background">
        <div className="flex flex-wrap items-center gap-2">
          {BACKGROUNDS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Background ${color}`}
              onClick={() => setCanvas({ background: color })}
              className={cn(
                "size-7 rounded-full ring-1 ring-border transition-transform hover:scale-105 cursor-pointer",
                canvas.background === color &&
                  "ring-2 ring-foreground ring-offset-2 ring-offset-background",
              )}
              style={{ background: color }}
            />
          ))}
          <label
            className="relative flex size-7 cursor-pointer items-center justify-center overflow-hidden rounded-full bg-muted text-fg-muted ring-1 ring-border"
            title="Custom colour"
          >
            <FiDroplet className="size-3.5" />
            <input
              type="color"
              value={canvas.background}
              onPointerDown={beginGesture}
              onChange={(e) => setCanvas({ background: e.target.value })}
              onBlur={endGesture}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </label>
        </div>
      </Section>
      <Section title="Frame">
        <div className="space-y-3">
          <Slider
            label="Corners"
            value={canvas.radius}
            min={0}
            max={64}
            onChange={(radius) => setCanvas({ radius })}
          />
          <Slider
            label="Spacing"
            value={canvas.spacing}
            min={0}
            max={64}
            onChange={(spacing) => setCanvas({ spacing })}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-fg-muted">Show names</span>
            <Switch
              label="Show names"
              checked={canvas.showNames}
              onChange={(showNames) => setCanvas({ showNames })}
            />
          </div>
        </div>
      </Section>
    </>
  );
};

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

const TracksPanel = ({ tracks }: { tracks: EditorTrack[] }) => {
  const settings = useEditStore((s) => s.tracks);
  const setTrack = useEditStore((s) => s.setTrack);
  return (
    <>
      {tracks.map((track) => {
        const s = settings[track.id];
        return (
          <Section key={track.id} title={track.name}>
            {track.hasAudio && (
              <Slider
                label="Volume"
                value={Math.round((s?.volume ?? 1) * 100)}
                min={0}
                max={100}
                format={(v) => `${v}%`}
                onChange={(v) => setTrack(track.id, { volume: v / 100 })}
              />
            )}
            <div className="flex gap-2">
              {track.hasAudio && (
                <button
                  type="button"
                  className={cn(
                    quietBtn,
                    "flex-1",
                    s?.muted && "bg-danger/10 text-danger",
                  )}
                  onClick={() => setTrack(track.id, { muted: !s?.muted })}
                >
                  {s?.muted ? (
                    <FiMicOff className="size-3.5" />
                  ) : (
                    <FiMic className="size-3.5" />
                  )}
                  {s?.muted ? "Muted" : "Mute"}
                </button>
              )}
              {track.hasVideo && (
                <button
                  type="button"
                  className={cn(
                    quietBtn,
                    "flex-1",
                    s?.hidden && "bg-danger/10 text-danger",
                  )}
                  onClick={() => setTrack(track.id, { hidden: !s?.hidden })}
                >
                  {s?.hidden ? (
                    <FiEyeOff className="size-3.5" />
                  ) : (
                    <FiEye className="size-3.5" />
                  )}
                  {s?.hidden ? "Hidden" : "Hide video"}
                </button>
              )}
            </div>
          </Section>
        );
      })}
    </>
  );
};

// ---------------------------------------------------------------------------
// Transcript-powered tools
// ---------------------------------------------------------------------------

/** Shown where a tool needs the transcript that doesn't exist yet. */
const NeedsTranscript = ({ transcript }: { transcript: TranscriptState }) => (
  <div className="space-y-2 rounded-lg bg-muted px-3 py-2.5">
    <p className="text-[11px] leading-snug text-fg-muted">
      {transcript.status === "working"
        ? `Transcribing… ${transcript.progress.done}/${transcript.progress.total} speakers done.`
        : "This needs the transcript."}
    </p>
    {transcript.status !== "working" && transcript.status !== "loading" && (
      <button type="button" className={quietBtn} onClick={transcript.start}>
        <FiFileText className="size-3.5" />
        Transcribe
      </button>
    )}
  </div>
);

const CAPTION_STYLES: { id: CaptionStyle; label: string }[] = [
  { id: "outline", label: "Outline" },
  { id: "box", label: "Box" },
];
const CAPTION_POSITIONS: { id: CaptionPosition; label: string }[] = [
  { id: "top", label: "Top" },
  { id: "middle", label: "Middle" },
  { id: "bottom", label: "Bottom" },
];

const CaptionsPanel = ({ transcript }: { transcript: TranscriptState }) => {
  const captions = useEditStore((s) => s.captions);
  const setCaptions = useEditStore((s) => s.setCaptions);
  const ready = transcript.status === "ready";
  return (
    <>
      <Section
        title="Captions"
        hint="Made from the transcript, burned into the export. Cut and filler words never show."
      >
        {!ready ? (
          <NeedsTranscript transcript={transcript} />
        ) : (
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-fg-muted">Show captions</span>
            <Switch
              label="Show captions"
              checked={captions.enabled}
              onChange={(enabled) => setCaptions({ enabled })}
            />
          </div>
        )}
      </Section>
      {ready && captions.enabled && (
        <>
          <Section title="Style">
            <div className="grid grid-cols-2 gap-2">
              {CAPTION_STYLES.map((style) => (
                <Choice
                  key={style.id}
                  active={captions.style === style.id}
                  onClick={() => setCaptions({ style: style.id })}
                  icon={
                    <span
                      className={cn(
                        "rounded px-1.5 text-[11px] font-bold",
                        style.id === "box"
                          ? "bg-black/70 text-white"
                          : "text-foreground [text-shadow:0_0_2px_var(--background),0_0_2px_var(--background)]",
                      )}
                    >
                      Aa
                    </span>
                  }
                  label={style.label}
                />
              ))}
            </div>
          </Section>
          <Section title="Position">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
              {CAPTION_POSITIONS.map((position) => (
                <button
                  key={position.id}
                  type="button"
                  onClick={() => setCaptions({ position: position.id })}
                  className={cn(
                    "h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer",
                    captions.position === position.id
                      ? "bg-background text-foreground shadow-xs"
                      : "text-fg-muted hover:text-foreground",
                  )}
                >
                  {position.label}
                </button>
              ))}
            </div>
          </Section>
          <Section title="Text">
            <div className="space-y-3">
              <Slider
                label="Size"
                value={captions.size}
                min={28}
                max={110}
                onChange={(size) => setCaptions({ size })}
              />
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-fg-muted">
                  Highlight the spoken word
                </span>
                <Switch
                  label="Highlight the spoken word"
                  checked={captions.highlight}
                  onChange={(highlight) => setCaptions({ highlight })}
                />
              </div>
              {captions.highlight && (
                <label className="flex items-center justify-between text-[11px] text-fg-muted">
                  <span>Highlight color</span>
                  <input
                    type="color"
                    value={captions.highlightColor ?? DEFAULT_CAPTION_HIGHLIGHT}
                    onChange={(event) => setCaptions({ highlightColor: event.target.value })}
                    className="h-7 w-10 cursor-pointer rounded border border-border bg-muted p-1"
                  />
                </label>
              )}
            </div>
          </Section>
        </>
      )}
    </>
  );
};

/** "Remove filler words" (AI tools). */
const FillerWords = ({ transcript }: { transcript: TranscriptState }) => {
  const words = useTranscriptWords((s) => s.words);
  const cuts = useEditStore((s) => s.cuts);
  const ranges =
    transcript.status === "ready"
      ? findFillerCuts(words, (ms) => !!cutAt(cuts, ms))
      : [];
  const remove = () => {
    if (ranges.length === 0) return;
    useEditStore.getState().cutRanges(ranges);
    toast.success(
      `Removed ${ranges.length} filler word${ranges.length === 1 ? "" : "s"}.`,
    );
  };
  return (
    <Section
      title="Remove filler words"
      hint="Cuts every “um” and “uh” the transcript caught (best in English). Undo brings them back."
    >
      {transcript.status !== "ready" ? (
        <NeedsTranscript transcript={transcript} />
      ) : (
        <button
          type="button"
          className={primaryBtn}
          disabled={ranges.length === 0}
          onClick={remove}
        >
          <FiScissors className="size-3.5" />
          {ranges.length === 0
            ? "No filler words left"
            : `Remove ${ranges.length} filler word${ranges.length === 1 ? "" : "s"}`}
        </button>
      )}
    </Section>
  );
};

// ---------------------------------------------------------------------------
// AI tools
// ---------------------------------------------------------------------------

const FREQUENCIES = [
  { id: "low", label: "Low", minSceneMs: 8000 },
  { id: "medium", label: "Medium", minSceneMs: 4000 },
  { id: "high", label: "High", minSceneMs: 2000 },
] as const;

const AiPanel = ({
  tracks,
  transcript,
  onCreateClip,
  onSeek,
}: {
  tracks: EditorTrack[];
  transcript: TranscriptState;
  onCreateClip: (
    name: string,
    range: { startMs: number; endMs: number },
  ) => Promise<void>;
  onSeek: (ms: number) => void;
}) => {
  const peaks = usePeaks((s) => s.peaks);
  const [minPauseMs, setMinPauseMs] = useState(1000);
  const [frequency, setFrequency] =
    useState<(typeof FREQUENCIES)[number]["id"]>("medium");
  const withAudio = tracks.filter((t) => t.hasAudio);
  const loaded = withAudio.filter((t) => peaks[t.id]).length;
  const ready = withAudio.length > 0 && loaded === withAudio.length;
  const cams = tracks.filter((t) => t.hasVideo && !t.isScreenShare);
  const denoise = useEditStore((state) => state.denoise);
  const setDenoise = useEditStore((state) => state.setDenoise);

  const removePauses = () => {
    const edit = useEditStore.getState();
    const before = keptDuration(edit.cuts, edit.durationMs);
    const pauses = findPauses(
      tracks,
      peaks,
      edit.tracks,
      edit.durationMs,
      minPauseMs,
    );
    if (pauses.length === 0) {
      toast.success("No pauses that long - nothing to remove.");
      return;
    }
    edit.cutRanges(pauses);
    const after = keptDuration(useEditStore.getState().cuts, edit.durationMs);
    toast.success(
      `Removed ${pauses.length} pause${pauses.length === 1 ? "" : "s"} (${formatTime(before - after, false)} shorter).`,
    );
  };

  const applySmartLayouts = () => {
    const edit = useEditStore.getState();
    const minSceneMs =
      FREQUENCIES.find((f) => f.id === frequency)?.minSceneMs ?? 4000;
    const scenes = smartScenes(
      tracks,
      peaks,
      edit.tracks,
      edit.durationMs,
      minSceneMs,
    );
    if (!scenes) {
      toast.error("Smart layouts need at least two speakers on camera.");
      return;
    }
    edit.setScenes(scenes);
    useEditorView.getState().setSelectedScene(null);
    toast.success(`Created ${scenes.length} scenes that follow the speaker.`);
  };

  return (
    <>
      {!ready && withAudio.length > 0 && (
        <div className="mx-4 mt-4 rounded-lg bg-muted px-3 py-2 text-[11px] text-fg-muted">
          Reading the audio… {loaded}/{withAudio.length} tracks ready.
        </div>
      )}
      <FillerWords transcript={transcript} />
      <Section
        title="Remove pauses"
        hint="Cuts every stretch where nobody is talking. Undo brings them back."
      >
        <Slider
          label="Longer than"
          value={minPauseMs}
          min={500}
          max={4000}
          step={250}
          format={(v) => `${(v / 1000).toFixed(v % 1000 ? 2 : 0)}s`}
          onChange={setMinPauseMs}
        />
        <button
          type="button"
          className={primaryBtn}
          disabled={!ready}
          onClick={removePauses}
        >
          <FiScissors className="size-3.5" />
          Remove pauses
        </button>
      </Section>
      <Section
        title="Smart layouts"
        hint="Switches scenes to whoever is talking, back to the group when several people talk. Replaces your current scenes."
      >
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
          {FREQUENCIES.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFrequency(f.id)}
              className={cn(
                "h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer",
                frequency === f.id
                  ? "bg-background text-foreground shadow-xs"
                  : "text-fg-muted hover:text-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={primaryBtn}
          disabled={!ready || cams.length < 2}
          onClick={applySmartLayouts}
        >
          <FiUsers className="size-3.5" />
          {cams.length < 2
            ? "Needs two speakers on camera"
            : "Apply smart layouts"}
        </button>
      </Section>
      <Section
        title="Audio cleanup"
        hint="Reduce steady background noise on recording tracks in the exported video."
      >
        <label className="flex items-center justify-between gap-2 text-xs text-foreground">
          Reduce background noise
          <input
            type="checkbox"
            checked={denoise}
            onChange={(event) => setDenoise(event.currentTarget.checked)}
            className="size-4 accent-brand"
          />
        </label>
      </Section>
      <TranscriptInsights
        transcript={transcript}
        onCreateClip={onCreateClip}
        onSeek={onSeek}
      />
    </>
  );
};

function TranscriptInsights({
  transcript,
  onCreateClip,
  onSeek,
}: {
  transcript: TranscriptState;
  onCreateClip: (
    name: string,
    range: { startMs: number; endMs: number },
  ) => Promise<void>;
  onSeek: (ms: number) => void;
}) {
  const words = useTranscriptWords((state) => state.words);
  const cuts = useEditStore((state) => state.cuts);
  const durationMs = useEditStore((state) => state.durationMs);
  const settings = useEditStore((state) => state.tracks);
  const [creating, setCreating] = useState(false);
  const { chapters, highlights, showNotes } = useMemo(
    () =>
      buildTranscriptInsights(
        words.filter(
          (word) =>
            !settings[word.trackId]?.muted &&
            (settings[word.trackId]?.volume ?? 1) > 0,
        ),
        cuts,
        durationMs,
      ),
    [words, cuts, durationMs, settings],
  );
  const copyShowNotes = async () => {
    try {
      await navigator.clipboard.writeText(showNotes);
      toast.success("Show notes copied.");
    } catch {
      toast.error("Could not copy the show notes. You can select them below.");
    }
  };

  if (transcript.status !== "ready") {
    return (
      <Section title="Chapters, show notes, and highlights">
        <NeedsTranscript transcript={transcript} />
      </Section>
    );
  }

  if (chapters.length === 0) {
    return (
      <Section title="Chapters, show notes, and highlights">
        <p className="text-xs text-fg-subtle">
          No spoken passages remain in this edit.
        </p>
      </Section>
    );
  }

  return (
    <>
      <Section title="Chapters" hint="Timestamps reflect the edited video.">
        <ul className="divide-y divide-border">
          {chapters.map((chapter) => (
            <li key={chapter.startMs}>
              <button
                type="button"
                onClick={() => onSeek(chapter.startMs)}
                className="flex w-full cursor-pointer items-start gap-2 rounded px-1 py-2 text-left text-xs leading-relaxed hover:bg-muted"
              >
                <span className="shrink-0 font-mono tabular-nums text-fg-subtle">
                  {formatTime(chapter.outputMs, false)}
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {chapter.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Show notes">
        <p className="max-h-48 select-text overflow-auto whitespace-pre-line rounded-md border border-border px-2.5 py-2 text-xs leading-relaxed text-fg-muted [overflow-wrap:anywhere]">
          {showNotes}
        </p>
        <button type="button" onClick={copyShowNotes} className={quietBtn}>
          <FiCopy className="size-3.5" aria-hidden="true" /> Copy show notes
        </button>
      </Section>
      <Section
        title="Suggested highlights"
        hint="Jump to a passage or turn it into a separate clip."
      >
        {highlights.length === 0 ? (
          <p className="text-xs text-fg-subtle">
            No complete passages found in this edit.
          </p>
        ) : (
          highlights.map((highlight) => (
            <div
              key={highlight.startMs}
              className="space-y-2 rounded-md border border-border p-2"
            >
              <button
                type="button"
                onClick={() => onSeek(highlight.startMs)}
                className="flex w-full cursor-pointer items-center gap-2 rounded text-left text-xs hover:bg-muted"
                aria-label={`Jump to highlight at ${formatTime(highlight.outputMs, false)}. ${highlight.name}`}
              >
                <FiPlay className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="font-mono tabular-nums text-fg-subtle">
                  {formatTime(highlight.outputMs, false)} ·{" "}
                  {formatTime(highlight.endMs - highlight.startMs, false)} long
                </span>
              </button>
              <p className="text-xs leading-relaxed text-fg-muted [overflow-wrap:anywhere]">
                {highlight.excerpt}
              </p>
              <button
                type="button"
                className={quietBtn}
                disabled={creating}
                onClick={async () => {
                  setCreating(true);
                  try {
                    await onCreateClip(highlight.name, {
                      startMs: highlight.startMs,
                      endMs: highlight.endMs,
                    });
                  } catch {
                    toast.error("Could not create the highlight clip.");
                  } finally {
                    setCreating(false);
                  }
                }}
              >
                Create highlight clip
              </button>
            </div>
          ))
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Rail + panel
// ---------------------------------------------------------------------------

const PANELS: { id: PanelId; label: string; icon: ReactNode }[] = [
  { id: "layout", label: "Layout", icon: <FiLayout className="size-4" /> },
  { id: "design", label: "Design", icon: <FiDroplet className="size-4" /> },
  { id: "captions", label: "Captions", icon: <FiType className="size-4" /> },
  { id: "tracks", label: "Tracks", icon: <FiMic className="size-4" /> },
  { id: "media", label: "Media", icon: <FiImage className="size-4" /> },
  { id: "ai", label: "AI tools", icon: <FiZap className="size-4" /> },
];

const EditorPanels = ({
  sessionId,
  durationMs,
  tracks,
  transcript,
  onCreateClip,
  onSeek,
}: {
  sessionId: string;
  durationMs: number;
  tracks: EditorTrack[];
  transcript: TranscriptState;
  onCreateClip: (
    name: string,
    range: { startMs: number; endMs: number },
  ) => Promise<void>;
  onSeek: (ms: number) => void;
}) => {
  const panel = useEditorView((s) => s.panel);
  const setPanel = useEditorView((s) => s.setPanel);
  // Keep undo state subscribed so panels refresh after undo/redo.
  useStore(useEditStore.temporal, (s) => s.pastStates.length);
  const active = PANELS.find((p) => p.id === panel);

  return (
    <div className="relative z-20 flex min-h-0 shrink-0 border-t border-border lg:z-auto lg:border-l lg:border-t-0">
      {active && (
        <div className="absolute inset-x-0 bottom-full flex max-h-[44dvh] min-h-0 flex-col border-y border-border bg-background lg:static lg:max-h-none lg:w-72 lg:border-y-0 lg:border-r">
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-4">
            <h2 className="text-sm font-semibold text-foreground">
              {active.label}
            </h2>
            <button
              type="button"
              onClick={() => setPanel(null)}
              className="flex size-7 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
              aria-label="Close panel"
            >
              <FiX className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {panel === "layout" && <LayoutPanel tracks={tracks} />}
            {panel === "design" && <DesignPanel sessionId={sessionId} />}
            {panel === "tracks" && <TracksPanel tracks={tracks} />}
            {panel === "captions" && <CaptionsPanel transcript={transcript} />}
            {panel === "media" && (
              <MediaPanel sessionId={sessionId} durationMs={durationMs} />
            )}
            {panel === "ai" && (
              <AiPanel
                tracks={tracks}
                transcript={transcript}
                onCreateClip={onCreateClip}
                onSeek={onSeek}
              />
            )}
          </div>
        </div>
      )}
      <nav
        aria-label="Editor tools"
        className="flex w-full shrink-0 items-center justify-center gap-1 overflow-x-auto bg-primary lg:w-16 lg:flex-col lg:justify-start lg:py-2"
      >
        {PANELS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={panel === p.id}
            onClick={() => setPanel(panel === p.id ? null : p.id)}
            className={cn(
              "flex w-14 flex-col items-center gap-1 rounded-lg py-2 text-[10px] font-medium transition-colors cursor-pointer",
              panel === p.id
                ? "bg-muted text-foreground"
                : "text-fg-subtle hover:bg-muted hover:text-foreground",
            )}
          >
            {p.icon}
            {p.label}
          </button>
        ))}
      </nav>
    </div>
  );
};

export default EditorPanels;
