import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { FiArrowLeft, FiCopy, FiLink2 } from "react-icons/fi";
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
  const { status } = request;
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
    <article className="min-w-0 rounded-xl border border-border bg-muted/30 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words text-base font-semibold">
            {request.title}
          </h3>
          <p className="mt-1 text-xs text-fg-muted">
            {status === "Open"
              ? `Open until ${expiry.toLocaleDateString()}`
              : status}
          </p>
        </div>
        {(status === "Open" || status === "Full") && (
          <div className="flex items-center gap-3 text-sm">
            {status === "Open" && (
              <button
                type="button"
                onClick={copyLink}
                className="inline-flex cursor-pointer items-center gap-2 font-medium hover:underline"
              >
                <FiCopy aria-hidden="true" /> Copy link
              </button>
            )}
            <button
              type="button"
              disabled={closing}
              onClick={() => onClose(request.id)}
              className="cursor-pointer text-fg-muted hover:underline disabled:opacity-50"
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
          className="mt-3 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
        />
      )}
      <p className="mt-3 whitespace-pre-wrap break-words text-sm text-fg-muted">
        {request.prompt}
      </p>
      <div className="mt-4 border-t border-border pt-3">
        {request.submissions.length === 0 ? (
          <p className="text-sm text-fg-muted">No submissions yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {request.submissions.map(
              ({ id, guestName, submittedAt, recordingSession }) => (
                <li key={id} className="py-2">
                  <Link
                    to={`/dashboard/project/screen/${recordingSession.id}`}
                    className="flex min-w-0 items-center justify-between gap-3 text-sm hover:underline"
                  >
                    <span className="truncate font-medium">{guestName}</span>
                    <span className="shrink-0 text-xs text-fg-muted">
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
      <Link
        to="/dashboard/project"
        className="inline-flex w-fit items-center gap-2 text-sm text-fg-muted hover:text-foreground"
      >
        <FiArrowLeft aria-hidden="true" /> Projects
      </Link>
      <header>
        <h1 className="text-xl font-semibold text-foreground">
          Recording requests
        </h1>
        <p className="mt-1 text-sm text-fg-muted">
          Send a link so guests can record or upload a response on their own
          time.
        </p>
      </header>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <form
          onSubmit={submit}
          className="flex h-fit flex-col gap-4 rounded-xl border border-border bg-muted/30 p-4 sm:p-5"
        >
          <h2 className="flex items-center gap-2 font-semibold">
            <FiLink2 aria-hidden="true" /> New request
          </h2>
          <label className="grid gap-1.5 text-sm font-medium">
            Title
            <input
              required
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
              className="rounded-md border border-border bg-background px-3 py-2 font-normal"
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Prompt
            <textarea
              required
              rows={5}
              maxLength={2000}
              value={prompt}
              onChange={(event) => setPrompt(event.currentTarget.value)}
              className="resize-y rounded-md border border-border bg-background px-3 py-2 font-normal"
            />
          </label>
          {canUpload === false && (
            <p className="text-sm text-fg-muted">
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
            className="w-fit cursor-pointer rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-80 disabled:opacity-50"
          >
            {create.isPending ? "Creating…" : "Create request"}
          </button>
        </form>
        <section
          className="flex min-w-0 flex-col gap-3"
          aria-label="Your requests"
        >
          {list.isPending && (
            <p role="status" className="text-sm text-fg-muted">
              Loading requests…
            </p>
          )}
          {list.isError && (
            <p role="alert" className="text-sm text-fg-muted">
              {recordingRequestError(
                list.error,
                "Could not load your requests.",
              )}
            </p>
          )}
          {list.data?.length === 0 && (
            <p className="rounded-xl border border-border p-5 text-sm text-fg-muted">
              Your requests and guest responses will appear here.
            </p>
          )}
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
