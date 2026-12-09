import { create } from "zustand";
import { temporal } from "zundo";
import { addCut, newId, sceneAt } from "./cutMath";
import { defaultCaptions, defaultEditState } from "@editor-shared/types";
import type { EditLayer } from "@editor-shared/types";
import type {
  CanvasSettings,
  CaptionSettings,
  Cut,
  EditState,
  Scene,
  Selection,
  TrackPeaks,
  TrackSettings,
} from "./editorTypes";

type Edit = Omit<EditState, "version">;

/**
 * The edit itself: everything here is saved to the server and is undoable.
 * View state (selection, zoom, playhead) lives in useEditorView so moving
 * around the timeline never lands in the undo history.
 */
interface EditStore extends Edit {
  durationMs: number;
  load: (edit: EditState, durationMs: number) => void;
  cutRange: (startMs: number, endMs: number) => void;
  /** Several cuts as one undo step (remove pauses). */
  cutRanges: (ranges: Selection[]) => void;
  restoreCut: (id: string) => void;
  split: (ms: number) => void;
  splitScene: (ms: number) => void;
  setScene: (id: string, patch: Partial<Omit<Scene, "id" | "startMs">>) => void;
  /** Replace every scene (smart layouts), one undo step. */
  setScenes: (scenes: Scene[]) => void;
  applyLayoutToAll: (from: Scene) => void;
  removeScene: (id: string) => void;
  setTrack: (id: string, patch: Partial<TrackSettings>) => void;
  setCanvas: (patch: Partial<CanvasSettings>) => void;
  setCaptions: (patch: Partial<CaptionSettings>) => void;
  correctWord: (key: string, value: string) => void;
  setLayers: (layers: EditLayer[]) => void;
  setDenoise: (denoise: boolean) => void;
}

const cleanTrack = (settings: TrackSettings): TrackSettings | null => {
  const next: TrackSettings = {};
  if (settings.muted) next.muted = true;
  if (settings.hidden) next.hidden = true;
  if (settings.clips) next.clips = settings.clips;
  if (settings.volume !== undefined && settings.volume < 1) {
    next.volume = Math.max(0, settings.volume);
  }
  return Object.keys(next).length ? next : null;
};

export const useEditStore = create<EditStore>()(
  temporal(
    (set) => ({
      durationMs: 0,
      cuts: [],
      splits: [],
      scenes: [],
      tracks: {},
      canvas: defaultEditState().canvas,
      captions: defaultCaptions(),
      wordCorrections: {},
      layers: [],
      denoise: false,
      load: (
        {
          cuts,
          splits,
          scenes,
          tracks,
          canvas,
          captions,
          wordCorrections,
          layers,
          denoise,
        },
        durationMs,
      ) =>
        set({
          cuts,
          splits,
          scenes,
          tracks,
          canvas,
          captions: captions ?? defaultCaptions(),
          wordCorrections: wordCorrections ?? {},
          layers: layers ?? [],
          denoise: denoise === true,
          durationMs,
        }),
      cutRange: (startMs, endMs) =>
        set((s) => ({ cuts: addCut(s.cuts, startMs, endMs, s.durationMs) })),
      cutRanges: (ranges) =>
        set((s) => ({
          cuts: ranges.reduce(
            (cuts: Cut[], r) => addCut(cuts, r.startMs, r.endMs, s.durationMs),
            s.cuts,
          ),
        })),
      restoreCut: (id) =>
        set((s) => ({ cuts: s.cuts.filter((cut) => cut.id !== id) })),
      split: (ms) =>
        set((s) => {
          const at = Math.round(ms);
          if (at <= 0 || at >= s.durationMs || s.splits.includes(at)) return s;
          return { splits: [...s.splits, at].sort((a, b) => a - b) };
        }),
      splitScene: (ms) =>
        set((s) => {
          const at = Math.round(ms);
          if (at <= 0 || at >= s.durationMs) return s;
          if (s.scenes.some((scene) => Math.abs(scene.startMs - at) < 100)) {
            return s;
          }
          const current = sceneAt(s.scenes, at);
          const scene: Scene = {
            id: newId("s"),
            startMs: at,
            layout: current?.layout ?? "grid",
            ...(current?.focusId ? { focusId: current.focusId } : {}),
          };
          return {
            scenes: [...s.scenes, scene].sort((a, b) => a.startMs - b.startMs),
          };
        }),
      setScene: (id, patch) =>
        set((s) => ({
          scenes: s.scenes.map((scene) =>
            scene.id === id ? { ...scene, ...patch } : scene,
          ),
        })),
      setScenes: (scenes) => set({ scenes }),
      applyLayoutToAll: (from) =>
        set((s) => ({
          scenes: s.scenes.map((scene) => ({
            ...scene,
            layout: from.layout,
            focusId: from.focusId,
          })),
        })),
      removeScene: (id) =>
        set((s) => {
          const index = s.scenes.findIndex((scene) => scene.id === id);
          // The first scene anchors t=0 and can't be removed.
          if (index <= 0) return s;
          return { scenes: s.scenes.filter((scene) => scene.id !== id) };
        }),
      setTrack: (id, patch) =>
        set((s) => {
          const next = cleanTrack({ ...s.tracks[id], ...patch });
          const tracks = { ...s.tracks };
          if (next) tracks[id] = next;
          else delete tracks[id];
          return { tracks };
        }),
      setCanvas: (patch) => set((s) => ({ canvas: { ...s.canvas, ...patch } })),
      setCaptions: (patch) =>
        set((s) => ({ captions: { ...s.captions, ...patch } })),
      correctWord: (key, value) =>
        set((s) => {
          const text = value.trim().slice(0, 120);
          if (!text || s.wordCorrections[key] === text) return s;
          if (
            !s.wordCorrections[key] &&
            Object.keys(s.wordCorrections).length >= 2000
          )
            return s;
          return { wordCorrections: { ...s.wordCorrections, [key]: text } };
        }),
      setLayers: (layers) => set({ layers }),
      setDenoise: (denoise) => set({ denoise }),
    }),
    {
      // Only the edit is history; durationMs never changes after load.
      partialize: ({
        cuts,
        splits,
        scenes,
        tracks,
        canvas,
        captions,
        wordCorrections,
        layers,
        denoise,
      }) => ({
        cuts,
        splits,
        scenes,
        tracks,
        canvas,
        captions,
        wordCorrections,
        layers,
        denoise,
      }),
      equality: (a, b) =>
        a.cuts === b.cuts &&
        a.splits === b.splits &&
        a.scenes === b.scenes &&
        a.tracks === b.tracks &&
        a.canvas === b.canvas &&
        a.captions === b.captions &&
        a.wordCorrections === b.wordCorrections &&
        a.layers === b.layers &&
        a.denoise === b.denoise,
      limit: 200,
    },
  ),
);

