import { useState } from "react";
import { FiEdit2, FiMoreVertical, FiTrash2 } from "react-icons/fi";
import { PiRecordFill } from "react-icons/pi";
import { useGetOutputsBySpace } from "@/hooks/useFinalOutputs";
import { usePresence } from "@/hooks/usePresence";
import { useDeleteSpace, useRenameSpace } from "@/hooks/useSpace";
import type { Space } from "@/types/spaceTypes";
import type { FinalOutput } from "@/types/outputTypes";
import { cn } from "@/lib/utils";
import { projectRetentionExpiryMs, retentionLabel } from "@/lib/retention";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/shared/ui/dropdown-menu";
import RenameDialog from "@/components/shared/RenameDialog";
import ProcessingThumbnail from "./ProcessingThumbnail";

const formatDate = (value?: string) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
      })
    : "";

const recordingLabel = (count: number) =>
  `${count} recording${count === 1 ? "" : "s"}`;

// A single stored R2 thumbnail. Older outputs without a generated poster fall
// back to the recording icon rather than downloading and decoding the video.
const OutputThumb = ({ output }: { output: FinalOutput }) => {
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [thumbnailLoaded, setThumbnailLoaded] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const thumbnail = output.thumbnailUrl ?? null;
  const participant = output.sourceRecording?.participant;
  const avatar = participant?.user?.avatar ?? null;
  const name = participant?.displayName || participant?.user?.name || "";

  if (thumbnail && !thumbnailFailed) {
    return (
      <div className="relative h-full w-full">
        {/* Shiny skeleton fills the frame until the poster finishes decoding. */}
        {!thumbnailLoaded && (
          <div className="skeleton-shimmer absolute inset-0 h-full w-full" />
        )}
        <img
          src={thumbnail}
          alt=""
          loading="lazy"
          onLoad={() => setThumbnailLoaded(true)}
          onError={() => setThumbnailFailed(true)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            thumbnailLoaded ? "opacity-100" : "opacity-0"
          }`}
        />
      </div>
    );
  }

  // No poster → camera-off style: the person's round profile picture, or their
  // first initial when they have no picture, falling back to the record icon.
  return (
    <div className="relative flex h-full w-full items-center justify-center bg-muted">
      {name || avatar ? (
        <span className="flex aspect-square h-1/3 min-h-8 max-w-[80%] shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand text-lg font-semibold text-white">
          {avatar && !avatarFailed ? (
            <img
              src={avatar}
              alt=""
              loading="lazy"
              onError={() => setAvatarFailed(true)}
              className="h-full w-full rounded-full object-cover"
            />
          ) : (
            (name.trim()[0] || "?").toUpperCase()
          )}
        </span>
      ) : (
        <PiRecordFill className="size-12 animate-pulse text-fg-faint" />
      )}
    </div>
  );
};

// Mosaic of participant video tiles: one tile per participant (up to four), so a
// one-person recording shows a single frame, two split, three a mix.
const ProjectThumbnail = ({ spaceId }: { spaceId: string }) => {
  // While nothing is playable yet, keep checking so the card flips from
  // "Processing…" to the real frames on its own.
  const { data: outputs, isLoading } = useGetOutputsBySpace(
    spaceId,
    true,
    (query) => {
      const data = query.state.data;
      if (!data) return false;
      const hasReadyVideo = data.some(
        (o) => o.status === "READY" && o.hasVideo,
      );
      const settled =
        data.length > 0 &&
        data.every((o) => o.status === "READY" || o.status === "FAILED");
      return hasReadyVideo || settled ? false : 5000;
    },
  );

  const ready = (outputs ?? []).filter(
    (o) => o.status === "READY" && o.hasVideo,
  );

  const byParticipant = new Map<string, FinalOutput>();
  for (const output of ready) {
    if (output.type !== "PER_PARTICIPANT" || output.variant === "CLOUD")
      continue;
    const pid =
      output.sourceRecording?.participant?.id ??
      output.targetParticipantId ??
      output.id;
    if (!byParticipant.has(pid)) byParticipant.set(pid, output);
  }

  let tiles = Array.from(byParticipant.values()).slice(0, 4);
  if (tiles.length === 0) {
    const composite = ready.find((o) => o.type === "COMPOSITE");
    if (composite) tiles = [composite];
  }

  if (tiles.length === 0) {
    if (isLoading) {
      return (
        <div className="skeleton-shimmer aspect-video overflow-hidden rounded-lg" />
      );
    }
    // Ready but audio-only (camera off the whole take): a black frame, like
    // the video would have been - not "Processing" forever.
    if ((outputs ?? []).some((o) => o.status === "READY")) {
      return <div className="aspect-video overflow-hidden rounded-lg bg-black" />;
    }
    const allFailed =
      (outputs ?? []).length > 0 &&
      (outputs ?? []).every((o) => o.status === "FAILED");
    return <ProcessingThumbnail failed={allFailed} />;
  }

  const count = tiles.length;

  return (
    <div
      className={cn(
        "grid aspect-video gap-0.5 overflow-hidden rounded-lg",
        count === 1 && "grid-cols-1",
        count === 2 && "grid-cols-2",
        count >= 3 && "grid-cols-2 grid-rows-2",
      )}
    >
      {tiles.map((tile, index) => (
        <div
          key={tile.id}
          className={cn(
            "overflow-hidden",
            count === 3 && index === 0 && "row-span-2",
          )}
        >
          <OutputThumb output={tile} />
        </div>
      ))}
    </div>
  );
};

const ProjectRetentionNote = ({ spaceId }: { spaceId: string }) => {
  const { data: outputs } = useGetOutputsBySpace(spaceId);
  const label = retentionLabel(projectRetentionExpiryMs(outputs ?? []), "project");
  if (!label) return null;

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-subtle">
      <span>·</span>
      <span>{label}</span>
    </span>
  );
};

interface ProjectCardProps {
  space: Space;
  onOpen: (space: Space) => void;
  /** Show the ⋮ rename/delete menu. Hidden e.g. on the dashboard recent list. */
  showOptions?: boolean;
  /** Show the next deletion. Hidden on the recent list. */
  showRetention?: boolean;
}

const ProjectCard = ({
  space,
  onOpen,
  showOptions = true,
  showRetention = true,
}: ProjectCardProps) => {
  const sessionCount = space._count?.recordingSessions ?? 0;
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const renameDialog = usePresence(renaming);
  const [title, setTitle] = useState(space.title || "");
  const renameSpace = useRenameSpace();
  const deleteSpace = useDeleteSpace();

  const openRename = () => {
    setTitle(space.title || "");
    setRenaming(true);
  };

  const submitRename = () => {
    const next = title.trim();
    setRenaming(false);
    if (!next || next === (space.title || "")) return;
    // Optimistic: the hook updates the cache instantly and rolls back on
    // failure, so close the dialog immediately - no loader, no toast.
    renameSpace.mutate({ spaceId: space.id, title: next });
  };

  const handleDelete = () => {
    if (
      !window.confirm(
        "Delete this project permanently? This removes all its recordings and cannot be undone.",
      )
    ) {
      return;
    }
    // Optimistic: the card disappears immediately; the hook rolls back on error.
    deleteSpace.mutate(space.id);
  };

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpen(space)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpen(space);
          }
        }}
        className="flex cursor-pointer flex-col gap-3 overflow-hidden rounded-xl border border-border bg-primary p-3 dark:border-border/50 text-left transition-opacity hover:opacity-80"
      >
        <ProjectThumbnail spaceId={space.id} />

        <div className="flex items-end justify-between gap-2 px-1 pb-1">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate text-sm font-semibold text-foreground">
              {space.title || "Untitled space"}
            </p>
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-fg-subtle">
              <span className="whitespace-nowrap">
                {recordingLabel(sessionCount)}
              </span>
              {space.createdAt && (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span>·</span>
                  <span>{formatDate(space.createdAt)}</span>
                </span>
              )}
              {showRetention && <ProjectRetentionNote spaceId={space.id} />}
            </p>
          </div>

          {showOptions && (
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  onClick={(event) => event.stopPropagation()}
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-background hover:text-foreground",
                    menuOpen
                      ? "bg-background text-foreground"
                      : "text-fg-subtle",
                  )}
                >
                  <FiMoreVertical className="size-5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onClick={(event) => event.stopPropagation()}
              >
                <DropdownMenuItem onSelect={openRename}>
                  <FiEdit2 />
                  Rename
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => void handleDelete()}
                  className="text-danger focus:bg-danger/10 focus:text-danger [&_svg]:!text-danger"
                >
                  <FiTrash2 />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {renameDialog.rendered && (
        <RenameDialog
          heading="Rename project"
          description="Shown on your projects list and shared links."
          value={title}
          maxLength={100}
          placeholder="Project name"
          onChange={setTitle}
          onCancel={() => setRenaming(false)}
          onSave={submitRename}
          isClosing={renameDialog.isClosing}
        />
      )}
    </>
  );
};

export default ProjectCard;
