import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { FiClock, FiCopy, FiExternalLink, FiMessageSquare, FiX } from "react-icons/fi";
import { toast } from "@/lib/toast";
import { formatTime } from "./cutMath";
import EditReviewComments from "./EditReviewComments";
import { useEditMeta } from "./editorStore";
import {
  editReviewsKey,
  publishEditReview,
  restoreEditVersion,
  reviewError,
  revokeEditReview,
  useEditReviews,
  useEditVersions,
} from "./useEditReviewApi";
import { useExports } from "./useEditorApi";

const action =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-muted px-2.5 text-xs font-medium text-foreground hover:opacity-80 disabled:opacity-50";
const primaryAction =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-foreground px-2.5 text-xs font-medium text-background hover:opacity-85 disabled:opacity-50";

type ReviewPanelProps = {
  sessionId: string;
  editId: string;
  flush: () => Promise<boolean>;
  onOpen: () => void;
};

function ReviewLinks({ sessionId, editId }: Pick<ReviewPanelProps, "sessionId" | "editId">) {
  const queryClient = useQueryClient();
  const { data: exports = [], isError: exportsFailed } = useExports(sessionId, editId);
  const reviews = useEditReviews(sessionId, editId);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const reviewed = new Set(reviews.data?.filter(({ token }) => token).map(({ exportId }) => exportId));
  const eligible = exports.filter(
    (item) =>
      item.status === "READY" &&
      item.format === "mp4" &&
      item.quality != null &&
      !!item.durationMs &&
      !reviewed.has(item.id),
  );
  const exportId = eligible.find(({ id }) => id === selected)?.id ?? eligible[0]?.id;

  const changeLink = async (change: () => Promise<void>) => {
    setBusy(true);
    try {
      await change();
      await queryClient.invalidateQueries({ queryKey: editReviewsKey(sessionId, editId) });
    } catch (error) {
      toast.error(reviewError(error, "Could not change the review link."));
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async (path: string) => {
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
      toast.success("Review link copied.");
    } catch {
      toast.error("Open the review to copy its URL.");
    }
  };

  if (reviews.isPending) return <p role="status" className="text-sm text-fg-muted">Loading review links…</p>;
  if (reviews.isError) {
    return <p role="alert" className="text-sm text-danger">Could not load review links. <button type="button" className="cursor-pointer underline" onClick={() => void reviews.refetch()}>Try again</button></p>;
  }

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Review links</h3>
      {eligible.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 space-y-1 text-xs font-medium">
            <span>Choose a finished export</span>
            <select
              value={exportId}
              onChange={(event) => setSelected(event.target.value)}
              disabled={busy}
              className="block h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-xs text-foreground"
            >
              {eligible.map((item) => (
                <option key={item.id} value={item.id}>
                  Version {item.editVersion} · {item.quality}p · {new Date(item.createdAt).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!exportId || busy}
            onClick={() => {
              if (exportId) void changeLink(() => publishEditReview(sessionId, editId, exportId));
            }}
            className={primaryAction}
          >
            Create review link
          </button>
        </div>
      ) : (
        <p className="text-xs text-fg-muted">
          {exportsFailed ? "Could not load finished exports." : "Export this edit to share a new review."}
        </p>
      )}
      {reviews.data?.map((review) => {
        const path = review.token ? `/review/${review.token}` : null;
        return (
          <div key={review.exportId} className="overflow-hidden rounded-lg border border-border">
            <div className="space-y-2 px-3 py-2.5">
              <p className="text-xs font-medium">
                Version {review.export.editVersion} · {review.export.quality}p · {formatTime(review.export.durationMs, false)}
              </p>
              {path ? (
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={action} onClick={() => void copyLink(path)}>
                    <FiCopy aria-hidden="true" className="size-3.5" /> Copy link
                  </button>
                  <a href={path} target="_blank" rel="noreferrer" className={action}>
                    <FiExternalLink aria-hidden="true" className="size-3.5" /> Open review
                  </a>
                  <button type="button" className={action} disabled={busy} onClick={() =>
                    void changeLink(() => revokeEditReview(sessionId, editId, review.exportId))
                  }>
                    Revoke link
                  </button>
                </div>
              ) : (
                <p className="text-xs text-fg-muted">Link revoked</p>
              )}
            </div>
            <details className="border-t border-border">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium">
                {review.comments.length} {review.comments.length === 1 ? "comment" : "comments"}
              </summary>
              <EditReviewComments comments={review.comments} />
            </details>
          </div>
        );
      })}
    </div>
  );
}

function VersionHistory({
  sessionId,
  editId,
  flush,
  onRestoring,
}: Omit<ReviewPanelProps, "onOpen"> & { onRestoring: (value: boolean) => void }) {
  const version = useEditMeta((state) => state.version);
  const { data, isPending, isError, refetch } = useEditVersions(sessionId, editId, version);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const restore = async (target: number) => {
    setBusy(true);
    onRestoring(true);
    try {
      if (!(await flush())) {
        toast.error("Save the current edit before restoring a version.");
        return;
      }
      await restoreEditVersion(sessionId, editId, target, useEditMeta.getState().version);
      window.location.reload();
    } catch (error) {
      toast.error(reviewError(error, "Could not restore this version."));
    } finally {
      setBusy(false);
      onRestoring(false);
    }
  };

  return (
    <section aria-labelledby="edit-history-heading" className="space-y-3">
      <h3 id="edit-history-heading" className="flex items-center gap-2 text-sm font-semibold">
        <FiClock aria-hidden="true" className="size-4" />
        Version history
      </h3>
      {isPending && <p role="status" className="text-xs text-fg-muted">Loading saved versions…</p>}
      {isError && (
        <p role="alert" className="text-xs text-danger">
          Could not load versions. <button type="button" className="cursor-pointer underline" onClick={() => void refetch()}>Try again</button>
        </p>
      )}
      {data && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {data.map((item) => (
            <li key={item.version} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="space-y-0.5">
                <p className="text-xs font-medium">Version {item.version}{item.current && " · Current"}</p>
                <p className="text-xs text-fg-subtle">{new Date(item.savedAt).toLocaleString()}</p>
              </div>
              {!item.current && (confirm === item.version ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button type="button" disabled={busy} className={action} onClick={() => setConfirm(null)}>Cancel</button>
                  <button type="button" disabled={busy} className={primaryAction} onClick={() => void restore(item.version)}>
                    Restore as new version
                  </button>
                </div>
              ) : (
                <button type="button" disabled={busy} className={action} onClick={() => setConfirm(item.version)}>
                  Restore
                </button>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReviewDialog({
  sessionId,
  editId,
  flush,
  onClose,
}: Omit<ReviewPanelProps, "onOpen"> & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [restoring, setRestoring] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="edit-review-heading"
      className="m-auto max-h-[min(740px,90dvh)] w-[min(34rem,calc(100%-2rem))] overflow-auto rounded-xl border border-border bg-background text-foreground shadow-xl backdrop:bg-black/55"
      onCancel={(event) => {
        event.preventDefault();
        if (!restoring) onClose();
      }}
    >
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-background px-4 py-3">
        <h2 id="edit-review-heading" className="text-sm font-semibold">Edit review</h2>
        <button type="button" aria-label="Close edit review" disabled={restoring} onClick={onClose} className={action}>
          <FiX aria-hidden="true" className="size-4" />
        </button>
      </header>
      <div className="space-y-5 p-4">
        <ReviewLinks sessionId={sessionId} editId={editId} />
        <div className="border-t border-border pt-4">
          <VersionHistory sessionId={sessionId} editId={editId} flush={flush} onRestoring={setRestoring} />
        </div>
      </div>
    </dialog>
  );
}

export default function EditReviewPanel({
  sessionId,
  editId,
  flush,
  onOpen,
}: ReviewPanelProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="Review"
        aria-haspopup="dialog"
        onClick={() => {
          onOpen();
          setOpen(true);
        }}
        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-fg-muted hover:bg-muted hover:text-foreground"
      >
        <FiMessageSquare aria-hidden="true" className="size-3.5" />
        <span className="hidden sm:inline">Review</span>
      </button>
      {open && <ReviewDialog sessionId={sessionId} editId={editId} flush={flush} onClose={() => setOpen(false)} />}
    </>
  );
}
