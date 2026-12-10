export type {
  AspectRatio,
  CanvasSettings,
  CaptionPosition,
  CaptionSettings,
  CaptionStyle,
  Cut,
  EditState,
  Scene,
  SceneLayout,
  TrackSettings,
} from "@editor-shared/types";
import type { EditState } from "@editor-shared/types";

export interface EditorTrack {
  /** Stable id of the file the editor plays. */
  id: string;
  name: string;
  avatar: string | null;
  isScreenShare: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
  width: number | null;
  height: number | null;
  durationMs: number;
  /** Where the file's t=0 sits on the take's timeline. */
  offsetMs: number;
  mimeType: string | null;
  /** Full-quality master. */
  url: string;
  /** Light 720p copy for smooth preview; null until it's been made. */
  proxyUrl: string | null;
}

export interface EditorProject {
  sessionId: string;
  spaceId: string | null;
  title: string;
  durationMs: number;
  tracks: EditorTrack[];
  edit: { id: string; version: number; state: EditState };
  edits: { id: string; name: string; kind: string }[];
  /** Frame rate exports are rendered at. */
  fps: number;
  /** Highest export quality the owner's plan allows (short side, px). */
  maxQuality: number;
}

export interface TrackPeaks {
  peaksPerSecond: number;
  /** 0-255 peak per bucket. */
  data: Uint8Array;
}

/** A range the user dragged out on the timeline, not yet cut. */
export interface Selection {
  startMs: number;
  endMs: number;
}
