import { useQueryClient } from "@tanstack/react-query";
import {
  EXPORT_FORMATS,
  type EditorExportFormat,
} from "@editor-shared/exportFormats";
import { useEffect, useRef, useState } from "react";
import {
  FiAlertCircle,
  FiDownload,
  FiLoader,
  FiTrash2,
  FiUploadCloud,
  FiX,
} from "react-icons/fi";
import Switch from "@/components/shared/ui/switch";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { formatTime, keptDuration } from "./cutMath";
import { useEditMeta, useEditStore } from "./editorStore";
import {
  type EditorExport,
  isActiveExport,
  removeExport,
  startExport,
  useExports,
} from "./useEditorApi";

const QUALITIES = [
  { value: 720, label: "720p" },
  { value: 1080, label: "1080p" },
  { value: 2160, label: "4K" },
];

const FORMAT_DETAILS: Record<EditorExportFormat, string> = {
  mp4: "Video",
  wav: "Uncompressed audio at 48 kHz",
  mp3: "Compressed audio at 192 kbps",
};

const choiceClass = (selected: boolean) =>
  cn(
    "h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40",
    selected
      ? "bg-background text-foreground shadow-xs"
      : "text-fg-muted hover:text-foreground",
  );

const formatSize = (bytes: string | null) => {
  const n = Number(bytes ?? 0);
  if (!n) return null;
  if (n < 1e6) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
};

