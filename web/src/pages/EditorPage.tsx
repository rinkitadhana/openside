import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import {
  FiAlertCircle,
  FiArrowLeft,
  FiCheck,
  FiFileText,
  FiLoader,
  FiScissors,
} from "react-icons/fi";
import PricingModal from "@/components/Dashboard/PricingModal";
import { Link, useParams, useSearchParams } from "react-router-dom";
import EditReviewPanel from "@/components/Editor/EditReviewPanel";
import ManageExistingReviewLinks from "@/components/Editor/ManageExistingReviewLinks";
import EditorCanvas from "@/components/Editor/EditorCanvas";
import EditorPanels from "@/components/Editor/EditorPanels";
import EditorTimeline from "@/components/Editor/EditorTimeline";
import EditorToolbar from "@/components/Editor/EditorToolbar";
import ExportPanel from "@/components/Editor/ExportPanel";
import TranscriptPanel from "@/components/Editor/TranscriptPanel";
import {
  useTranscriptSync,
  useTranscriptWords,
} from "@/components/Editor/transcriptStore";
import {
  useEditMeta,
  useEditorView,
  useEditStore,
  usePeaks,
} from "@/components/Editor/editorStore";
import type {
  AspectRatio,
  EditorProject,
} from "@/components/Editor/editorTypes";
import { type SaveStatus, useAutosave } from "@/components/Editor/useAutosave";
import {
  createClip,
  useEditorMedia,
  useEditorProject,
} from "@/components/Editor/useEditorApi";
import {
  type Playback,
  usePlayback,
  usePlayhead,
} from "@/components/Editor/usePlayback";
import PageTitle from "@/components/shared/PageTitle";
import { useCommentsRailResizer } from "@/components/shared/CommentsRailResizer";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import {
  cutTrackRange,
  splitTrackClip,
  swapTrackClips,
  trackClips,
} from "@editor-shared/trackClips";

const SaveBadge = ({ status }: { status: SaveStatus }) => {
  if (status === "conflict") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-warning">
        <FiAlertCircle className="size-3.5" />
        Changed in another tab.
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="font-medium underline underline-offset-2 cursor-pointer"
        >
          Reload
        </button>
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-danger">
        <FiAlertCircle className="size-3.5" />
        Couldn't save, retrying…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-fg-subtle">
        <FiCheck className="size-3.5" />
        Saved
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-xs text-fg-subtle">
      <FiLoader className="size-3.5 animate-spin" />
      Saving…
    </span>
  );
};

const AspectSwitch = () => {
  const aspect = useEditStore((s) => s.canvas.aspect);
  const setCanvas = useEditStore((s) => s.setCanvas);
  const options: AspectRatio[] = ["16:9", "1:1", "9:16"];
  return (
    <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => setCanvas({ aspect: option })}
          className={cn(
            "h-7 rounded-md px-2.5 font-mono text-[11px] font-medium transition-colors cursor-pointer",
            aspect === option
              ? "bg-background text-foreground shadow-xs"
              : "text-fg-muted hover:text-foreground",
          )}
        >
          {option}
        </button>
      ))}
    </div>
  );
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

function useShortcuts(
  playback: Playback,
  durationMs: number,
  onSplit: () => void,
  onDelete: () => void,
) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        isTyping(e.target) ||
        (e.target instanceof HTMLElement && e.target.closest("dialog[open]"))
      ) return;
      if (e.key === " " && e.target instanceof HTMLButtonElement) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const view = useEditorView.getState();
      const { currentMs } = usePlayhead.getState();
      const temporal = useEditStore.temporal.getState();

      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) temporal.redo();
        else temporal.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        temporal.redo();
      } else if (mod) {
        return;
      } else if (e.key === " ") {
        e.preventDefault();
        playback.toggle();
      } else if (key === "s") {
        e.preventDefault();
        onSplit();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        onDelete();
      } else if (e.key === "Escape") {
        view.clearSelection();
      } else if (e.key === "Home") {
        playback.seek(0);
      } else if (e.key === "End") {
        playback.seek(durationMs);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? 5000 : 1000;
        playback.seek(currentMs + (e.key === "ArrowLeft" ? -step : step));
      } else if (key === "i") {
        // Mark in / out at the playhead.
        const end = view.selection?.endMs ?? currentMs;
        view.setSelection({
          startMs: currentMs,
          endMs: Math.max(end, currentMs),
        });
      } else if (key === "o") {
        const start = view.selection?.startMs ?? currentMs;
        view.setSelection({
          startMs: Math.min(start, currentMs),
          endMs: currentMs,
        });
      } else if (e.key === "=" || e.key === "+") {
        view.setPxPerSec(view.pxPerSec * 1.5);
      } else if (e.key === "-" || e.key === "_") {
        view.setPxPerSec(view.pxPerSec / 1.5);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playback, durationMs, onSplit, onDelete]);
}

