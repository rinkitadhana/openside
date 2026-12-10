import { useEffect, useRef, useState } from "react";
import {
  getSupportedVideoMimeTypes,
  startRecorderWithFallback,
} from "@/lib/recorderCodecs";

type CaptureState = "idle" | "starting" | "recording" | "stopping";

export function useGuestVideoCapture(
  maxBytes: number,
  onCaptured: (file: File) => void,
) {
  const [state, setState] = useState<CaptureState>("idle");
  const [error, setError] = useState("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const mounted = useRef(false);
  const activeStream = useRef<MediaStream | null>(null);
  const activeRecorder = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const recorder = activeRecorder.current;
      activeRecorder.current = null;
      if (recorder) {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        recorder.onerror = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      activeStream.current?.getTracks().forEach((track) => track.stop());
      activeStream.current = null;
    };
  }, []);

  function stop() {
    const recorder = activeRecorder.current;
    if (recorder && recorder.state !== "inactive") {
      setState("stopping");
      recorder.stop();
    }
  }

  async function start() {
    if (state !== "idle") return;
    setError("");
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError(
        "Camera recording is unavailable in this browser. You can choose a video file.",
      );
      return;
    }
    setState("starting");
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      });
    } catch {
      if (mounted.current) {
        setError(
          "Could not access your camera and microphone. Check permissions or choose a video file.",
        );
        setState("idle");
      }
      return;
    }
    if (!mounted.current) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }

    activeStream.current = media;
    setStream(media);
    const chunks: Blob[] = [];
    let size = 0;
    let tooLarge = false;
    let finished = false;
    function finish() {
      if (finished) return false;
      finished = true;
      activeRecorder.current = null;
      activeStream.current = null;
      media.getTracks().forEach((track) => track.stop());
      setStream(null);
      setState("idle");
      return true;
    }

    const started = startRecorderWithFallback({
      stream: media,
      candidates: getSupportedVideoMimeTypes(),
      recorderOptions: {
        videoBitsPerSecond: 1_600_000,
        audioBitsPerSecond: 96000,
      },
      timesliceMs: 1000,
      handlers: {
        onActiveRecorder: (recorder, candidate) => {
          activeRecorder.current = recorder;
          recorder.onstop = () => {
            if (!finish()) return;
            if (tooLarge) {
              setError(
                "The recording exceeded the file limit. Record a shorter response.",
              );
            } else if (!size) {
              setError("No video was captured. Try recording again.");
            } else {
              const contentType =
                recorder.mimeType.split(";")[0] || chunks[0].type.split(";")[0];
              const extension =
                contentType === "video/mp4" ? "mp4" : candidate.container;
              onCaptured(
                new File(chunks, `response.${extension}`, {
                  type: contentType,
                }),
              );
            }
          };
        },
        onData: (chunk) => {
          if (finished || tooLarge) return;
          size += chunk.size;
          if (size > maxBytes) {
            tooLarge = true;
            stop();
          } else {
            chunks.push(chunk);
          }
        },
        onMidSessionFailure: () => {
          setError(
            "The camera recording ended early. Review it before sending.",
          );
          stop();
        },
        onFatal: () => {
          if (finish())
            setError("Could not start recording. You can choose a video file.");
        },
      },
    });
    if (started) setState("recording");
  }

  return { state, stream, error, start, stop };
}
