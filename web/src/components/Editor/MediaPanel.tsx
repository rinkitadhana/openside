import { useRef, useState } from "react";
import { FiImage, FiMusic, FiTrash2, FiType, FiVideo } from "react-icons/fi";
import { LAYER_POSITIONS } from "@editor-shared/layers";
import type { EditLayer, LayerPosition } from "@editor-shared/types";
import { newId } from "./cutMath";
import { useEditStore } from "./editorStore";
import { uploadEditorAsset } from "./useEditorApi";
import { usePlayhead } from "./usePlayback";

const inputStyle =
  "h-8 min-w-0 rounded-md border border-border bg-primary px-2 text-xs text-foreground";
const actionStyle =
  "flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-xs hover:bg-muted disabled:opacity-50";
type FileLayer = "image" | "video" | "music" | "logo";
const accepts: Record<FileLayer, string> = {
  image: "image/png,image/jpeg,image/webp",
  logo: "image/png,image/jpeg,image/webp",
  video: "video/mp4,video/webm",
  music: "audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/webm",
};

function LayerFields({
  layer,
  durationMs,
}: {
  layer: EditLayer;
  durationMs: number;
}) {
  const update = (next: EditLayer) => {
    const edit = useEditStore.getState();
    edit.setLayers(
      edit.layers.map((item) => (item.id === next.id ? next : item)),
    );
  };

  return (
    <details className="rounded-lg border border-border p-2.5" open>
      <summary className="cursor-pointer truncate text-xs font-medium">
        {layer.kind === "text" ? layer.text : layer.name}
      </summary>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {(["startMs", "endMs"] as const).map((field) => (
          <label
            key={field}
            className="flex min-w-0 flex-col gap-1 text-xs text-fg-subtle"
          >
            {field === "startMs" ? "Start (seconds)" : "End (seconds)"}
            <input
              key={layer[field]}
              type="number"
              min={0}
              max={durationMs / 1000}
              step="0.05"
              defaultValue={layer[field] / 1000}
              className={inputStyle}
              onBlur={(event) => {
                const value = Math.round(
                  event.currentTarget.valueAsNumber * 1000,
                );
                const low = field === "startMs" ? 0 : layer.startMs + 1;
                const high = field === "startMs" ? layer.endMs - 1 : durationMs;
                if (
                  Number.isFinite(value) &&
                  value >= low &&
                  value <= high &&
                  value !== layer[field]
                ) {
                  update({ ...layer, [field]: value });
                } else {
                  event.currentTarget.value = String(layer[field] / 1000);
                }
              }}
            />
          </label>
        ))}
        {layer.kind === "music" ? (
          <label className="col-span-2 flex flex-col gap-1 text-xs text-fg-subtle">
            Music volume
            <input
              type="range"
              min={0}
              max={1}
              step="0.05"
              value={layer.volume}
              onChange={(event) =>
                update({ ...layer, volume: event.currentTarget.valueAsNumber })
              }
              className="accent-brand"
            />
          </label>
        ) : (
          <>
            <label className="col-span-2 flex flex-col gap-1 text-xs text-fg-subtle">
              Position
              <select
                className={inputStyle}
                value={layer.position}
                onChange={(event) =>
                  update({
                    ...layer,
                    position: event.target.value as LayerPosition,
                  })
                }
              >
                {LAYER_POSITIONS.map((position) => (
                  <option key={position} value={position}>
                    {position.replace("-", " ")}
                  </option>
                ))}
              </select>
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs text-fg-subtle">
              Size
              <input
                type="range"
                min={0.08}
                max={0.85}
                step="0.01"
                value={layer.size}
                onChange={(event) =>
                  update({ ...layer, size: event.currentTarget.valueAsNumber })
                }
                className="accent-brand"
              />
            </label>
          </>
        )}
        <button
          type="button"
          className="col-span-2 flex items-center gap-1.5 justify-self-start text-xs text-danger"
          onClick={() => {
            const edit = useEditStore.getState();
            edit.setLayers(edit.layers.filter((item) => item.id !== layer.id));
          }}
        >
          <FiTrash2 className="size-3" /> Remove
        </button>
      </div>
    </details>
  );
}

