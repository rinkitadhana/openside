import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BRAND_ASPECTS,
  BRAND_CAPTION_STYLES,
  BRAND_LOGO_LAYER_ID,
  BRAND_LOGO_TYPES,
  BRAND_PRESET_LIMIT,
  brandEdit,
  type BrandPreset,
  type BrandSettings,
} from "@editor-shared/brandPresets";
import {
  DEFAULT_CAPTION_HIGHLIGHT,
  MAX_BRAND_LOGO_BYTES,
  MAX_EDIT_LAYERS,
} from "@editor-shared/types";
import { isAxiosError } from "axios";
import { type FormEvent, useState } from "react";
import { FiEdit2, FiPlus, FiTrash2 } from "react-icons/fi";
import api from "@/lib/axiosInstance";
import { toast } from "@/lib/toast";
import { editStateOf, useEditMeta, useEditStore } from "./editorStore";

const button =
  "inline-flex min-h-7 cursor-pointer items-center justify-center gap-1 rounded-md bg-muted px-2 text-[11px] font-medium text-foreground hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50";
const field =
  "w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground";
const pathFor = (sessionId: string) => `/editor/${sessionId}/brand-presets`;
const keyFor = (sessionId: string) => ["brand-presets", sessionId] as const;

interface BrandDraft extends BrandSettings {
  id?: string;
  name: string;
  hasLogo: boolean;
}

interface ResponseData<T> {
  data: T;
  message?: string;
}

function message(error: unknown, fallback: string) {
  return isAxiosError<ResponseData<unknown>>(error)
    ? (error.response?.data?.message ?? fallback)
    : error instanceof Error
      ? error.message
      : fallback;
}

function encodeLogo(file: File): Promise<{ mime: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve({
          mime: file.type,
          data: reader.result.slice(reader.result.indexOf(",") + 1),
        });
      } else {
        reject(new Error("Could not read the logo."));
      }
    };
    reader.onerror = () => reject(new Error("Could not read the logo."));
    reader.readAsDataURL(file);
  });
}

