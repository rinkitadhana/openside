import { formatTime } from "./cutMath";
import type { ReviewComment } from "./useEditReviewApi";

export default function EditReviewComments({
  comments,
  onSeek,
}: {
  comments: ReviewComment[];
  onSeek?: (timeMs: number) => void;
}) {
  if (!comments.length) {
    return <p className="px-4 py-3 text-sm text-fg-muted">No feedback yet.</p>;
  }

  return (
    <ul className="divide-y divide-border" aria-label="Review feedback">
      {comments.map((comment) => {
        const time = formatTime(comment.timeMs, false);
        return (
          <li key={comment.id} className="px-4 py-3">
            <div className="flex items-start gap-2">
              {onSeek ? (
                <button
                  type="button"
                  onClick={() => onSeek(comment.timeMs)}
                  aria-label={`Play from ${time}`}
                  className="shrink-0 cursor-pointer rounded bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums text-foreground underline-offset-2 hover:underline"
                >
                  {time}
                </button>
              ) : (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums text-foreground">
                  {time}
                </span>
              )}
              <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                {comment.authorName}
              </span>
            </div>
            <p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted [overflow-wrap:anywhere]">
              {comment.text}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
