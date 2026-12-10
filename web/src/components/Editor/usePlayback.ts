import { useCallback, useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { trackSourceMs } from "@editor-shared/trackClips";
import { cutAt } from "./cutMath";
import { useEditStore } from "./editorStore";
import type { EditorTrack } from "./editorTypes";

/** The playhead, in its own store so a 60 fps tick only redraws what reads it. */
export const usePlayhead = create<{ currentMs: number; playing: boolean }>()(
  () => ({ currentMs: 0, playing: false }),
);

/** A follower more than this far off the clock gets re-seeked. */
const DRIFT_TOLERANCE_S = 0.25;
/** HTMLMediaElement.HAVE_FUTURE_DATA */
const HAVE_FUTURE_DATA = 3;

function localTime(track: EditorTrack, ms: number): number | null {
  const local = trackSourceMs(
    track,
    useEditStore.getState().tracks[track.id]?.clips,
    ms,
  );
  return local === null ? null : local / 1000;
}

/**
 * One clock drives every track. Each media element is a follower: it plays
 * when the clock is inside its file, sits paused outside it, and is nudged
 * back if it drifts. Cut ranges are skipped while playing. If any active
 * track is still buffering, everything holds until it catches up, so speakers
 * never slip out of sync on a slow connection.
 */
export function usePlayback(tracks: EditorTrack[], durationMs: number) {
  const media = useRef(new Map<string, HTMLMediaElement>());
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const clock = useRef({ baseMs: 0, basePerf: 0 });
  const raf = useRef<number | null>(null);
  const stalled = useRef(false);

  const syncFollowers = useCallback(
    (ms: number, playing: boolean, seeking = false) => {
      let anyStalled = false;
      for (const track of tracksRef.current) {
        const el = media.current.get(track.id);
        if (!el) continue;
        const local = localTime(track, ms);
        if (local === null) {
          if (!el.paused) el.pause();
          continue;
        }
        if (
          Math.abs(el.currentTime - local) >
          (seeking ? 0.001 : DRIFT_TOLERANCE_S)
        ) {
          el.currentTime = local;
        }
        if (playing && el.readyState < HAVE_FUTURE_DATA) anyStalled = true;
      }

      for (const track of tracksRef.current) {
        const el = media.current.get(track.id);
        if (!el || localTime(track, ms) === null) continue;
        const shouldPlay = playing && !anyStalled;
        if (shouldPlay && el.paused) void el.play().catch(() => undefined);
        if (!shouldPlay && !el.paused) el.pause();
      }
      return anyStalled;
    },
    [],
  );

  // The loop re-schedules itself through a ref (a callback can't name itself).
  const tickRef = useRef<() => void>(() => undefined);

  const stopLoop = () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
  };

  const tick = useCallback(() => {
    const now = performance.now();
    // While a track buffers, the clock holds still.
    const expected = stalled.current
      ? clock.current.baseMs
      : clock.current.baseMs + (now - clock.current.basePerf);

    // Jump over removed stretches (back-to-back cuts chain).
    const { cuts } = useEditStore.getState();
    let ms = expected;
    let cut = cutAt(cuts, ms);
    while (cut) {
      ms = cut.endMs;
      cut = cutAt(cuts, ms);
    }

    if (ms >= durationMs) {
      clock.current = { baseMs: durationMs, basePerf: now };
      syncFollowers(durationMs, false);
      usePlayhead.setState({ currentMs: durationMs, playing: false });
      stopLoop();
      return;
    }

    const wasStalled = stalled.current;
    stalled.current = syncFollowers(ms, true);
    // Restart the clock from here whenever it held, resumed or jumped a cut.
    if (stalled.current || wasStalled || ms !== expected) {
      clock.current = { baseMs: ms, basePerf: now };
    }
    usePlayhead.setState({ currentMs: ms });
    raf.current = requestAnimationFrame(() => tickRef.current());
  }, [durationMs, syncFollowers]);
  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);

  const play = useCallback(() => {
    if (usePlayhead.getState().playing) return;
    let start = usePlayhead.getState().currentMs;
    if (start >= durationMs - 50) start = 0;
    clock.current = { baseMs: start, basePerf: performance.now() };
    stalled.current = false;
    usePlayhead.setState({ currentMs: start, playing: true });
    stopLoop();
    raf.current = requestAnimationFrame(() => tickRef.current());
  }, [durationMs]);

  const pause = useCallback(() => {
    stopLoop();
    const { currentMs } = usePlayhead.getState();
    usePlayhead.setState({ playing: false });
    syncFollowers(currentMs, false);
  }, [syncFollowers]);

  const seek = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(durationMs, ms));
      clock.current = { baseMs: clamped, basePerf: performance.now() };
      usePlayhead.setState({ currentMs: clamped });
      syncFollowers(clamped, usePlayhead.getState().playing, true);
    },
    [durationMs, syncFollowers],
  );

  const toggle = useCallback(() => {
    if (usePlayhead.getState().playing) pause();
    else play();
  }, [pause, play]);

  // One stable callback ref per track: a fresh function each render would
  // detach + re-attach the element and re-seek it mid-playback.
  const refs = useRef(new Map<string, (el: HTMLMediaElement | null) => void>());
  const register = useCallback((id: string) => {
    let ref = refs.current.get(id);
    if (!ref) {
      ref = (el: HTMLMediaElement | null) => {
        if (!el) {
          media.current.delete(id);
          return;
        }
        media.current.set(id, el);
        const track = tracksRef.current.find((t) => t.id === id);
        const local = track
          ? localTime(track, usePlayhead.getState().currentMs)
          : null;
        if (local !== null) el.currentTime = local;
      };
      refs.current.set(id, ref);
    }
    return ref;
  }, []);

  useEffect(() => {
    usePlayhead.setState({ currentMs: 0, playing: false });
    const unsubscribe = useEditStore.subscribe((state, previous) => {
      if (state.tracks === previous.tracks) return;
      const { currentMs, playing } = usePlayhead.getState();
      syncFollowers(currentMs, playing, true);
    });
    return () => {
      unsubscribe();
      stopLoop();
    };
  }, [syncFollowers]);

  // Stable identity: consumers put this in effect deps.
  return useMemo(
    () => ({ play, pause, toggle, seek, register }),
    [play, pause, toggle, seek, register],
  );
}

export type Playback = ReturnType<typeof usePlayback>;
