import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { FiArrowLeft, FiCopy, FiInbox, FiLink2 } from "react-icons/fi";
import { Link } from "react-router-dom";
import PageTitle from "@/components/shared/PageTitle";
import { useEntitlements } from "@/hooks/useUsage";
import api from "@/lib/axiosInstance";
import {
  RECORDING_REQUESTS_API,
  RECORDING_REQUESTS_QUERY,
  recordingRequestError,
} from "@/lib/recordingRequests";
import { toast } from "@/lib/toast";

interface RecordingRequest {
  id: string;
  token: string;
  title: string;
  prompt: string;
  expiresAt: string;
  status: "Open" | "Closed" | "Expired" | "Full";
  submissions: {
    id: string;
    guestName: string;
    submittedAt: string;
    recordingSession: { id: string; status: string };
  }[];
}

const INPUT_CLASS =
  "rounded-lg border border-border/50 bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-fg-faint focus:border-fg-faint";

const STATUS_BADGE: Record<RecordingRequest["status"], string> = {
  Open: "bg-success/10 text-success ring-success/25",
  Full: "bg-info/10 text-info ring-info/25",
  Expired: "bg-warning/10 text-warning ring-warning/25",
  Closed: "bg-muted text-fg-subtle ring-border",
};

function RequestCard({
  request,
  onClose,
  closing,
}: {
  request: RecordingRequest;
  onClose: (id: string) => void;
  closing: boolean;
}) {
  const [showLink, setShowLink] = useState(false);
  const expiry = new Date(request.expiresAt);
  const { status, submissions } = request;
  const link = new URL(
    `/recording-request/${request.token}`,
    window.location.origin,
  );

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link.href);
      toast.success("Recording link copied.");
    } catch {
      setShowLink(true);
    }
  }

  return (
    <article className="min-w-0 rounded-xl border border-border/50 bg-primary p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-muted">
          <FiLink2 className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">
              {request.title}
            </h3>
            <span
              className={`rounded-md px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide ring-1 ${STATUS_BADGE[status]}`}
            >
              {status}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-fg-subtle">
            {status === "Open"
              ? `Open until ${expiry.toLocaleDateString()}`
              : `${submissions.length} ${submissions.length === 1 ? "response" : "responses"}`}
          </p>
        </div>
        {(status === "Open" || status === "Full") && (
          <div className="flex shrink-0 items-center gap-1.5">
            {status === "Open" && (
              <button
                type="button"
                onClick={copyLink}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-muted px-3 text-xs font-medium text-foreground transition-opacity hover:opacity-80"
              >
                <FiCopy className="size-3.5" aria-hidden="true" /> Copy link
              </button>
            )}
            <button
              type="button"
              disabled={closing}
              onClick={() => onClose(request.id)}
              className="h-8 cursor-pointer rounded-lg px-3 text-xs font-medium text-fg-muted transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {closing ? "Closing…" : "Close"}
            </button>
          </div>
        )}
      </div>

      {showLink && status === "Open" && (
        <input
          aria-label="Guest recording link"
          readOnly
          value={link.href}
          onFocus={(event) => event.currentTarget.select()}
          className={`mt-3 h-9 w-full ${INPUT_CLASS}`}
        />
      )}

      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-fg-muted">
        {request.prompt}
      </p>

      <div className="mt-4 border-t border-border/50 pt-3">
        <p className="mb-1 text-xs font-medium text-fg-subtle">
          Responses
          {submissions.length > 0 && (
            <span className="ml-1 tabular-nums">· {submissions.length}</span>
          )}
        </p>
        {submissions.length === 0 ? (
          <p className="py-1 text-sm text-fg-subtle">No responses yet.</p>
        ) : (
          <ul className="-mx-2">
            {submissions.map(
              ({ id, guestName, submittedAt, recordingSession }) => (
                <li key={id}>
                  <Link
                    to={`/dashboard/project/screen/${recordingSession.id}`}
                    className="flex min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors hover:bg-muted"
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-xs font-semibold text-fg-muted uppercase">
                      {guestName.trim().charAt(0) || "?"}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {guestName}
                    </span>
                    <span
                      className={`shrink-0 text-xs ${
                        recordingSession.status === "FAILED"
                          ? "text-danger"
                          : "text-fg-subtle"
                      }`}
                    >
                      {recordingSession.status === "READY"
                        ? new Date(submittedAt).toLocaleDateString()
                        : recordingSession.status === "FAILED"
                          ? "Processing failed"
                          : "Processing…"}
                    </span>
                  </Link>
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    </article>
  );
}

const RequestSkeleton = () => (
  <div className="rounded-xl border border-border/50 bg-primary p-4">
    <div className="flex items-center gap-3">
      <div className="skeleton-shimmer size-10 rounded-lg" />
      <div className="flex-1 space-y-2">
        <div className="skeleton-shimmer h-3.5 w-1/2 rounded" />
        <div className="skeleton-shimmer h-3 w-1/3 rounded" />
      </div>
    </div>
    <div className="skeleton-shimmer mt-4 h-3 w-full rounded" />
    <div className="skeleton-shimmer mt-2 h-3 w-2/3 rounded" />
  </div>
);

const EmptyRequests = () => (
  <div className="flex flex-col items-center justify-center rounded-xl border border-border/50 bg-primary px-6 py-12 text-center">
    <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-fg-muted">
      <FiInbox className="size-4" aria-hidden="true" />
    </span>
    <h3 className="mt-4 text-sm font-semibold text-foreground">
      No requests yet
    </h3>
    <p className="mt-1 max-w-xs text-sm leading-6 text-fg-muted">
      Create a request, then share its link. Guests record or upload a video
      without an account, and their responses show up here.
    </p>
  </div>
);

export default function RecordingRequestsPage() {
  const queryClient = useQueryClient();
  const { data: entitlements } = useEntitlements();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const list = useQuery({
    queryKey: RECORDING_REQUESTS_QUERY,
    queryFn: async () =>
      (await api.get<{ data: RecordingRequest[] }>(RECORDING_REQUESTS_API)).data
        .data,
    refetchInterval: (query) => (query.state.data?.length ? 10000 : false),
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: RECORDING_REQUESTS_QUERY });
  const create = useMutation({
    mutationFn: (input: { title: string; prompt: string }) =>
      api.post(RECORDING_REQUESTS_API, input),
    onSuccess: async () => {
      setTitle("");
      setPrompt("");
      await refresh();
      toast.success("Recording request created.");
    },
    onError: (error) =>
      toast.error(
        recordingRequestError(error, "Could not create the request."),
      ),
  });
  const close = useMutation({
    mutationFn: (id: string) =>
      api.post(`${RECORDING_REQUESTS_API}/${id}/close`),
    onSuccess: async () => {
      await refresh();
      toast.success("Recording request closed.");
    },
    onError: (error) =>
      toast.error(recordingRequestError(error, "Could not close the request.")),
  });
  const canUpload = entitlements?.videoUpload;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (title.trim() && prompt.trim() && canUpload === true)
      create.mutate({ title, prompt });
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-2 pb-8">
      <PageTitle title="Recording requests" />
      <div className="space-y-3">
        <Link
          to="/dashboard/project"
          className="inline-flex w-fit items-center gap-1.5 text-sm text-fg-subtle transition-colors hover:text-foreground"
        >
          <FiArrowLeft className="size-4" aria-hidden="true" /> Projects
        </Link>
        <header className="space-y-1">
          <h1 className="text-xl font-semibold text-foreground">
            Recording requests
          </h1>
          <p className="text-sm text-fg-muted">
            Send a link so guests can record or upload a response on their own
            time.
          </p>
        </header>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <form
          onSubmit={submit}
          className="flex flex-col gap-4 rounded-xl border border-border/50 bg-primary p-4 lg:sticky lg:top-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              New request
            </h2>
            <p className="mt-0.5 text-xs leading-5 text-fg-subtle">
              Guests see the title and prompt before they record.
            </p>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-fg-muted">Title</span>
            <input
              required
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
              placeholder="Customer story for the launch page"
              className={`h-9 ${INPUT_CLASS}`}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between text-xs font-medium text-fg-muted">
              Prompt
              <span className="font-normal tabular-nums text-fg-faint">
                {prompt.length}/2000
              </span>
            </span>
            <textarea
              required
              rows={5}
              maxLength={2000}
              value={prompt}
              onChange={(event) => setPrompt(event.currentTarget.value)}
              placeholder="Tell us how you use the product and what changed for your team. Keep it under two minutes."
              className={`resize-y py-2 leading-6 ${INPUT_CLASS}`}
            />
          </label>
          {canUpload === false && (
            <p className="rounded-lg bg-muted px-3 py-2 text-xs leading-5 text-fg-muted">
              Creating recording requests requires Pro, including on your own infrastructure.
            </p>
          )}
          <button
            type="submit"
            disabled={
              canUpload !== true ||
              !title.trim() ||
              !prompt.trim() ||
              create.isPending
            }
            className="h-9 cursor-pointer rounded-lg bg-brand px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {create.isPending ? "Creating…" : "Create request"}
          </button>
        </form>

        <section
          className="flex min-w-0 flex-col gap-3"
          aria-label="Your requests"
        >
          {list.isPending && (
            <>
              <RequestSkeleton />
              <RequestSkeleton />
            </>
          )}
          {list.isError && (
            <p
              role="alert"
              className="rounded-xl border border-border/50 bg-primary p-4 text-sm text-danger"
            >
              {recordingRequestError(
                list.error,
                "Could not load your requests.",
              )}
            </p>
          )}
          {list.data?.length === 0 && <EmptyRequests />}
          {list.data?.map((request) => (
            <RequestCard
              key={request.id}
              request={request}
              onClose={close.mutate}
              closing={close.isPending && close.variables === request.id}
            />
          ))}
        </section>
      </div>
    </main>
  );
}
