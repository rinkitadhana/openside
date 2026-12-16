import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import usePcmCapture from "../src/hooks/usePcmCapture";
import useLocalRecording from "../src/hooks/useLocalRecording";
import { callAudioProcessing } from "../src/lib/callAudioProcessing";

async function encode(blob) {
  const reader = new FileReader();
  const result = new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(reader.error);
  });
  reader.readAsDataURL(blob);
  return result;
}

window.capture = async ({ duration, mode }) => {
  const audio = callAudioProcessing(mode !== "speakers");
  const { echoCancellation } = audio;
  const pcm = [],
    video = [],
    chunks = [],
    settings = [];
  const getMedia = navigator.mediaDevices.getUserMedia.bind(
    navigator.mediaDevices,
  );
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    const stream = await getMedia(constraints);
    const {
      sampleRate,
      channelCount,
      echoCancellation,
      noiseSuppression,
      autoGainControl,
    } = stream.getAudioTracks()[0].getSettings();
    const { audio } = constraints;
    settings.push({
      requested: {
        echoCancellation: audio.echoCancellation,
        noiseSuppression: audio.noiseSuppression,
        autoGainControl: audio.autoGainControl,
      },
      actual: {
        sampleRate,
        channelCount,
        echoCancellation,
        noiseSuppression,
        autoGainControl,
      },
    });
    return stream;
  };
  const stream = await navigator.mediaDevices.getUserMedia({
    audio:
      mode === "legacy"
        ? {
            echoCancellation: false,
            noiseSuppression: true,
            autoGainControl: true,
          }
        : audio,
    video: { width: 320, height: 180 },
  });
  const [callTrack] = stream.getAudioTracks();
  let mic, combined;
  function Probe() {
    mic = usePcmCapture({
      onPcmChunk(blob, meta) {
        pcm.push(blob);
        chunks.push(meta);
      },
    });
    combined = useLocalRecording({
      onCombinedChunkReady: ({ blob }) => video.push(blob),
    });
    return null;
  }
  const root = createRoot(document.body);
  flushSync(() => root.render(createElement(Probe)));
  const ctx = new AudioContext({ sampleRate: 48000 });
  await ctx.audioWorklet.addModule("/pcm-worklet.js");
  const tap = new AudioWorkletNode(ctx, "pcm-worklet");
  const frames = [];
  tap.port.onmessage = ({ data }) => frames.push(data);
  ctx.createMediaStreamSource(stream).connect(tap).connect(ctx.destination);
  await ctx.resume();
  const timeOrigin = performance.now();
  combined.startRecording(timeOrigin);
  await Promise.all([
    combined.setCombinedStream(stream),
    mic.start({
      callTrack,
      audioId: callTrack.getSettings().deviceId,
      echoCancellation,
      timeOrigin,
    }),
  ]);
  await new Promise((resolve) => setTimeout(resolve, duration));
  await Promise.all([mic.stop(), combined.stopRecording()]);
  await ctx.close();
  stream.getTracks().forEach((track) => track.stop());
  root.unmount();
  if (!pcm.length || !video.length || !frames.length)
    throw new Error("Missing capture");
  return {
    settings,
    chunks,
    mime: video[0].type,
    call: await encode(new Blob(frames)),
    pcm: await encode(new Blob(pcm)),
    video: await encode(new Blob(video)),
  };
};
