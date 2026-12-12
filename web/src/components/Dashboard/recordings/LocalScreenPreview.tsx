import { useEffect, useRef, useState } from "react";

const LocalScreenPreview = ({
  parts,
  status,
  onError,
}: {
  parts: Blob[];
  status: string;
  onError: () => void;
}) => {
  const [partIndex, setPartIndex] = useState(0);
  const part = parts[partIndex];
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!part || !video) return;
    const url = URL.createObjectURL(part);
    video.src = url;
    return () => URL.revokeObjectURL(url);
  }, [part]);

  return (
    <section className="flex flex-col gap-3">
      <p className="rounded-xl bg-primary px-3.5 py-3 text-sm text-fg-muted ring-1 ring-border/50">
        <span className="font-medium text-foreground">Recording preview.</span>{" "}
        {status}
      </p>
      <div className="overflow-hidden rounded-xl bg-black ring-1 ring-border/50">
        {part && (
          <video
            key={partIndex}
            ref={videoRef}
            controls
            controlsList="nodownload"
            playsInline
            preload="metadata"
            autoPlay={partIndex > 0}
            aria-label="Recording preview"
            className="aspect-video max-h-[65vh] w-full"
            onError={onError}
            onEnded={() => {
              if (partIndex + 1 < parts.length) setPartIndex(partIndex + 1);
            }}
          />
        )}
      </div>
      {parts.length > 1 && (
        <div className="flex flex-wrap gap-2" aria-label="Recording parts">
          {parts.map((_, index) => (
            <button
              key={index}
              type="button"
              aria-pressed={partIndex === index}
              className="rounded-md bg-muted px-3 py-1.5 text-sm text-foreground aria-pressed:ring-1 aria-pressed:ring-brand"
              onClick={() => setPartIndex(index)}
            >
              Part {index + 1}
            </button>
          ))}
        </div>
      )}
    </section>
  );
};

export default LocalScreenPreview;