export default function MediaPanel({
  sessionId,
  durationMs,
}: {
  sessionId: string;
  durationMs: number;
}) {
  const layers = useEditStore((state) => state.layers);
  const input = useRef<HTMLInputElement>(null);
  const fileKind = useRef<FileLayer>("image");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const timing = (whole = false) => {
    const startMs = whole
      ? 0
      : Math.min(durationMs - 1, Math.round(usePlayhead.getState().currentMs));
    return {
      id: newId("layer"),
      startMs,
      endMs: whole ? durationMs : Math.min(durationMs, startMs + 5000),
    };
  };
  const add = (layer: EditLayer) => {
    const edit = useEditStore.getState();
    if (edit.layers.length < 12) edit.setLayers([...edit.layers, layer]);
  };
  const choose = (kind: FileLayer) => {
    fileKind.current = kind;
    if (input.current) {
      input.current.accept = accepts[kind];
      input.current.click();
    }
  };
  const disabled = busy || durationMs < 1 || layers.length >= 12;

  return (
    <div className="space-y-3 p-3">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || !text.trim()) return;
          add({
            ...timing(),
            kind: "text",
            text: text.trim(),
            position: "center",
            size: 0.5,
          });
          setText("");
        }}
      >
        <input
          aria-label="Overlay text"
          placeholder="Overlay text"
          maxLength={80}
          value={text}
          onChange={(event) => setText(event.target.value)}
          className={`${inputStyle} flex-1`}
        />
        <button
          type="submit"
          aria-label="Add text overlay"
          className={actionStyle}
          disabled={disabled || !text.trim()}
        >
          <FiType className="size-3.5" /> Add
        </button>
      </form>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className={actionStyle}
          disabled={disabled}
          onClick={() => choose("image")}
        >
          <FiImage /> Image
        </button>
        <button
          type="button"
          className={actionStyle}
          disabled={disabled}
          onClick={() => choose("video")}
        >
          <FiVideo /> Video
        </button>
        <button
          type="button"
          className={actionStyle}
          disabled={disabled}
          onClick={() => choose("music")}
        >
          <FiMusic /> Music
        </button>
        <button
          type="button"
          className={actionStyle}
          disabled={disabled}
          onClick={() => choose("logo")}
        >
          <FiImage /> Logo
        </button>
      </div>
      <input
        ref={input}
        type="file"
        aria-label="Media file"
        hidden
        onChange={async (event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file || disabled) return;
          const kind = fileKind.current;
          if (
            !accepts[kind].split(",").includes(file.type) ||
            file.size > 50 * 1024 * 1024
          ) {
            setError("Choose a supported media file up to 50 MB.");
            return;
          }
          setError("");
          setBusy(true);
          const range = timing(kind === "logo");
          try {
            const assetId = await uploadEditorAsset(sessionId, file);
            const name = file.name.slice(0, 120);
            if (kind === "music")
              add({ ...range, kind, assetId, name, volume: 0.25 });
            else
              add({
                ...range,
                kind: kind === "logo" ? "image" : kind,
                assetId,
                name,
                position: kind === "logo" ? "top-right" : "center",
                size: kind === "logo" ? 0.15 : 0.4,
              });
          } catch {
            setError("Could not upload the selected media.");
          } finally {
            setBusy(false);
          }
        }}
      />
      {busy && (
        <p role="status" className="text-xs text-fg-subtle">
          Uploading media…
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {layers.length >= 12 && (
        <p className="text-xs text-fg-subtle">This edit contains 12 layers.</p>
      )}
      {layers.map((layer) => (
        <LayerFields key={layer.id} layer={layer} durationMs={durationMs} />
      ))}
    </div>
  );
}