const ExportRow = ({
  item,
  sessionId,
}: {
  item: EditorExport;
  sessionId: string;
}) => {
  const version = useEditMeta((s) => s.version);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const active = isActiveExport(item);
  const onRemove = async () => {
    setBusy(true);
    try {
      await removeExport(sessionId, item.id);
      await queryClient.invalidateQueries({
        queryKey: ["editor-exports", sessionId],
      });
    } catch {
      toast.error(
        active ? "Couldn't cancel the export." : "Couldn't remove the export.",
      );
    } finally {
      setBusy(false);
    }
  };
  const format = item.format ?? "mp4";
  const quality = QUALITIES.find((q) => q.value === item.quality)?.label;
  const older = item.editVersion < version;
  return (
    <li className="space-y-1.5 px-4 py-3">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-medium text-foreground">
          {format.toUpperCase()}
          {format === "mp4" && quality ? ` ${quality}` : ""}
        </span>
        {item.durationMs !== null && (
          <span className="text-fg-subtle">
            {formatTime(item.durationMs, false)}
          </span>
        )}
        {formatSize(item.fileSize) && (
          <span className="text-fg-subtle">{formatSize(item.fileSize)}</span>
        )}
        {older && item.status === "READY" && (
          <span
            className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-fg-muted"
            title="You've changed the edit since this was exported"
          >
            Earlier edit
          </span>
        )}
        <span className="ml-auto">
          {item.status === "READY" && item.downloadUrl && (
            <a
              href={item.downloadUrl}
              aria-label={`Download ${format.toUpperCase()}`}
              className="flex h-7 items-center gap-1.5 rounded-md bg-muted px-2.5 font-medium text-foreground transition-opacity hover:opacity-80"
            >
              <FiDownload className="size-3.5" />
              Download
            </a>
          )}
          {item.status === "QUEUED" && (
            <span className="text-fg-subtle">Waiting…</span>
          )}
          {item.status === "FAILED" && (
            <span className="flex items-center gap-1 text-danger">
              <FiAlertCircle className="size-3.5" />
              Failed
            </span>
          )}
          {item.status === "RENDERING" && (
            <span className="font-mono tabular-nums text-fg-muted">
              {Math.round(item.progress * 100)}%
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={onRemove}
          disabled={busy}
          aria-label={active ? "Cancel export" : "Remove export"}
          title={active ? "Cancel" : "Remove"}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          {active ? (
            <FiX className="size-3.5" />
          ) : (
            <FiTrash2 className="size-3.5" />
          )}
        </button>
      </div>
      {isActiveExport(item) && (
        <div className="h-1 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-foreground transition-[width] duration-500"
            style={{ width: `${Math.max(3, item.progress * 100)}%` }}
          />
        </div>
      )}
      {item.status === "FAILED" && item.error && (
        <p className="text-[11px] text-fg-subtle">{item.error}</p>
      )}
    </li>
  );
};

/**
 * Header button and popover for rendering and downloading an edit.
 * Saves any pending change first so the export always matches what's on
 * screen.
 */
const ExportPanel = ({
  sessionId,
  editId,
  maxQuality,
  flush,
}: {
  sessionId: string;
  editId: string;
  maxQuality: number;
  flush: () => Promise<boolean>;
}) => {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<EditorExportFormat>("mp4");
  const [quality, setQuality] = useState(Math.min(1080, maxQuality));
  const [normalizeAudio, setNormalizeAudio] = useState(true);
  const [starting, setStarting] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const { data: exports = [] } = useExports(sessionId, editId);
  const active = exports.find(isActiveExport);
  const cuts = useEditStore((s) => s.cuts);
  const durationMs = useEditStore((s) => s.durationMs);
  const finalMs = keptDuration(cuts, durationMs);
  const exportLabel =
    format === "mp4"
      ? QUALITIES.find((q) => q.value === quality)?.label
      : format.toUpperCase();

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const onExport = async () => {
    setStarting(true);
    try {
      if (!(await flush())) {
        toast.error("Save your edit first - it couldn't be saved.");
        return;
      }
      await startExport(sessionId, {
        format,
        quality: format === "mp4" ? quality : undefined,
        normalizeAudio,
        editId,
      });
      await queryClient.invalidateQueries({
        queryKey: ["editor-exports", sessionId],
      });
    } catch (error) {
      const message =
        (error as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? "Couldn't start the export.";
      toast.error(message);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-85 cursor-pointer"
      >
        {active ? (
          <>
            <FiLoader className="size-3.5 animate-spin" />
            Exporting {Math.round(active.progress * 100)}%
          </>
        ) : (
          <>
            <FiUploadCloud className="size-3.5" />
            Export
          </>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-10 z-50 w-[min(20rem,calc(100vw-1rem))] overflow-hidden rounded-xl border border-border bg-background shadow-lg">
          <div className="space-y-3 border-b border-border p-4">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Export edit
              </h2>
              <p className="text-[11px] text-fg-subtle">
                {FORMAT_DETAILS[format]} · {formatTime(finalMs, false)} long
              </p>
            </div>
            <div
              role="group"
              aria-label="Export format"
              className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1"
            >
              {EXPORT_FORMATS.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={format === value}
                  onClick={() => setFormat(value)}
                  className={choiceClass(format === value)}
                >
                  {value.toUpperCase()}
                </button>
              ))}
            </div>
            {format === "mp4" && (
              <div
                role="group"
                aria-label="Video quality"
                className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1"
              >
                {QUALITIES.map((q) => (
                  <button
                    key={q.value}
                    type="button"
                    aria-pressed={quality === q.value}
                    disabled={q.value > maxQuality}
                    title={
                      q.value > maxQuality
                        ? "Not included in your plan"
                        : undefined
                    }
                    onClick={() => setQuality(q.value)}
                    className={choiceClass(quality === q.value)}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-foreground">Even out loudness</p>
                <p className="text-[11px] text-fg-subtle">
                  Podcast level (−16 LUFS)
                </p>
              </div>
              <Switch
                label="Even out loudness"
                checked={normalizeAudio}
                onChange={setNormalizeAudio}
              />
            </div>
            <button
              type="button"
              onClick={onExport}
              disabled={starting || finalMs <= 0}
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-foreground text-xs font-medium text-background transition-opacity hover:opacity-85 disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
            >
              {starting ? (
                <FiLoader className="size-3.5 animate-spin" />
              ) : (
                <FiUploadCloud className="size-3.5" />
              )}
              Export {exportLabel}
            </button>
          </div>
          {exports.length > 0 ? (
            <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto">
              {exports.map((item) => (
                <ExportRow key={item.id} item={item} sessionId={sessionId} />
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-[11px] text-fg-subtle">
              Finished exports show up here to download.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default ExportPanel;