function BrandForm({
  sessionId,
  initial,
  onClose,
}: {
  sessionId: string;
  initial: BrandDraft;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const [file, setFile] = useState<File | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [logoError, setLogoError] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      const {
        id,
        name,
        aspect,
        background,
        captionStyle,
        captionHighlightColor,
      } = draft;
      const body = {
        name: name.trim(),
        aspect,
        background,
        captionStyle,
        captionHighlightColor,
        logo: file ? await encodeLogo(file) : removeLogo ? null : undefined,
      };
      if (id) {
        await api.put(`${pathFor(sessionId)}/${id}`, body);
      } else {
        await api.post(pathFor(sessionId), body);
      }
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: keyFor(sessionId) });
      onClose();
      toast.success("Brand preset saved.");
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (draft.name.trim() && !save.isPending && !logoError) save.mutate();
  };

  return (
    <form
      className="space-y-2.5 rounded-lg border border-border p-2.5"
      onSubmit={submit}
    >
      <fieldset disabled={save.isPending} className="space-y-2.5">
        <label className="block space-y-1 text-[11px] text-fg-muted">
          <span>Preset name</span>
          <input
            className={field}
            maxLength={80}
            required
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-[11px] text-fg-muted">
            <span>Aspect ratio</span>
            <select
              className={field}
              value={draft.aspect}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  aspect: e.target.value as BrandSettings["aspect"],
                })
              }
            >
              {BRAND_ASPECTS.map((aspect) => (
                <option key={aspect}>{aspect}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] text-fg-muted">
            <span>Caption style</span>
            <select
              className={field}
              value={draft.captionStyle}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  captionStyle: e.target.value as BrandSettings["captionStyle"],
                })
              }
            >
              {BRAND_CAPTION_STYLES.map((style) => (
                <option key={style} value={style}>
                  {style === "box" ? "Box" : "Outline"}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-[11px] text-fg-muted">
            <span>Background</span>
            <input
              type="color"
              className={`${field} h-8 cursor-pointer p-1`}
              value={draft.background}
              onChange={(e) =>
                setDraft({ ...draft, background: e.target.value })
              }
            />
          </label>
          <label className="space-y-1 text-[11px] text-fg-muted">
            <span>Caption highlight</span>
            <input
              type="color"
              className={`${field} h-8 cursor-pointer p-1`}
              value={draft.captionHighlightColor}
              onChange={(e) =>
                setDraft({ ...draft, captionHighlightColor: e.target.value })
              }
            />
          </label>
        </div>
        <div className="space-y-1.5">
          <label className="block space-y-1 text-[11px] text-fg-muted">
            <span>
              {draft.hasLogo && !removeLogo
                ? "Replace logo"
                : "Logo (optional)"}
            </span>
            <input
              type="file"
              accept={BRAND_LOGO_TYPES.join(",")}
              className="block w-full text-[11px] text-fg-muted file:mr-2 file:cursor-pointer file:rounded-md file:border-0 file:bg-muted file:px-2 file:py-1.5 file:text-foreground"
              onChange={(e) => {
                const logo = e.target.files?.[0];
                if (!logo) {
                  setFile(null);
                  setLogoError("");
                  return;
                }
                if (
                  !BRAND_LOGO_TYPES.some((mime) => mime === logo.type) ||
                  logo.size > MAX_BRAND_LOGO_BYTES ||
                  logo.size === 0
                ) {
                  setFile(null);
                  setLogoError("Choose a PNG, JPEG or WebP up to 512 KB.");
                  e.target.value = "";
                  return;
                }
                setLogoError("");
                setFile(logo);
                setRemoveLogo(false);
              }}
            />
          </label>
          {draft.hasLogo && !removeLogo && !file && (
            <button
              type="button"
              className={button}
              onClick={() => {
                setLogoError("");
                setRemoveLogo(true);
              }}
            >
              Remove saved logo
            </button>
          )}
        </div>
      </fieldset>
      {(logoError || save.isError) && (
        <p role="alert" className="text-[11px] text-danger">
          {logoError || message(save.error, "Could not save the preset.")}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className={button}
          disabled={save.isPending}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="submit"
          className={`${button} bg-foreground text-background`}
          disabled={save.isPending || !draft.name.trim() || !!logoError}
        >
          {save.isPending ? "Saving…" : "Save preset"}
        </button>
      </div>
    </form>
  );
}

export default function BrandPresets({ sessionId }: { sessionId: string }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<BrandDraft | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const presets = useQuery({
    queryKey: keyFor(sessionId),
    queryFn: async () => {
      const { data } = await api.get<ResponseData<BrandPreset[]>>(
        pathFor(sessionId),
      );
      return data.data;
    },
    retry: false,
  });
  const remove = useMutation({
    mutationFn: async (preset: BrandPreset) => {
      await api.delete(`${pathFor(sessionId)}/${preset.id}`);
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: keyFor(sessionId) });
      setConfirm(null);
      toast.success("Brand preset deleted.");
    },
    onError: (error) =>
      toast.error(message(error, "Could not delete the preset.")),
  });
  const apply = useMutation({
    mutationFn: async (preset: BrandPreset) => {
      const editId = useEditMeta.getState().editId;
      const previous = useEditStore.getState();
      if (
        preset.hasLogo &&
        (previous.durationMs < 1 ||
          previous.layers.filter((layer) => layer.id !== BRAND_LOGO_LAYER_ID)
            .length >= MAX_EDIT_LAYERS)
      ) {
        throw new Error("Free a layer in this edit before adding the logo.");
      }
      const { data } = await api.post<
        ResponseData<BrandPreset & { assetId: string | null }>
      >(`${pathFor(sessionId)}/${preset.id}/apply`);
      if (useEditMeta.getState().editId !== editId) return;
      const edit = useEditStore.getState();
      const changes = brandEdit(editStateOf(edit), data.data, edit.durationMs);
      if (!changes)
        throw new Error("Free a layer in this edit before adding the logo.");
      useEditStore.setState(changes);
      toast.success("Brand preset applied.");
    },
    onError: (error) =>
      toast.error(message(error, "Could not apply the preset.")),
  });
  const busy = apply.isPending || remove.isPending;
  const newPreset = () => {
    const { canvas, captions } = useEditStore.getState();
    setDraft({
      name: "",
      aspect: canvas.aspect,
      background: canvas.background,
      captionStyle: captions.style,
      captionHighlightColor:
        captions.highlightColor ?? DEFAULT_CAPTION_HIGHLIGHT,
      hasLogo: false,
    });
  };

  return (
    <div className="space-y-2">
      {presets.isPending && (
        <p role="status" className="text-[11px] text-fg-muted">
          Loading presets…
        </p>
      )}
      {presets.isError && (
        <p role="alert" className="text-[11px] text-danger">
          Could not load presets.{" "}
          <button
            type="button"
            className="cursor-pointer underline"
            onClick={() => void presets.refetch()}
          >
            Try again
          </button>
        </p>
      )}
      {presets.data?.map((preset) => (
        <div
          key={preset.id}
          className="space-y-2 rounded-lg border border-border p-2.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="relative size-5 shrink-0 rounded border border-border"
              style={{ backgroundColor: preset.background }}
            >
              <span
                className="absolute right-0.5 bottom-0.5 size-2 rounded-full"
                style={{ backgroundColor: preset.captionHighlightColor }}
              />
            </span>
            <div className="min-w-0 text-[11px]">
              <p
                className="truncate font-medium text-foreground"
                title={preset.name}
              >
                {preset.name}
              </p>
              <p className="text-fg-muted">
                {preset.aspect}
                {preset.hasLogo ? " with logo" : ""}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {confirm === preset.id ? (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => remove.mutate(preset)}
                >
                  Delete preset
                </button>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => setConfirm(null)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={busy || !!draft}
                  onClick={() => apply.mutate(preset)}
                >
                  Apply
                </button>
                <button
                  type="button"
                  className={button}
                  aria-label={`Edit ${preset.name}`}
                  disabled={busy || !!draft}
                  onClick={() => setDraft(preset)}
                >
                  <FiEdit2 aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={button}
                  aria-label={`Delete ${preset.name}`}
                  disabled={busy || !!draft}
                  onClick={() => setConfirm(preset.id)}
                >
                  <FiTrash2 aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>
      ))}
      {draft ? (
        <BrandForm
          sessionId={sessionId}
          initial={draft}
          onClose={() => setDraft(null)}
        />
      ) : (
        presets.data &&
        presets.data.length < BRAND_PRESET_LIMIT && (
          <button
            type="button"
            className={button}
            disabled={busy || !!confirm}
            onClick={newPreset}
          >
            <FiPlus aria-hidden="true" /> New preset
          </button>
        )
      )}
    </div>
  );
}
