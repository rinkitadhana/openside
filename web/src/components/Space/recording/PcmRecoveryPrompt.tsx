import { useEffect, useId, useRef, useState } from "react";

interface PcmRecoveryPromptProps {
  interrupted: boolean;
  onResume: () => void;
}

export default function PcmRecoveryPrompt({
  interrupted,
  onResume,
}: PcmRecoveryPromptProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [minimized, setMinimized] = useState(false);
  const title = interrupted ? "Resume audio recording" : "Start audio recording";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function minimize() {
    dialogRef.current?.close();
    setMinimized(true);
  }

  return (
    <>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onCancel={minimize}
        className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none items-center justify-center bg-background/95 p-5 text-foreground open:flex backdrop:bg-black/60"
      >
        <div className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border bg-background p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            {interrupted ? "Tap to resume recording" : "Tap to start recording"}
          </h2>
          <p id={descriptionId} className="text-sm text-fg-muted">
            Your microphone is live in the call, but its audio is currently missing from the recording.
          </p>
          <button
            type="button"
            onClick={onResume}
            className="rounded-md bg-brand px-4 py-3 font-semibold text-white"
          >
            {title}
          </button>
          <button type="button" onClick={minimize} className="py-2 text-sm underline">
            Minimize
          </button>
        </div>
      </dialog>
      {minimized && (
        <div role="alert" className="fixed inset-x-3 top-3 z-[100] mx-auto flex max-w-md items-center justify-between gap-3 rounded-md border border-border bg-background p-3 text-sm">
          <span>Your audio is missing from the recording.</span>
          <button
            type="button"
            onClick={onResume}
            className="shrink-0 rounded-md bg-brand px-3 py-2 font-semibold text-white"
          >
            {title}
          </button>
        </div>
      )}
    </>
  );
}
