import { newId } from "./cutMath";
import { trackSourceMs } from "@editor-shared/trackClips";
import type {
  EditorTrack,
  Scene,
  Selection,
  TrackPeaks,
  TrackSettings,
} from "./editorTypes";

/** Peak level (0-1 of a track's loudest moment) that counts as speech. */
const SPEECH_LEVEL = 0.1;

type PeaksById = Record<string, TrackPeaks>;

/** A track's peak (0-1) at take time `ms`; 0 outside its file. */
function levelAt(
  track: EditorTrack,
  peaks: TrackPeaks,
  ms: number,
  settings?: TrackSettings,
): number {
  const local = trackSourceMs(track, settings?.clips, ms);
  if (local === null) return 0;
  const i = Math.floor((local / 1000) * peaks.peaksPerSecond);
  return (peaks.data[i] ?? 0) / 255;
}

const audible = (
  tracks: EditorTrack[],
  peaks: PeaksById,
  settings: Record<string, TrackSettings>,
) =>
  tracks.filter(
    (t) =>
      t.hasAudio &&
      !settings[t.id]?.muted &&
      settings[t.id]?.volume !== 0 &&
      (peaks[t.id]?.data.length ?? 0) > 0,
  );

/**
 * Stretches where nobody is talking for at least `minPauseMs`, trimmed by
 * `keepMs` on each side so speech never gets clipped. Same idea as
 * Riverside's "Remove pauses".
 */
export function findPauses(
  tracks: EditorTrack[],
  peaks: PeaksById,
  settings: Record<string, TrackSettings>,
  durationMs: number,
  minPauseMs: number,
  keepMs = 250,
): Selection[] {
  const sources = audible(tracks, peaks, settings);
  if (sources.length === 0) return [];
  const pps = peaks[sources[0]?.id ?? ""]?.peaksPerSecond ?? 25;
  const step = 1000 / pps;

  const pauses: Selection[] = [];
  let silentFrom: number | null = null;
  for (let ms = 0; ; ms = Math.min(durationMs, ms + step)) {
    const loud =
      ms < durationMs &&
      sources.some((t) => {
        const p = peaks[t.id];
        return p ? levelAt(t, p, ms, settings[t.id]) >= SPEECH_LEVEL : false;
      });
    if (!loud && silentFrom === null) silentFrom = ms;
    if ((loud || ms >= durationMs) && silentFrom !== null) {
      const end = Math.min(ms, durationMs);
      if (end - silentFrom >= minPauseMs) {
        // Keep a little air, except at the very start and end of the take.
        const start = silentFrom === 0 ? 0 : silentFrom + keepMs;
        const stop = end >= durationMs ? durationMs : end - keepMs;
        if (stop > start) pauses.push({ startMs: start, endMs: stop });
      }
      silentFrom = null;
    }
    if (ms === durationMs) break;
  }
  return pauses;
}

/**
 * Speaker-follow scenes: show whoever is talking solo, go back to the grid
 * (or the screen layout while someone is sharing) when several people talk or
 * nobody does. `minSceneMs` is the "frequency" knob: shorter = more cuts.
 */
export function smartScenes(
  tracks: EditorTrack[],
  peaks: PeaksById,
  settings: Record<string, TrackSettings>,
  durationMs: number,
  minSceneMs: number,
): Scene[] | null {
  const cams = audible(tracks, peaks, settings).filter(
    (t) => t.hasVideo && !t.isScreenShare && !settings[t.id]?.hidden,
  );
  if (cams.length < 2) return null;
  const screens = tracks.filter(
    (t) => t.isScreenShare && t.hasVideo && !settings[t.id]?.hidden,
  );

  const WINDOW_MS = 500;
  type State = string; // track id, or "group" / "screen"
  const states: State[] = [];
  for (let start = 0; start < durationMs; start += WINDOW_MS) {
    const energy = cams.map((t) => {
      const p = peaks[t.id];
      if (!p) return 0;
      let sum = 0;
      let n = 0;
      for (let ms = start; ms < start + WINDOW_MS; ms += 40) {
        sum += levelAt(t, p, ms, settings[t.id]);
        n++;
      }
      return sum / n;
    });
    const order = energy.map((e, i) => ({ e, i })).sort((a, b) => b.e - a.e);
    const top = order[0];
    const second = order[1];
    const sharing = screens.some(
      (s) => trackSourceMs(s, settings[s.id]?.clips, start) !== null,
    );
    const group: State = sharing ? "screen" : "group";
    if (top && top.e >= SPEECH_LEVEL && top.e > (second?.e ?? 0) * 1.6) {
      states.push(cams[top.i]?.id ?? group);
    } else {
      states.push(group);
    }
  }

  // Runs of the same state, then fold runs shorter than minSceneMs into the
  // one before so the video doesn't flicker between people.
  const runs: { state: State; startMs: number; endMs: number }[] = [];
  states.forEach((state, i) => {
    const startMs = i * WINDOW_MS;
    const endMs = Math.min(durationMs, startMs + WINDOW_MS);
    const last = runs[runs.length - 1];
    if (last && last.state === state) last.endMs = endMs;
    else runs.push({ state, startMs, endMs });
  });
  const merged: typeof runs = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (
      last &&
      (run.endMs - run.startMs < minSceneMs || last.state === run.state)
    ) {
      last.endMs = run.endMs;
    } else {
      merged.push({ ...run });
    }
  }

  return merged.map((run, i): Scene => {
    const startMs = i === 0 ? 0 : run.startMs;
    if (run.state === "group")
      return { id: newId("s"), startMs, layout: "grid" };
    if (run.state === "screen") {
      return { id: newId("s"), startMs, layout: "screen" };
    }
    return { id: newId("s"), startMs, layout: "solo", focusId: run.state };
  });
}

/** Breathing room kept around a removed filler word. */
const FILLER_PAD_MS = 40;

/**
 * Cut ranges for every "um"/"uh" that's still in the edit. A filler is skipped
 * while someone else is talking over it - a cut removes that moment from
 * every track, and would chop their words too.
 */
export function findFillerCuts(
  words: {
    startMs: number;
    endMs: number;
    filler: boolean;
    trackId: string;
  }[],
  isCut: (ms: number) => boolean,
): Selection[] {
  const ranges: Selection[] = [];
  words.forEach((word, i) => {
    if (!word.filler || isCut((word.startMs + word.endMs) / 2)) return;
    let start = word.startMs - FILLER_PAD_MS;
    let end = word.endMs + FILLER_PAD_MS;
    // Never eat into a neighbouring real word.
    for (let j = i - 1; j >= 0; j--) {
      const other = words[j];
      if (!other || other.endMs < start - 2000) break;
      if (other.filler) continue;
      if (other.trackId !== word.trackId && other.endMs > word.startMs) return;
      start = Math.max(start, other.endMs);
    }
    for (let j = i + 1; j < words.length; j++) {
      const other = words[j];
      if (!other || other.startMs > end) break;
      if (other.filler) continue;
      if (other.trackId !== word.trackId && other.startMs < word.endMs) return;
      end = Math.min(end, other.startMs);
    }
    if (end > start) ranges.push({ startMs: start, endMs: end });
  });
  return ranges;
}
