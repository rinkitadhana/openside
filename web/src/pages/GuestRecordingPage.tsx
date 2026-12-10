import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FiCheckCircle, FiSquare, FiUpload, FiVideo } from "react-icons/fi";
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
        className="flex items-start gap-3 rounded-xl border border-border bg-muted p-4"
      >
        <FiCheckCircle
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-brand"
        />
        <div>
          <p className="font-semibold">Recording submitted</p>
          <p className="mt-1 text-sm text-fg-muted">
            The person who requested it can find your response in Projects.
          </p>
        </div>
      </div>
    );
  }

  const canSelect = !busy && camera.state === "idle";
  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <label className="grid gap-1.5 text-sm font-medium">
        Your name
        <input
          autoComplete="name"
          required
          maxLength={100}
          value={guestName}
          disabled={busy}
          onChange={(event) => setGuestName(event.currentTarget.value)}
          className="rounded-md border border-border bg-background px-3 py-2 font-normal"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {camera.state === "recording" ? (
          <button
            type="button"
            onClick={camera.stop}
            className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white"
          >
            <FiSquare aria-hidden="true" /> Stop recording
          </button>
        ) : (
          <button
            type="button"
            disabled={!canSelect}
            onClick={() => {
              setError("");
              void camera.start();
            }}
            className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm font-medium hover:opacity-80 disabled:opacity-50"
          >
            <FiVideo aria-hidden="true" />{" "}
            {camera.state === "starting"
              ? "Starting camera…"
              : camera.state === "stopping"
                ? "Finishing recording…"
                : file
                  ? "Record again"
                  : "Record with camera"}
          </button>
        )}
        <label
          className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm font-medium hover:opacity-80 focus-within:outline aria-disabled:opacity-50"
          aria-disabled={!canSelect}
        >
          <FiUpload aria-hidden="true" /> Choose video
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
      {camera.stream && (
        <div>
          <video
            ref={liveVideo}
            autoPlay
            muted
            playsInline
            aria-label="Live camera preview"
            className="aspect-video w-full rounded-lg bg-black object-contain"
          />
          {camera.state === "recording" && (
            <p role="status" className="mt-2 text-sm font-medium">
              Recording in progress
            </p>
          )}
        </div>
      )}
      {file && !camera.stream && (
        <div>
          {preview && (
            <video
              src={preview}
              controls
              playsInline
              preload="metadata"
              aria-label="Response preview"
              className="aspect-video w-full rounded-lg bg-black object-contain"
            />
          )}
          <p className="mt-2 break-words text-sm text-fg-muted">{file.name}</p>
        </div>
      )}
      <p className="text-xs text-fg-muted">
        MP4, MOV, WebM, or MKV · up to {request.maxBytes / 1024 ** 2} MB
      </p>
      {(error || (camera.error && !file)) && (
        <p role="alert" className="text-sm text-fg-muted">
          {error || camera.error}
        </p>
      )}
      <button
        type="submit"
        disabled={!file || !guestName.trim() || !canSelect}
        className="w-fit cursor-pointer rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-80 disabled:opacity-50"
      >
        Send recording
      </button>
      {busy && (
        <div role="status" className="grid gap-2 text-sm text-fg-muted">
          {stage === "preparing"
            ? "Preparing your upload…"
            : stage === "uploading"
              ? `Uploading video… ${Math.round(progress * 100)}%`
              : "Submitting your response…"}
          {stage === "uploading" && (
            <progress
              value={progress}
              max={1}
              aria-label="Upload progress"
              className="w-full accent-brand"
            />
          )}
        </div>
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
    <main className="min-h-screen bg-background px-4 py-10 text-foreground sm:py-16">
      <PageTitle title="Recording request" />
      <div className="mx-auto max-w-2xl rounded-xl border border-border bg-muted/30 p-5 sm:p-8">
        <div className="mb-5 flex items-center gap-2 text-sm font-semibold text-fg-muted">
          <FiVideo aria-hidden="true" /> OpenSide
        </div>
        {request.isPending && (
          <p role="status" className="text-sm text-fg-muted">
            Loading recording request…
          </p>
        )}
        {request.isError && (
          <p role="alert" className="text-sm text-fg-muted">
            {recordingRequestError(
              request.error,
              "Could not open this recording request.",
            )}
          </p>
        )}
        {request.data && (
          <>
            <header className="mb-6 border-b border-border pb-5">
              <h1 className="break-words text-2xl font-semibold">
                {request.data.title}
              </h1>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-muted">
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
    </main>
  );
}
