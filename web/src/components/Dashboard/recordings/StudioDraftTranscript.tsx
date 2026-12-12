import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import api from "@/lib/axiosInstance";

interface DraftLine {
  startMs: number;
  speaker: string;
  text: string;
}

function formatPosition(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function StudioDraftTranscript({
  sessionId,
}: {
  sessionId: string;
}) {
  const [open, setOpen] = useState(false);
  const { data, isPending, isError } = useQuery({
    queryKey: ["studio-draft-transcript", sessionId],
    enabled: open,
    refetchInterval: 8000,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await api.get<{ data: { lines: DraftLine[] } }>(
        `/recording/studio/${sessionId}/draft-transcript`,
        { signal },
      );
      return data.data;
    },
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium text-foreground">
        Draft transcript
      </summary>
      <div className="mt-3 space-y-3 text-sm text-fg-muted">
        {isError ? (
          <p>The draft transcript is unavailable.</p>
        ) : isPending ? (
          <p>Loading transcript.</p>
        ) : !data?.lines.length ? (
          <p>Draft words appear here as audio batches finish.</p>
        ) : (
          data.lines.map((line, index) => (
            <p key={`${line.startMs}-${index}`}>
              <span className="mr-2 tabular-nums">
                {formatPosition(line.startMs)}
              </span>
              <span className="font-medium text-foreground">
                {line.speaker}
              </span>{" "}
              {line.text}
            </p>
          ))
        )}
      </div>
    </details>
  );
}