export const editStateOf = (s: Edit): EditState => ({
  version: 2,
  cuts: s.cuts,
  splits: s.splits,
  scenes: s.scenes,
  tracks: s.tracks,
  canvas: s.canvas,
  captions: s.captions,
  wordCorrections: s.wordCorrections,
  layers: s.layers,
  denoise: s.denoise,
});

export { sceneAt } from "./cutMath";

export type PanelId =
  | "layout"
  | "design"
  | "captions"
  | "tracks"
  | "ai"
  | "media";

interface ViewStore {
  selection: Selection | null;
  selectedCutId: string | null;
  /** A piece between edit points, picked by clicking a track. */
  selectedSegment: Selection | null;
  selectedSceneId: string | null;
  selectedTrackId: string | null;
  independent: boolean;
  panel: PanelId | null;
  /** Timeline zoom. */
  pxPerSec: number;
  setSelection: (selection: Selection | null, trackId?: string) => void;
  setSelectedCut: (id: string | null) => void;
  setSelectedSegment: (segment: Selection | null, trackId?: string) => void;
  setIndependent: (independent: boolean) => void;
  setSelectedScene: (id: string | null) => void;
  setPanel: (panel: PanelId | null) => void;
  setPxPerSec: (pxPerSec: number) => void;
  clearSelection: () => void;
}

export const MIN_PX_PER_SEC = 2;
export const MAX_PX_PER_SEC = 400;

const noSelection = {
  selection: null,
  selectedCutId: null,
  selectedSegment: null,
  selectedSceneId: null,
  selectedTrackId: null,
};

export const useEditorView = create<ViewStore>()((set) => ({
  ...noSelection,
  panel: null,
  independent: false,
  pxPerSec: 20,
  setSelection: (selection, trackId) =>
    set({ ...noSelection, selection, selectedTrackId: trackId ?? null }),
  setSelectedCut: (selectedCutId) => set({ ...noSelection, selectedCutId }),
  setSelectedSegment: (selectedSegment, trackId) =>
    set({ ...noSelection, selectedSegment, selectedTrackId: trackId ?? null }),
  setIndependent: (independent) => set({ ...noSelection, independent }),
  setSelectedScene: (selectedSceneId) =>
    set({ ...noSelection, selectedSceneId, panel: "layout" }),
  setPanel: (panel) => set({ panel }),
  setPxPerSec: (pxPerSec) =>
    set({
      pxPerSec: Math.min(MAX_PX_PER_SEC, Math.max(MIN_PX_PER_SEC, pxPerSec)),
    }),
  clearSelection: () => set(noSelection),
}));

/** Waveforms, filled in as each track's arrives. */
export const usePeaks = create<{
  peaks: Record<string, TrackPeaks>;
  set: (id: string, peaks: TrackPeaks) => void;
}>()((set) => ({
  peaks: {},
  set: (id, peaks) => set((s) => ({ peaks: { ...s.peaks, [id]: peaks } })),
}));

/**
 * Slider drags: everything between begin and end becomes ONE undo step
 * instead of one per pixel moved.
 */
let gestureStart: Omit<EditState, "version"> | null = null;
const editFields = (s: EditStore) => ({
  cuts: s.cuts,
  splits: s.splits,
  scenes: s.scenes,
  tracks: s.tracks,
  canvas: s.canvas,
  captions: s.captions,
  wordCorrections: s.wordCorrections,
  layers: s.layers,
  denoise: s.denoise,
});

export function beginGesture() {
  if (gestureStart) return;
  gestureStart = editFields(useEditStore.getState());
  useEditStore.temporal.getState().pause();
}

export function endGesture() {
  if (!gestureStart) return;
  const final = editFields(useEditStore.getState());
  useEditStore.setState(gestureStart);
  gestureStart = null;
  useEditStore.temporal.getState().resume();
  useEditStore.setState(final);
}

/** Which saved edit this is and the version the server last accepted. */
export const useEditMeta = create<{ editId: string; version: number }>()(
  () => ({ editId: "", version: 0 }),
);
