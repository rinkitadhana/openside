import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  FiAlertCircle,
  FiCheck,
  FiFilm,
  FiSquare,
  FiUpload,
  FiVideo,
} from "react-icons/fi";
import { useParams } from "react-router-dom";
import PageTitle from "@/components/shared/PageTitle";
import { PutError, putWithProgress } from "@/hooks/useChunkUploader";
import { useGuestVideoCapture } from "@/hooks/useGuestVideoCapture";
import { UPLOAD_ACCEPT, extOf } from "@/hooks/useVideoUpload";
import api from "@/lib/axiosInstance";
import {
  RECORDING_REQUESTS_API,
  recordingRequestError,
} from "@/lib/recordingRequests";

interface RequestPrompt {
  title: string;
  prompt: string;
  maxBytes: number;
}

const INPUT_CLASS =
  "h-9 rounded-lg border border-border/50 bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-fg-faint focus:border-fg-faint disabled:opacity-50";

const CHOICE_CLASS =
  "flex cursor-pointer flex-col items-start gap-3 rounded-xl border border-border/50 bg-background p-4 text-left transition-colors hover:border-fg-faint hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

type Reservation =
  | { id: string; received: true }
  | {
      id: string;
      received: false;
      uploadUrl: string | null;
      contentType: string;
    };

