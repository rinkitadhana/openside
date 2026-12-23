import { useCallback, useEffect, useRef, useState } from "react";
import useUnloadWarning from "@/hooks/useUnloadWarning";
import { editStateOf, useEditMeta, useEditStore } from "./editorStore";
import { saveEdit } from "./useEditorApi";

export type SaveStatus = "saved" | "pending" | "saving" | "error" | "conflict";

const DEBOUNCE_MS = 800;
const RETRY_MS = 5000;

interface SaveControls {
  hasUnsavedChanges: () => boolean;
  discard: () => void;
  setRetryPaused: (paused: boolean) => void;
  flush: () => Promise<boolean>;
}

/**
 * Saves the edit shortly after every change. Only the latest state is ever
 * sent; a change made mid-request is saved right after it returns. Every save
 * carries the version it was based on, so a second tab can't silently
 * overwrite newer work: that tab gets "conflict" and stops saving.
 *
 * `flush()` saves now and resolves once everything is on the server (used
 * before exporting, so the render includes the latest change).
 */
export function useAutosave(
  sessionId: string,
  ready: boolean,
): { status: SaveStatus } & SaveControls {
  const [status, setStatus] = useState<SaveStatus>("saved");
  const controls = useRef<SaveControls | null>(null);

  useEffect(() => {
    if (!ready) return;

    const { editId, version: initialVersion } = useEditMeta.getState();
    let version = initialVersion;
    let latest = editStateOf(useEditStore.getState());
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: Promise<boolean> | null = null;
    let dirty = false;
    let conflict = false;
    let paused = false;
    let discarded = false;
    const sendLatest = () =>
      saveEdit(sessionId, { editId, version, state: latest });

    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!paused) timer = setTimeout(() => void run(), delay);
    };

    const run = async (): Promise<boolean> => {
      if (discarded || conflict || !mounted) return false;
      if (inFlight) return inFlight;
      if (!dirty) return true;
      clearTimeout(timer);
      dirty = false;
      setStatus("saving");
      inFlight = (async () => {
        try {
          const result = await sendLatest();
          if (!result.ok) {
            conflict = true;
            dirty = true;
            if (mounted && !discarded) setStatus("conflict");
            return false;
          }
          version = result.version;
          if (mounted && !discarded) {
            useEditMeta.setState({ version });
            if (dirty) schedule(0);
            else setStatus("saved");
          }
          return true;
        } catch {
          dirty = true;
          if (mounted && !discarded) {
            setStatus("error");
            schedule(RETRY_MS);
          }
          return false;
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    };

    controls.current = {
      hasUnsavedChanges: () => !discarded && (dirty || !!inFlight),
      discard() {
        discarded = true;
        clearTimeout(timer);
        setStatus("saved");
      },
      setRetryPaused(value) {
        paused = value;
        if (paused) clearTimeout(timer);
        else if (dirty && !conflict && !discarded && !inFlight)
          schedule(RETRY_MS);
      },
      async flush() {
        // Drain edits made during a successful request, but surface failures immediately.
        while (dirty || inFlight) {
          if (!(await run())) return false;
        }
        return mounted && !discarded;
      },
    };

    const unsubscribe = useEditStore.subscribe((state, prev) => {
      if (
        state.cuts === prev.cuts &&
        state.splits === prev.splits &&
        state.scenes === prev.scenes &&
        state.tracks === prev.tracks &&
        state.canvas === prev.canvas &&
        state.captions === prev.captions &&
        state.wordCorrections === prev.wordCorrections &&
        state.layers === prev.layers &&
        state.denoise === prev.denoise
      ) {
        return;
      }
      latest = editStateOf(state);
      dirty = true;
      if (conflict || discarded) return;
      setStatus((s) => (s === "error" ? s : "pending"));
      schedule(DEBOUNCE_MS);
    });

    return () => {
      mounted = false;
      controls.current = null;
      unsubscribe();
      clearTimeout(timer);
      // Best effort for unmounts outside the router, never after explicit discard.
      void Promise.resolve(inFlight)
        .then(() => {
          if (dirty && !conflict && !discarded) return sendLatest();
        })
        .catch(() => undefined);
    };
  }, [sessionId, ready]);

  const flush = useCallback(async () => controls.current?.flush() ?? true, []);
  const hasUnsavedChanges = useCallback(
    () => controls.current?.hasUnsavedChanges() ?? false,
    [],
  );
  const discard = useCallback(() => controls.current?.discard(), []);
  const setRetryPaused = useCallback(
    (paused: boolean) => controls.current?.setRetryPaused(paused),
    [],
  );

  useUnloadWarning(status !== "saved");
  return { status, flush, hasUnsavedChanges, discard, setRetryPaused };
}
