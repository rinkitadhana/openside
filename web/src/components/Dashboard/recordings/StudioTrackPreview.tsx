import { useState } from "react";
import { FiLoader } from "react-icons/fi";
import {
  type StudioPreviewPart,
  useStudioPreviewUrl,
} from "@/hooks/useStudioPreview";

function positionLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const StudioTrackPreview = ({
  spaceId,
  sessionId,
  parts,
}: {
  spaceId: string;
  sessionId: string;
  parts: StudioPreviewPart[];
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const index = Math.max(
    0,
    parts.findIndex((part) => part.id === selectedId),
  );
  const current = parts[index];
  const previous = parts[index - 1];
  const next = parts[index + 1];
  const {
    data: url,
    isError,
    isPending,
  } = useStudioPreviewUrl(spaceId, sessionId, current?.id ?? "");
  const [failedId, setFailedId] = useState<string | null>(null);
  const gap = current
    ? current.startMs - (previous ? previous.startMs + previous.durationMs : 0)
    : 0;

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-fg-muted">
        Track preview. The final video is preparing in the background.
      </p>
      <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-black text-sm text-white/75 ring-1 ring-border/50">
        {isError || (current && failedId === current.id) ? (
          <p className="px-4 text-center">
            This segment is unavailable. Choose another segment or wait for the
            final video.
          </p>
        ) : url ? (
          <video
            key={current.id}
            src={url}
            controls
            controlsList="nodownload"
            autoPlay={selectedId !== null}
            playsInline
            aria-label="Studio track preview"
            className="h-full w-full"
            onError={() => setFailedId(current.id)}
            onEnded={() => {
              if (next) setSelectedId(next.id);
            }}
            onTimeUpdate={(event) => {
              if (
                next &&
                next.startMs > current.startMs &&
                event.currentTarget.currentTime * 1000 >=
                  next.startMs - current.startMs
              ) {
                setSelectedId(next.id);
              }
            }}
          />
        ) : isPending ? (
          <p className="flex items-center gap-2">
            <FiLoader className="size-4 animate-spin" /> Loading segment
          </p>
        ) : null}
      </div>
      {gap > 1000 && (
        <p className="text-xs text-fg-muted">
          Preview gap from {positionLabel(current.startMs - gap)} to{" "}
          {positionLabel(current.startMs)}.
        </p>
      )}
      <nav
        aria-label="Preview segments"
        className="flex max-h-28 flex-wrap gap-2 overflow-y-auto"
      >
        {parts.map((part) => (
          <button
            key={part.id}
            type="button"
            aria-pressed={part.id === current?.id}
            aria-label={`Play segment at ${positionLabel(part.startMs)}`}
            className="h-fit rounded-md bg-muted px-3 py-1.5 text-xs font-medium tabular-nums text-foreground aria-pressed:ring-1 aria-pressed:ring-brand"
            onClick={() => setSelectedId(part.id)}
          >
            {positionLabel(part.startMs)}
          </button>
        ))}
      </nav>
    </section>
  );
};

export default StudioTrackPreview;
