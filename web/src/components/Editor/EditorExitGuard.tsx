import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import type { useAutosave } from "./useAutosave";

type Autosave = ReturnType<typeof useAutosave>;

export default function EditorExitGuard({ autosave }: { autosave: Autosave }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!autosave.hasUnsavedChanges()) return false;
    return (
      currentLocation.pathname !== nextLocation.pathname ||
      new URLSearchParams(currentLocation.search).get("edit") !==
        new URLSearchParams(nextLocation.search).get("edit")
    );
  });
  if (blocker.state !== "blocked") return null;
  return (
    <ExitDialog
      autosave={autosave}
      leave={blocker.proceed}
      stay={blocker.reset}
    />
  );
}

function ExitDialog({
  autosave: { flush, status, discard, setRetryPaused },
  leave,
  stay,
}: {
  autosave: Autosave;
  leave: () => void;
  stay: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    setRetryPaused(true);
    return () => {
      element?.close();
      setRetryPaused(false);
    };
  }, [setRetryPaused]);

  useEffect(() => {
    let active = true;
    void flush().then((saved) => {
      if (!active) return;
      if (saved) leave();
      else setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [attempt, flush, leave]);

  const conflict = status === "conflict";
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        stay();
      }}
      aria-labelledby="editor-exit-title"
      aria-describedby="editor-exit-detail"
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-xl border border-border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/55"
    >
      <h2
        id="editor-exit-title"
        className="text-base font-semibold"
        aria-live="polite"
      >
        {!failed
          ? "Saving changes…"
          : conflict
            ? "This edit changed in another tab"
            : "Couldn’t save changes"}
      </h2>
      <p id="editor-exit-detail" className="mt-2 text-sm text-fg-muted">
        {!failed
          ? "You’ll leave once your changes are saved."
          : conflict
            ? "Your changes are still here. Leaving will discard them and keep the newer version."
            : "Check your connection and try again. Your changes are still in this tab."}
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2 text-sm">
        <button
          type="button"
          onClick={stay}
          className="cursor-pointer rounded-lg border border-border px-3 py-2 hover:bg-muted"
        >
          Keep editing
        </button>
        {failed && (
          <>
            <button
              type="button"
              className="cursor-pointer rounded-lg px-3 py-2 text-destructive hover:bg-muted"
              onClick={() => {
                discard();
                leave();
              }}
            >
              Discard changes
            </button>
            {!conflict && (
              <button
                type="button"
                className="cursor-pointer rounded-lg bg-foreground px-3 py-2 text-background"
                onClick={() => {
                  setFailed(false);
                  setAttempt((value) => value + 1);
                }}
              >
                Retry save
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
