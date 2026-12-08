/**
 * The editor's document model, shared by the browser editor (web) and the
 * export renderer (core). Pure types and pure functions only in this folder:
 * no Node, DOM or database imports, so both sides compile it unchanged.
 *
 * Every time is in ms on the take's shared timeline (t=0 = session start), the
 * same clock every aligned track plays on.
 */

/** A removed stretch of the take. */
export interface Cut {
	id: string;
	startMs: number;
	endMs: number;
}

export type SceneLayout = "grid" | "solo" | "screen";
export type AspectRatio = "16:9" | "1:1" | "9:16";

/** How the canvas is arranged from `startMs` until the next scene. */
export interface Scene {
	id: string;
	startMs: number;
	layout: SceneLayout;
	/** solo: who's on screen. screen: which screen share leads. */
	focusId?: string;
}

export interface TrackSettings {
	muted?: boolean;
	hidden?: boolean;
	/** 0-1; absent = 1. */
	volume?: number;
	/** Source clips ordered by their position on the take's timeline. */
	clips?: TrackClip[];
}

export interface TrackClip {
	sourceMs: number;
	startMs: number;
	durationMs: number;
}

export interface CanvasSettings {
	aspect: AspectRatio;
	/** #rrggbb */
	background: string;
	/** px at 1080p-equivalent output height. */
	radius: number;
	spacing: number;
	showNames: boolean;
}

export type CaptionStyle = "outline" | "box";
export type CaptionPosition = "bottom" | "middle" | "top";
export const DEFAULT_CAPTION_HIGHLIGHT = "#ffd60a";
export const MAX_EDIT_LAYERS = 12;
export const MAX_BRAND_LOGO_BYTES = 512 * 1024;

/** Burned-in captions, made from the transcript. */
export interface CaptionSettings {
	enabled: boolean;
	style: CaptionStyle;
	position: CaptionPosition;
	/** Font size in px at 1080p-equivalent output (short side). */
	size: number;
	/** Color the word being spoken. */
	highlight: boolean;
	highlightColor?: string;
}

export interface EditState {
	version: 2;
	/** Sorted, non-overlapping. */
	cuts: Cut[];
	/** Edit points (S) dividing the timeline into selectable pieces. */
	splits: number[];
	/** Sorted; the first starts at 0. */
	scenes: Scene[];
	/** Keyed by the track's output id. */
	tracks: Record<string, TrackSettings>;
	canvas: CanvasSettings;
	captions: CaptionSettings;
	wordCorrections: Record<string, string>;
	layers: EditLayer[];
	denoise: boolean;
}

export type LayerPosition =
	| "top-left"
	| "top-right"
	| "bottom-left"
	| "bottom-right"
	| "center";

interface LayerTime {
	id: string;
	startMs: number;
	endMs: number;
}

export type EditLayer =
	| (LayerTime & {
			kind: "text";
			text: string;
			position: LayerPosition;
			size: number;
	  })
	| (LayerTime & {
			kind: "image" | "video";
			assetId: string;
			name: string;
			position: LayerPosition;
			size: number;
	  })
	| (LayerTime & {
			kind: "music";
			assetId: string;
			name: string;
			volume: number;
	  });

/** What layout and timeline math need to know about a track. */
export interface LayoutTrack {
	id: string;
	hasVideo: boolean;
	hasAudio: boolean;
	isScreenShare: boolean;
	/** Where the file's t=0 sits on the take's timeline. */
	offsetMs: number;
	durationMs: number;
}

export function defaultEditState(): EditState {
	return {
		version: 2,
		cuts: [],
		splits: [],
		scenes: [{ id: "s0", startMs: 0, layout: "grid" }],
		tracks: {},
		canvas: {
			aspect: "16:9",
			background: "#0a0a0b",
			radius: 16,
			spacing: 16,
			showNames: true,
		},
		captions: defaultCaptions(),
		wordCorrections: {},
		layers: [],
		denoise: false,
	};
}

export function defaultCaptions(): CaptionSettings {
	return {
		enabled: false,
		style: "outline",
		position: "bottom",
		size: 56,
		highlight: true,
	};
}