const Editor = ({
  project,
  openEdit,
}: {
  project: EditorProject;
  openEdit: (editId: string) => void;
}) => {
  const [ready, setReady] = useState(false);

  // Seed the stores before the first paint; history starts empty.
  useLayoutEffect(() => {
    useEditStore.getState().load(project.edit.state, project.durationMs);
    useEditMeta.setState({
      editId: project.edit.id,
      version: project.edit.version,
    });
    useEditStore.temporal.getState().clear();
    useEditorView.getState().clearSelection();
    usePeaks.setState({ peaks: {} });
    useTranscriptWords.setState({ words: [] });
    setReady(true);
  }, [project]);

  const { status, flush } = useAutosave(project.sessionId, ready);
  const onCreateClip = async (
    name: string,
    range: { startMs: number; endMs: number },
  ) => {
    if (!(await flush()))
      throw new Error("Save the edit before creating a clip.");
    const clip = await createClip(project.sessionId, {
      editId: project.edit.id,
      name,
      ...range,
    });
    openEdit(clip.id);
  };
  const transcript = useTranscriptSync(project.sessionId, project.tracks);
  const [transcriptOpen, setTranscriptOpen] = useState(true);
  const [timelineOpen, setTimelineOpen] = useState(true);
  const transcriptRail = useCommentsRailResizer({
    storageKey: "openside:editor-transcript-width",
    label: "Resize transcript",
    side: "left",
    defaultWidth: 340,
    minWidth: 240,
    maxWidth: 560,
  });
  const playback = usePlayback(project.tracks, project.durationMs);

  // Play the light 720p proxies once the worker has made them; until then
  // the masters. Swaps wait for a pause so playback never stutters.
  const [proxies, setProxies] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      project.tracks.flatMap((t) => (t.proxyUrl ? [[t.id, t.proxyUrl]] : [])),
    ),
  );
  const missingProxy = project.tracks.some((t) => t.hasVideo && !proxies[t.id]);
  const { data: media } = useEditorMedia(project.sessionId, missingProxy);
  const playing = usePlayhead((s) => s.playing);
  useEffect(() => {
    if (!media || playing) return;
    const fresh = media.filter((m) => m.proxyUrl && !proxies[m.id]);
    if (fresh.length === 0) return;
    setProxies((current) => ({
      ...current,
      ...Object.fromEntries(fresh.map((m) => [m.id, m.proxyUrl as string])),
    }));
  }, [media, playing, proxies]);

  // S: a new scene when the scene bar is selected, else an edit point.
  const onSplit = useCallback(() => {
    const ms = usePlayhead.getState().currentMs;
    const view = useEditorView.getState();
    const edit = useEditStore.getState();
    const track = project.tracks.find(
      (item) => item.id === view.selectedTrackId,
    );
    if (view.selectedSceneId) edit.splitScene(ms);
    else if (track) {
      const clips = trackClips(track, edit.tracks[track.id]?.clips);
      const split = splitTrackClip(clips, ms);
      if (split !== clips && split.length <= 120)
        edit.setTrack(track.id, { clips: split });
    } else edit.split(ms);
  }, [project.tracks]);

  const cut = useCallback(
    (startMs: number, endMs: number, trackId?: string | null) => {
      const edit = useEditStore.getState();
      const track = project.tracks.find((item) => item.id === trackId);
      if (!track) {
        edit.cutRange(startMs, endMs);
        return;
      }
      const clips = cutTrackRange(
        trackClips(track, edit.tracks[track.id]?.clips),
        startMs,
        endMs,
      );
      if (clips.length <= 120) edit.setTrack(track.id, { clips });
    },
    [project.tracks],
  );

  // Delete acts on whatever is selected.
  const onDelete = useCallback(() => {
    const view = useEditorView.getState();
    const edit = useEditStore.getState();
    const range = view.selection ?? view.selectedSegment;
    if (range) {
      cut(range.startMs, range.endMs, view.selectedTrackId);
      view.clearSelection();
    } else if (view.selectedCutId) {
      edit.restoreCut(view.selectedCutId);
      view.clearSelection();
    } else if (view.selectedSceneId) {
      edit.removeScene(view.selectedSceneId);
      view.clearSelection();
    }
  }, [cut]);

  const onMove = (direction: -1 | 1) => {
    const view = useEditorView.getState();
    const track = project.tracks.find(
      (item) => item.id === view.selectedTrackId,
    );
    if (!track || !view.selectedSegment) return;
    const edit = useEditStore.getState();
    const clips = trackClips(track, edit.tracks[track.id]?.clips);
    const startMs = view.selectedSegment.startMs;
    const source = clips.find((clip) => clip.startMs === startMs);
    const moved = swapTrackClips(clips, startMs, direction);
    if (!source || moved === clips) return;
    const position = moved.find((clip) => clip.sourceMs === source.sourceMs);
    if (!position) return;
    edit.setTrack(track.id, { clips: moved });
    view.setSelectedSegment(
      {
        startMs: position.startMs,
        endMs: position.startMs + position.durationMs,
      },
      track.id,
    );
    playback.seek(position.startMs);
  };

  useShortcuts(playback, project.durationMs, onSplit, onDelete);

  // Leaving the editor stops playback.
  useEffect(() => () => playback.pause(), [playback]);

  if (!ready) return null;

  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-x-clip bg-background text-foreground">
      <PageTitle title={`Edit · ${project.title}`} />
      <header className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-border px-3 py-1 sm:flex sm:h-12 sm:gap-3 sm:py-0">
        <Link
          to={
            project.spaceId
              ? `/dashboard/project/${project.spaceId}?recordingSessionId=${project.sessionId}`
              : `/dashboard/project/screen/${project.sessionId}`
          }
          className="flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Back to project"
        >
          <FiArrowLeft className="size-4" />
        </Link>
        <h1 className="min-w-0 truncate text-sm font-semibold">
          {project.title}
        </h1>
        <SaveBadge status={status} />
        <div className="col-span-3 flex items-center justify-end gap-2 sm:ml-auto">
          <button
            type="button"
            onClick={() => setTranscriptOpen((open) => !open)}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer",
              transcriptOpen
                ? "bg-muted text-foreground"
                : "text-fg-muted hover:bg-muted hover:text-foreground",
            )}
            aria-pressed={transcriptOpen}
            aria-label="Transcript"
          >
            <FiFileText className="size-3.5" />
            <span className="hidden sm:inline">Transcript</span>
          </button>
          <AspectSwitch />
          <EditReviewPanel
            sessionId={project.sessionId}
            editId={project.edit.id}
            flush={flush}
            onOpen={playback.pause}
          />
          <ExportPanel
            sessionId={project.sessionId}
            editId={project.edit.id}
            maxQuality={project.maxQuality}
            flush={flush}
          />
        </div>
      </header>

      {project.edits.length > 1 && (
        <label className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-xs text-fg-subtle">
          Edit
          <select
            value={project.edit.id}
            onChange={async (event) => {
              const id = event.currentTarget.value;
              if (await flush()) openEdit(id);
              else toast.error("Save the current edit before switching.");
            }}
            className="h-7 max-w-[16rem] rounded-md border border-border bg-primary px-2 text-foreground"
          >
            {project.edits.map((edit) => (
              <option key={edit.id} value={edit.id}>
                {edit.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <div
        className="relative flex min-h-0 flex-1 flex-col lg:flex-row"
        style={transcriptRail.gridStyle}
      >
        {transcriptOpen && (
          <>
            <section
              aria-label="Transcript"
              className="order-2 h-[32%] min-h-0 shrink-0 border-t border-border lg:order-none lg:h-auto lg:w-[min(var(--comments-rail-width),40%)] lg:border-r lg:border-t-0"
            >
              <TranscriptPanel
                tracks={project.tracks}
                playback={playback}
                transcript={transcript}
                onCreateClip={onCreateClip}
              />
            </section>
            {transcriptRail.handle}
          </>
        )}
        <div className="flex min-w-0 flex-1 flex-col bg-primary/40">
          <EditorCanvas
            sessionId={project.sessionId}
            tracks={project.tracks}
            sources={proxies}
            playback={playback}
          />
        </div>
        <EditorPanels
          sessionId={project.sessionId}
          durationMs={project.durationMs}
          tracks={project.tracks}
          transcript={transcript}
          onCreateClip={onCreateClip}
          onSeek={playback.seek}
        />
      </div>

      <EditorToolbar
        durationMs={project.durationMs}
        playback={playback}
        onSplit={onSplit}
        onDelete={onDelete}
        timelineOpen={timelineOpen}
        onToggleTimeline={() => setTimelineOpen((open) => !open)}
        onMove={onMove}
      />
      <EditorTimeline
        sessionId={project.sessionId}
        tracks={project.tracks}
        durationMs={project.durationMs}
        playback={playback}
        collapsed={!timelineOpen}
        onTrim={cut}
      />
    </div>
  );
};

const EditorUpgrade = ({ sessionId }: { sessionId: string }) => {
  const [pricingOpen, setPricingOpen] = useState(false);
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-background px-4 text-center">
      <div className="flex size-11 items-center justify-center rounded-full bg-muted text-foreground">
        <FiScissors className="size-5" />
      </div>
      <div className="space-y-1">
        <h1 className="text-base font-semibold text-foreground">
          The editor is on Pro
        </h1>
        <p className="max-w-sm text-sm text-fg-muted">
          Cut, lay out and export your recordings in the browser with Pro,
          including when recording on your own infrastructure.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setPricingOpen(true)}
          className="flex h-9 items-center rounded-lg bg-foreground px-4 text-sm font-medium text-background transition-opacity hover:opacity-85 cursor-pointer"
        >
          See plans
        </button>
        <Link
          to="/dashboard/project"
          className="flex h-9 items-center rounded-lg bg-muted px-4 text-sm font-medium text-foreground transition-opacity hover:opacity-80"
        >
          Back to projects
        </Link>
      </div>
      <ManageExistingReviewLinks sessionId={sessionId} />
      <PricingModal open={pricingOpen} onClose={() => setPricingOpen(false)} />
    </div>
  );
};

const EditorPage = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const editId = searchParams.get("edit") || undefined;
  const {
    data: project,
    isLoading,
    error,
  } = useEditorProject(sessionId, editId);

  if (isLoading) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-fg-subtle">
        <FiLoader className="size-5 animate-spin" />
      </div>
    );
  }

  if (error || !project || project.tracks.length === 0) {
    const response = (
      error as {
        response?: { data?: { message?: string; data?: { code?: string } } };
      } | null
    )?.response?.data;
    if (sessionId && response?.data?.code === "EDITOR_REQUIRES_PRO") {
      return <EditorUpgrade sessionId={sessionId} />;
    }
    const message =
      response?.message ??
      (project
        ? "This recording has no finished tracks yet."
        : "Couldn't open the editor.");
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-background px-4 text-center">
        <FiAlertCircle className="size-6 text-fg-subtle" />
        <p className="text-sm text-foreground">{message}</p>
        <Link
          to="/dashboard/project"
          className="text-xs font-medium text-fg-muted underline-offset-4 hover:underline"
        >
          Back to projects
        </Link>
      </div>
    );
  }

  return (
    <Editor
      key={project.edit.id}
      project={project}
      openEdit={(id) => setSearchParams({ edit: id })}
    />
  );
};

export default EditorPage;
