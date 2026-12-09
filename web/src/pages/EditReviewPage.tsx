import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { FiClock, FiLoader, FiSend } from "react-icons/fi";
import { useParams } from "react-router-dom";
import { formatTime } from "@/components/Editor/cutMath";
import EditReviewComments from "@/components/Editor/EditReviewComments";
import {
  postEditReviewComment,
  publicReviewKey,
  reviewError,
  usePublicEditReview,
} from "@/components/Editor/useEditReviewApi";
import PageTitle from "@/components/shared/PageTitle";
import VideoPlayer, { type VideoPlayerHandle } from "@/components/shared/VideoPlayer";

const fieldClass =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-fg-subtle";

function EditReview({ token }: { token: string }) {
  const review = usePublicEditReview(token);
  const queryClient = useQueryClient();
  const playerRef = useRef<VideoPlayerHandle>(null);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [authorName, setAuthorName] = useState("");
  const [text, setText] = useState("");
  const [pinnedTime, setPinnedTime] = useState<number | null>(null);
  const comment = useMutation({
    mutationFn: (timeMs: number) =>
      postEditReviewComment(token, {
        authorName: authorName.trim(),
        text: text.trim(),
        timeMs,
      }),
    onSuccess: (created) => {
      queryClient.setQueryData<typeof review.data>(publicReviewKey(token), (data) =>
        data ? { ...data, comments: [...data.comments, created] } : data,
      );
      setText("");
      setPinnedTime(null);
    },
  });

  if (review.isPending) {
    return (
      <div role="status" className="flex min-h-dvh items-center justify-center bg-background text-fg-muted">
        <FiLoader aria-hidden="true" className="mr-2 size-4 animate-spin" />
        Loading review…
      </div>
    );
  }
  if (review.isError || !review.data) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-5 text-center text-foreground">
        <PageTitle title="Edit review" />
        <p role="alert">{reviewError(review.error, "Could not load this review.")}</p>
        <button type="button" className="cursor-pointer text-sm underline" onClick={() => void review.refetch()}>
          Try again
        </button>
      </div>
    );
  }

  const { title, editVersion, durationMs, mediaUrl, comments } = review.data;
  const currentTime = () =>
    Math.max(0, Math.min(durationMs, Math.round((playerRef.current?.getTime() ?? 0) * 1000)));
  const hasPlaybackError = failedSource === mediaUrl;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!comment.isPending && authorName.trim() && text.trim()) {
      comment.mutate(pinnedTime ?? currentTime());
    }
  };

  return (
    <main className="min-h-dvh bg-background px-4 py-6 text-foreground sm:px-8 sm:py-10">
      <PageTitle title={`${title} | Edit review`} />
      <div className="mx-auto max-w-7xl">
        <header className="mb-5 border-b border-border pb-4">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl [overflow-wrap:anywhere]">
            {title}
          </h1>
          <p className="mt-1 text-sm text-fg-muted">
            Version {editVersion} · {formatTime(durationMs, false)}
          </p>
        </header>
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_23rem]">
          <section
            aria-label="Export playback"
            className="relative aspect-video overflow-hidden rounded-xl bg-black"
            onErrorCapture={(event) => {
              if (event.target instanceof HTMLVideoElement) setFailedSource(mediaUrl);
            }}
          >
            {hasPlaybackError ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-sm text-white">
                <p role="alert">Could not play this export.</p>
                <button
                  type="button"
                  disabled={review.isFetching}
                  className="cursor-pointer rounded-md bg-white/15 px-3 py-1.5 disabled:opacity-50"
                  onClick={async () => {
                    const result = await review.refetch();
                    if (result.isSuccess) setFailedSource(null);
                  }}
                >
                  Reload video
                </button>
              </div>
            ) : (
              <VideoPlayer key={mediaUrl} src={mediaUrl} ref={playerRef} />
            )}
          </section>
          <section aria-labelledby="review-feedback-heading" className="overflow-hidden rounded-xl border border-border bg-primary">
            <h2 id="review-feedback-heading" className="border-b border-border px-4 py-3 text-sm font-semibold">
              Feedback
            </h2>
            <form onSubmit={submit} className="space-y-3 border-b border-border p-4">
              <label className="block space-y-1 text-xs font-medium">
                <span>Your name</span>
                <input autoComplete="name" required maxLength={80} value={authorName} onChange={(event) => setAuthorName(event.target.value)} className={fieldClass} />
              </label>
              <label className="block space-y-1 text-xs font-medium">
                <span>Comment</span>
                <textarea
                  required
                  rows={3}
                  maxLength={2000}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder="What should change at this point?"
                  className={fieldClass}
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPinnedTime(currentTime())}
                  disabled={hasPlaybackError || comment.isPending}
                  title="Capture the current playback time"
                  className="flex cursor-pointer items-center gap-1.5 rounded-md bg-muted px-2 py-1.5 text-xs font-medium text-foreground hover:opacity-80 disabled:opacity-50"
                >
                  <FiClock aria-hidden="true" className="size-3.5" />
                  {pinnedTime === null ? "Pin timestamp" : `Pinned at ${formatTime(pinnedTime, false)}`}
                </button>
                <button
                  type="submit"
                  disabled={comment.isPending || !authorName.trim() || !text.trim()}
                  className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-foreground px-3 py-2 text-xs font-medium text-background hover:opacity-85 disabled:opacity-50"
                >
                  <FiSend aria-hidden="true" className="size-3.5" /> Post comment
                </button>
              </div>
              {comment.isError && (
                <p role="alert" className="text-xs text-danger">
                  {reviewError(comment.error, "Could not post your comment.")}
                </p>
              )}
            </form>
            <div className="max-h-[28rem] overflow-auto">
              <EditReviewComments comments={comments} onSeek={(timeMs) => playerRef.current?.playFrom(timeMs / 1000)} />
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

export default function EditReviewPage() {
  const { token = "" } = useParams<{ token: string }>();
  return (
    <>
      <meta name="referrer" content="no-referrer" />
      <meta name="robots" content="noindex, nofollow" />
      <EditReview key={token} token={token} />
    </>
  );
}