function GuestResponse({
  endpoint,
  request,
}: {
  endpoint: string;
  request: RequestPrompt;
}) {
  const [guestName, setGuestName] = useState("");
  const [response, setResponse] = useState<{
    file: File;
    preview: string;
  } | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<
    "idle" | "preparing" | "uploading" | "submitting" | "received"
  >("idle");
  const reservation = useRef<{ id: string; guestName: string } | null>(null);
  const liveVideo = useRef<HTMLVideoElement>(null);
  const busy = ["preparing", "uploading", "submitting"].includes(stage);
  const file = response?.file;
  const preview = response?.preview;

  function selectFile(selected: File) {
    if (!extOf(selected) || !selected.size) {
      setError("Choose a WebM, MP4, MOV, or MKV video.");
      return;
    }
    if (selected.size > request.maxBytes) {
      setError(
        `The video must be ${request.maxBytes / 1024 ** 2} MB or smaller.`,
      );
      return;
    }
    reservation.current = null;
    setResponse({ file: selected, preview: URL.createObjectURL(selected) });
    setError("");
  }

  const camera = useGuestVideoCapture(request.maxBytes, selectFile);
  useEffect(() => {
    const video = liveVideo.current;
    if (!video || !camera.stream) return;
    video.srcObject = camera.stream;
    return () => {
      video.srcObject = null;
    };
  }, [camera.stream]);

  useEffect(() => {
    if (preview) return () => URL.revokeObjectURL(preview);
  }, [preview]);

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const extension = file && extOf(file);
    const name = guestName.trim();
    if (!file || !name || !extension || busy || camera.state !== "idle") return;
    setError("");
    setProgress(0);
    setStage("preparing");
    try {
      if (reservation.current?.guestName !== name) {
        reservation.current = { id: crypto.randomUUID(), guestName: name };
      }
      const { data } = await api.post<{ data: Reservation }>(
        `${endpoint}/submissions`,
        {
          ...reservation.current,
          extension,
          sizeBytes: file.size,
        },
      );
      const prepared = data.data;
      if (prepared.received === false) {
        if (prepared.uploadUrl) {
          setStage("uploading");
          try {
            await putWithProgress(
              prepared.uploadUrl,
              file,
              prepared.contentType,
              setProgress,
              {
                "If-None-Match": "*",
              },
            );
          } catch (error) {
            // A previous send can reach storage even when its response was lost.
            if (!(error instanceof PutError && error.status === 412)) {
              throw new Error(
                "Could not upload the video. Try sending it again.",
              );
            }
          }
        }
        setStage("submitting");
        await api.post(`${endpoint}/submissions/${prepared.id}/complete`);
      }
      setStage("received");
      setResponse(null);
    } catch (error) {
      setStage("idle");
      setError(
        recordingRequestError(
          error,
          "Could not submit the recording. Try again.",
        ),
      );
    }
  }

  if (stage === "received") {
    return (
      <div
        role="status"
        className="flex flex-col items-center py-6 text-center"
      >
        <span className="flex size-10 items-center justify-center rounded-lg bg-success/10 text-success ring-1 ring-success/25">
          <FiCheck className="size-5" aria-hidden="true" />
        </span>
        <p className="mt-4 text-sm font-semibold text-foreground">
          Recording sent
        </p>
        <p className="mt-1 max-w-xs text-sm leading-6 text-fg-muted">
          Thanks! The person who asked for it can watch your response now. You
          can close this page.
        </p>
      </div>
    );
  }

  const canSelect = !busy && camera.state === "idle";
  const maxMb = request.maxBytes / 1024 ** 2;
  const showChoices = !camera.stream && !file;

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-fg-muted">Your name</span>
        <input
          autoComplete="name"
          required
          maxLength={100}
          value={guestName}
          disabled={busy}
          placeholder="So they know who it's from"
          onChange={(event) => setGuestName(event.currentTarget.value)}
          className={INPUT_CLASS}
        />
      </label>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-fg-muted">Your video</span>

        {showChoices && (
          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={!canSelect}
              onClick={() => {
                setError("");
                void camera.start();
              }}
              className={CHOICE_CLASS}
            >
              <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-fg-muted">
                <FiVideo className="size-4" aria-hidden="true" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-foreground">
                  {camera.state === "starting"
                    ? "Starting camera…"
                    : "Record with camera"}
                </span>
                <span className="mt-0.5 block text-xs text-fg-subtle">
                  Record right here in your browser
                </span>
              </span>
            </button>
            <label className={CHOICE_CLASS} aria-disabled={!canSelect}>
              <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-fg-muted">
                <FiUpload className="size-4" aria-hidden="true" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-foreground">
                  Upload a video
                </span>
                <span className="mt-0.5 block text-xs text-fg-subtle">
                  MP4, MOV, WebM or MKV, up to {maxMb} MB
                </span>
              </span>
              <input
                type="file"
                accept={UPLOAD_ACCEPT}
                disabled={!canSelect}
                aria-label="Choose video"
                className="sr-only"
                onChange={(event) => {
                  const selected = event.currentTarget.files?.[0];
                  if (selected) selectFile(selected);
                  event.currentTarget.value = "";
                }}
              />
            </label>
          </div>
        )}

        {camera.stream && (
          <div className="relative overflow-hidden rounded-xl bg-black">
            <video
              ref={liveVideo}
              autoPlay
              muted
              playsInline
              aria-label="Live camera preview"
              className="aspect-video w-full object-contain"
            />
            {camera.state === "recording" && (
              <span
                role="status"
                className="absolute top-3 left-3 flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-xs font-semibold text-white"
              >
                <span className="size-2 animate-pulse rounded-full bg-danger" />
                Recording
              </span>
            )}
            <div className="absolute inset-x-0 bottom-0 flex justify-center p-3">
              {camera.state === "recording" ? (
                <button
                  type="button"
                  onClick={camera.stop}
                  className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-danger px-4 text-sm font-medium text-white transition-opacity hover:opacity-90"
                >
                  <FiSquare
                    className="size-3.5 fill-current"
                    aria-hidden="true"
                  />
                  Stop recording
                </button>
              ) : (
                <span className="rounded-md bg-black/60 px-2 py-1 text-xs text-white">
                  {camera.state === "stopping"
                    ? "Finishing recording…"
                    : "Starting camera…"}
                </span>
              )}
            </div>
          </div>
        )}

        {file && !camera.stream && (
          <div className="overflow-hidden rounded-xl border border-border/50 bg-background">
            {preview && (
              <video
                src={preview}
                controls
                playsInline
                preload="metadata"
                aria-label="Response preview"
                className="aspect-video w-full bg-black object-contain"
              />
            )}
            <div className="flex items-center gap-3 p-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-muted">
                <FiFilm className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">
                  {file.name}
                </p>
                <p className="text-xs tabular-nums text-fg-subtle">
                  {(file.size / 1024 ** 2).toFixed(1)} MB
                </p>
              </div>
              <button
                type="button"
                disabled={!canSelect}
                onClick={() => {
                  reservation.current = null;
                  setResponse(null);
                  setError("");
                }}
                className="h-8 shrink-0 cursor-pointer rounded-lg bg-muted px-3 text-xs font-medium text-foreground transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Replace
              </button>
            </div>
          </div>
        )}
      </div>

      {(error || (camera.error && !file)) && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          <FiAlertCircle
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          {error || camera.error}
        </p>
      )}

      {busy ? (
        <div role="status" className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs text-fg-muted">
            <span>
              {stage === "preparing"
                ? "Preparing your upload…"
                : stage === "uploading"
                  ? "Uploading video…"
                  : "Sending your response…"}
            </span>
            {stage === "uploading" && (
              <span className="tabular-nums">
                {Math.round(progress * 100)}%
              </span>
            )}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-brand transition-[width]"
              style={{
                width: `${stage === "uploading" ? Math.round(progress * 100) : stage === "submitting" ? 100 : 5}%`,
              }}
            />
          </div>
        </div>
      ) : (
        <button
          type="submit"
          disabled={!file || !guestName.trim() || !canSelect}
          className="h-10 w-full cursor-pointer rounded-lg bg-brand px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Send recording
        </button>
      )}
    </form>
  );
}

