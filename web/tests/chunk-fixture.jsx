import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import useChunkUploader from "@/hooks/useChunkUploader";
import { getMaxBufferedSequence, hasChunk } from "@/lib/recordingDb";

function Fixture() {
  const uploader = useChunkUploader(undefined, undefined, { concurrency: 1 });
  useEffect(() => {
    window.uploader = uploader;
  }, [uploader]);
  return null;
}

window.hasChunk = hasChunk;
window.maxSequence = getMaxBufferedSequence;
createRoot(document.getElementById("root")).render(<Fixture />);
