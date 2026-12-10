import { useCallback, useEffect, useRef, useState } from "react";
import useUnloadWarning from "@/hooks/useUnloadWarning";
import { editStateOf, useEditMeta, useEditStore } from "./editorStore";
import { saveEdit } from "./useEditorApi";

export type SaveStatus = "saved" | "pending" | "saving" | "error" | "conflict";

const DEBOUNCE_MS = 800;
const RETRY_MS = 5000;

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
): { status: SaveStatus; flush: () => Promise<boolean> } {
  const [status, setStatus] = useState<SaveStatus>("saved");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const dirty = useRef(false);
  const conflict = useRef(false);
  const runRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    if (!ready) return;

    const { editId, version: initialVersion } = useEditMeta.getState();
    let version = initialVersion;
    let latest = editStateOf(useEditStore.getState());
    let mounted = true;
    const sendLatest = () =>
      saveEdit(sessionId, { editId, version, state: latest });

    const schedule = (delay: number) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void run(), delay);
    };

    const run = async (): Promise<void> => {
      if (conflict.current) return;
      if (inFlight.current) return inFlight.current;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      dirty.current = false;
      setStatus("saving");
      inFlight.current = (async () => {
        try {
          const result = await sendLatest();
          if (!result.ok) {
            conflict.current = true;
            dirty.current = true;
            if (mounted) setStatus("conflict");
            return;
          }
          version = result.version;
          if (mounted) {
            useEditMeta.setState({ version });
            if (dirty.current) schedule(0);
            else setStatus("saved");
          }
        } catch {
          dirty.current = true;
          if (mounted) {
            setStatus("error");
            schedule(RETRY_MS);
          }
        } finally {
          inFlight.current = null;
        }
      })();
      return inFlight.current;
    };
    runRef.current = run;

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
      dirty.current = true;
      if (conflict.current) return;
      setStatus((s) => (s === "error" ? s : "pending"));
      schedule(DEBOUNCE_MS);
    });

    return () => {
      mounted = false;
      unsubscribe();
      if (timer.current) clearTimeout(timer.current);
      // Leaving the editor inside the app: send what's left, best effort.
      void Promise.resolve(inFlight.current)
        .then(() => {
          if (dirty.current && !conflict.current) return sendLatest();
        })
        .catch(() => undefined);
    };
  }, [sessionId, ready]);

  const flush = useCallback(async () => {
    // Keep saving until nothing is left (a change can land mid-request).
    for (let i = 0; i < 5; i++) {
      if (conflict.current) return false;
      if (inFlight.current) await inFlight.current;
      else if (dirty.current) await runRef.current();
      else return true;
    }
    return !dirty.current && !conflict.current;
  }, []);

  useUnloadWarning(status !== "saved");
  return { status, flush };
}