export default function GuestRecordingPage() {
  const { token } = useParams<{ token: string }>();
  const endpoint = `${RECORDING_REQUESTS_API}/public/${encodeURIComponent(token ?? "")}`;
  const request = useQuery({
    queryKey: ["public-recording-request", token],
    queryFn: async () =>
      (await api.get<{ data: RequestPrompt }>(endpoint)).data.data,
    retry: false,
    refetchOnWindowFocus: false,
  });

  return (
    <main className="flex min-h-screen flex-col items-center bg-background px-4 py-10 text-foreground sm:py-16">
      <PageTitle title="Recording request" />
      <a
        href="/"
        className="mb-6 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-foreground"
      >
        <img
          src="/logo/logo-light.png"
          className="h-auto w-5 select-none dark:hidden"
          alt=""
        />
        <img
          src="/logo/logo-dark.png"
          className="hidden h-auto w-5 select-none dark:block"
          alt=""
        />
        Openside
      </a>
      <div className="w-full max-w-xl rounded-2xl border border-border/50 bg-primary p-5 sm:p-6">
        {request.isPending && (
          <div role="status" aria-label="Loading recording request">
            <div className="skeleton-shimmer h-3 w-24 rounded" />
            <div className="skeleton-shimmer mt-3 h-6 w-2/3 rounded" />
            <div className="skeleton-shimmer mt-4 h-3 w-full rounded" />
            <div className="skeleton-shimmer mt-2 h-3 w-4/5 rounded" />
            <div className="skeleton-shimmer mt-8 h-9 w-full rounded-lg" />
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="skeleton-shimmer h-28 rounded-xl" />
              <div className="skeleton-shimmer h-28 rounded-xl" />
            </div>
          </div>
        )}
        {request.isError && (
          <div className="flex flex-col items-center py-6 text-center">
            <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-fg-muted">
              <FiAlertCircle className="size-4" aria-hidden="true" />
            </span>
            <p className="mt-4 text-sm font-semibold text-foreground">
              This link isn't available
            </p>
            <p
              role="alert"
              className="mt-1 max-w-xs text-sm leading-6 text-fg-muted"
            >
              {recordingRequestError(
                request.error,
                "Could not open this recording request.",
              )}
            </p>
          </div>
        )}
        {request.data && (
          <>
            <header className="mb-6 border-b border-border/50 pb-5">
              <p className="text-xs font-medium text-fg-subtle">
                You've been asked to record a video
              </p>
              <h1 className="mt-1.5 break-words text-xl font-semibold tracking-tight text-foreground">
                {request.data.title}
              </h1>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-fg-muted">
                {request.data.prompt}
              </p>
            </header>
            <GuestResponse
              key={token}
              endpoint={endpoint}
              request={request.data}
            />
          </>
        )}
      </div>
      <p className="mt-6 text-xs text-fg-faint">
        No account needed.
      </p>
    </main>
  );
}
