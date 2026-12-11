import { prisma } from "../db/index.ts";
import { addCut, keptDuration } from "../editor-shared/cutMath.ts";
import {
	NO_AUDIBLE_EXPORT_AUDIO,
	hasRetainedMusic,
	hasRetainedTrackAudio,
} from "../editor-shared/exportAudio.ts";
import type { EditorExportFormat } from "../editor-shared/exportFormats.ts";
import { LAYER_POSITIONS } from "../editor-shared/layers.ts";
import { buildRenderPlan } from "../editor-shared/timeline.ts";
import {
	type AspectRatio,
	type CaptionPosition,
	type CaptionStyle,
	type EditLayer,
	type EditState,
	type LayerPosition,
	type LayoutTrack,
	MAX_EDIT_LAYERS,
	type Scene,
	type SceneLayout,
	type TrackSettings,
	defaultCaptions,
	defaultEditState,
} from "../editor-shared/types.ts";
import {
	enqueueExport,
	isQueueConfigured,
	removeQueuedExport,
} from "../lib/queue.ts";
import {
	PEAKS_PER_SECOND,
	prepKeys,
	requestEditorPrepare,
} from "./editor-prepare-service.ts";
import { loadScreenEditorTracks } from "./editor-screen-source.ts";
import {
	sessionEditorAllowed,
	sessionOutputLimits,
} from "./entitlements-service.ts";
import {
	deleteObjects,
	getObjectBuffer,
	objectExists,
	presignGet,
} from "./storage-service.ts";

export type { EditState } from "../editor-shared/types.ts";

// ---------------------------------------------------------------------------
// Edit state validation
// ---------------------------------------------------------------------------

// Together these keep a worst-case save under the editor route's 2 MB limit.
const MAX_CUTS = 10000;
const MAX_SPLITS = 5000;
const MAX_SCENES = 2000;
const MAX_TRACKS = 64;
const EDITOR_URL_TTL_SECONDS = 12 * 60 * 60;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const LAYOUTS: SceneLayout[] = ["grid", "solo", "screen"];
const ASPECTS: AspectRatio[] = ["16:9", "1:1", "9:16"];
const CAPTION_STYLES: CaptionStyle[] = ["outline", "box"];
const CAPTION_POSITIONS: CaptionPosition[] = ["bottom", "middle", "top"];

const isMs = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e9;
const clamp = (v: number, min: number, max: number) =>
	Math.min(max, Math.max(min, v));

/** Validate and normalize a client-sent (or stored) edit; null when malformed. */
export function parseEditState(input: unknown): EditState | null {
	if (!input || typeof input !== "object") return null;
	const raw = input as Record<string, unknown>;
	if (raw.version !== 1 && raw.version !== 2) return null;
	if (!Array.isArray(raw.cuts) || raw.cuts.length > MAX_CUTS) return null;
	if (!raw.tracks || typeof raw.tracks !== "object") return null;
	const base = defaultEditState();

	const cuts: EditState["cuts"] = [];
	for (const cut of raw.cuts) {
		if (!cut || typeof cut !== "object") return null;
		const { id, startMs, endMs } = cut as Record<string, unknown>;
		if (typeof id !== "string" || !ID_RE.test(id)) return null;
		if (!isMs(startMs) || !isMs(endMs) || endMs <= startMs) return null;
		cuts.push({ id, startMs: Math.round(startMs), endMs: Math.round(endMs) });
	}
	cuts.sort((a, b) => a.startMs - b.startMs);
	for (let i = 1; i < cuts.length; i++) {
		const prev = cuts[i - 1];
		const cur = cuts[i];
		if (prev && cur && cur.startMs < prev.endMs) return null;
	}

	const entries = Object.entries(raw.tracks as Record<string, unknown>);
	if (entries.length > MAX_TRACKS) return null;
	const tracks: EditState["tracks"] = {};
	for (const [id, value] of entries) {
		if (!ID_RE.test(id) || !value || typeof value !== "object") return null;
		const { muted, hidden, volume, clips } = value as Record<string, unknown>;
		const settings: TrackSettings = {};
		if (muted === true) settings.muted = true;
		if (hidden === true) settings.hidden = true;
		if (typeof volume === "number" && Number.isFinite(volume) && volume < 1) {
			settings.volume = Math.round(clamp(volume, 0, 1) * 100) / 100;
		}
		if (clips !== undefined) {
			if (!Array.isArray(clips) || clips.length > 120) return null;
			const parsed: NonNullable<TrackSettings["clips"]> = [];
			let end = 0;
			for (const clip of clips) {
				if (!clip || typeof clip !== "object") return null;
				const { sourceMs, startMs, durationMs } = clip as Record<
					string,
					unknown
				>;
				if (!isMs(sourceMs) || !isMs(startMs) || !isMs(durationMs)) return null;
				const item = {
					sourceMs: Math.round(sourceMs),
					startMs: Math.round(startMs),
					durationMs: Math.round(durationMs),
				};
				if (item.startMs < end || item.durationMs < 1) return null;
				end = item.startMs + item.durationMs;
				parsed.push(item);
			}
			settings.clips = parsed;
		}
		if (Object.keys(settings).length > 0) tracks[id] = settings;
	}

	// v1 saves had only cuts + mute/hide; everything else takes the defaults.
	if (raw.version === 1) return { ...base, cuts, tracks };

	if (!Array.isArray(raw.splits) || raw.splits.length > MAX_SPLITS) return null;
	if (!raw.splits.every(isMs)) return null;
	const splits = [...new Set(raw.splits.map((ms) => Math.round(ms)))].sort(
		(a, b) => a - b,
	);

	if (
		!Array.isArray(raw.scenes) ||
		raw.scenes.length === 0 ||
		raw.scenes.length > MAX_SCENES
	) {
		return null;
	}
	const scenes: Scene[] = [];
	for (const scene of raw.scenes) {
		if (!scene || typeof scene !== "object") return null;
		const { id, startMs, layout, focusId } = scene as Record<string, unknown>;
		if (typeof id !== "string" || !ID_RE.test(id)) return null;
		if (!isMs(startMs)) return null;
		if (!LAYOUTS.includes(layout as SceneLayout)) return null;
		if (
			focusId !== undefined &&
			(typeof focusId !== "string" || !ID_RE.test(focusId))
		) {
			return null;
		}
		scenes.push({
			id,
			startMs: Math.round(startMs),
			layout: layout as SceneLayout,
			...(focusId ? { focusId: focusId as string } : {}),
		});
	}
	scenes.sort((a, b) => a.startMs - b.startMs);
	// The first scene always covers the start of the take.
	if (scenes[0]) scenes[0].startMs = 0;

	const c = raw.canvas as Record<string, unknown> | undefined;
	if (!c || typeof c !== "object") return null;
	if (!ASPECTS.includes(c.aspect as AspectRatio)) return null;
	if (typeof c.background !== "string" || !COLOR_RE.test(c.background)) {
		return null;
	}
	if (typeof c.radius !== "number" || typeof c.spacing !== "number")
		return null;
	const canvas: EditState["canvas"] = {
		aspect: c.aspect as AspectRatio,
		background: c.background.toLowerCase(),
		radius: Math.round(clamp(c.radius, 0, 64)),
		spacing: Math.round(clamp(c.spacing, 0, 64)),
		showNames: c.showNames !== false,
	};

	// Captions came later: older saves simply don't have them.
	const captions = defaultCaptions();
	const cap = raw.captions as Record<string, unknown> | undefined;
	if (cap !== undefined) {
		if (!cap || typeof cap !== "object") return null;
		if (!CAPTION_STYLES.includes(cap.style as CaptionStyle)) return null;
		if (!CAPTION_POSITIONS.includes(cap.position as CaptionPosition)) {
			return null;
		}
		if (typeof cap.size !== "number" || !Number.isFinite(cap.size)) return null;
		captions.enabled = cap.enabled === true;
		captions.style = cap.style as CaptionStyle;
		captions.position = cap.position as CaptionPosition;
		captions.size = Math.round(clamp(cap.size, 24, 120));
		captions.highlight = cap.highlight !== false;
		if (cap.highlightColor !== undefined) {
			if (
				typeof cap.highlightColor !== "string" ||
				!COLOR_RE.test(cap.highlightColor)
			)
				return null;
			captions.highlightColor = cap.highlightColor.toLowerCase();
		}
	}

	const wordCorrections: EditState["wordCorrections"] = {};
	if (raw.wordCorrections !== undefined) {
		if (
			!raw.wordCorrections ||
			typeof raw.wordCorrections !== "object" ||
			Array.isArray(raw.wordCorrections)
		)
			return null;
		const corrections = Object.entries(raw.wordCorrections);
		if (corrections.length > 2000) return null;
		for (const [key, value] of corrections) {
			if (
				!/^[A-Za-z0-9_-]{1,64}:\d{1,9}:\d{1,9}$/.test(key) ||
				typeof value !== "string" ||
				!value.trim() ||
				value.length > 120 ||
				/[\r\n]/.test(value)
			)
				return null;
			wordCorrections[key] = value.trim();
		}
	}
	const layers: EditLayer[] = [];
	if (raw.layers !== undefined) {
		if (!Array.isArray(raw.layers) || raw.layers.length > MAX_EDIT_LAYERS)
			return null;
		const ids = new Set<string>();
		for (const layer of raw.layers) {
			if (!layer || typeof layer !== "object") return null;
			const {
				id,
				kind,
				startMs,
				endMs,
				position,
				size,
				text,
				assetId,
				name,
				volume,
			} = layer as Record<string, unknown>;
			if (
				typeof id !== "string" ||
				!ID_RE.test(id) ||
				ids.has(id) ||
				!isMs(startMs) ||
				!isMs(endMs) ||
				Math.round(endMs) <= Math.round(startMs)
			)
				return null;
			ids.add(id);
			const time = {
				id,
				startMs: Math.round(startMs),
				endMs: Math.round(endMs),
			};
			if (kind === "music") {
				if (
					!validAsset(assetId, name) ||
					typeof volume !== "number" ||
					!Number.isFinite(volume)
				)
					return null;
				layers.push({
					...time,
					kind,
					assetId: assetId as string,
					name: name as string,
					volume: clamp(volume, 0, 1),
				});
				continue;
			}
			if (
				!LAYER_POSITIONS.includes(position as LayerPosition) ||
				typeof size !== "number" ||
				!Number.isFinite(size)
			)
				return null;
			const box = {
				position: position as LayerPosition,
				size: clamp(size, 0.08, 0.85),
			};
			if (
				kind === "text" &&
				typeof text === "string" &&
				text.trim() &&
				text.length <= 80 &&
				!/[\r\n]/.test(text)
			) {
				layers.push({ ...time, ...box, kind, text: text.trim() });
			} else if (
				(kind === "image" || kind === "video") &&
				validAsset(assetId, name)
			) {
				layers.push({
					...time,
					...box,
					kind,
					assetId: assetId as string,
					name: name as string,
				});
			} else return null;
		}
	}
	return {
		version: 2,
		cuts,
		splits,
		scenes,
		tracks,
		canvas,
		captions,
		wordCorrections,
		layers,
		denoise: raw.denoise === true,
	};
}

function validAsset(id: unknown, name: unknown): boolean {
	return (
		typeof id === "string" &&
		/^[a-f0-9]{32}$/.test(id) &&
		typeof name === "string" &&
		name.trim().length > 0 &&
		name.length <= 120
	);
}

// ---------------------------------------------------------------------------
// Tracks of a take
// ---------------------------------------------------------------------------

/** One playable file per participant recording, as both editor and export see it. */
export interface TrackSource extends LayoutTrack {
	/** FinalOutput id. */
	id: string;
	name: string;
	avatar: string | null;
	width: number | null;
	height: number | null;
	fps: number | null;
	mimeType: string | null;
	masterKey: string;
	fileSize: bigint | null;
	/** Best audio for export: the lossless mic WAV when the participant has
	 *  one, else the master's own audio. */
	audioKey: string;
	/** Where the audio file's t=0 sits on the take's timeline. The WAV starts
	 *  with the RAW camera master, so it has the RAW offset even when the
	 *  picture comes from the ALIGNED file (which starts at 0). */
	audioOffsetMs: number;
}

export interface TakeSources {
	sessionId: string;
	spaceId: string | null;
	userId: string | null;
	title: string;
	/** Frame rate every master of the take was normalized to. */
	fps: number;
	selfHosted: boolean | null;
	durationMs: number;
	tracks: TrackSource[];
}

export async function loadTakeSources(
	sessionId: string,
): Promise<TakeSources | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			id: true,
			source: true,
			spaceId: true,
			userId: true,
			title: true,
			targetFps: true,
			selfHosted: true,
			space: { select: { title: true } },
			finalOutputs: {
				where: {
					type: "PER_PARTICIPANT",
					variant: { in: ["RAW", "ALIGNED"] },
					status: "READY",
					masterKey: { not: null },
				},
				select: {
					id: true,
					variant: true,
					sourceRecordingId: true,
					masterKey: true,
					audioWavKey: true,
					fileSize: true,
					mimeType: true,
					durationMs: true,
					width: true,
					height: true,
					fps: true,
					hasVideo: true,
					hasAudio: true,
					sourceRecording: {
						select: {
							id: true,
							isScreenShare: true,
							startOffsetMs: true,
							createdAt: true,
							participant: {
								select: {
									displayName: true,
									user: { select: { name: true, avatar: true } },
								},
							},
						},
					},
				},
			},
		},
	});
	if (!session) return null;
	if (session.source === "SCREEN_RECORDER") {
		if (!session.userId) return null;
		const tracks = await loadScreenEditorTracks(sessionId);
		return {
			sessionId,
			spaceId: null,
			userId: session.userId,
			title: session.title || "Untitled recording",
			fps: tracks[0]?.fps || session.targetFps || 30,
			selfHosted: session.selfHosted,
			durationMs: Math.max(
				0,
				...tracks.map((track) => track.offsetMs + track.durationMs),
			),
			tracks,
		};
	}
	if (!session.spaceId) return null;

	// The ALIGNED variant (black lead-in, already on the take's clock) when it
	// exists, else RAW placed at its own start offset.
	const bySource = new Map<string, typeof session.finalOutputs>();
	for (const output of session.finalOutputs) {
		if (!output.sourceRecordingId || !output.sourceRecording) continue;
		const list = bySource.get(output.sourceRecordingId) ?? [];
		list.push(output);
		bySource.set(output.sourceRecordingId, list);
	}

	// RAW master t=0 = the track's first chunk, which sits startOffsetMs +
	// firstChunk.startMs into the take (same math finalization uses).
	const recordingIds = [...bySource.keys()];
	const firstChunks = recordingIds.length
		? await prisma.recordingSegment.groupBy({
				by: ["participantRecordingId"],
				where: { participantRecordingId: { in: recordingIds } },
				_min: { startMs: true },
			})
		: [];
	const firstChunkStart = new Map(
		firstChunks.map((row) => [
			row.participantRecordingId,
			row._min.startMs ?? 0,
		]),
	);

	const ordered = [...bySource.values()].sort((a, b) => {
		const ra = a[0]?.sourceRecording;
		const rb = b[0]?.sourceRecording;
		// Cameras before screen shares, then in join order.
		if (!!ra?.isScreenShare !== !!rb?.isScreenShare) {
			return ra?.isScreenShare ? 1 : -1;
		}
		return (ra?.createdAt.getTime() ?? 0) - (rb?.createdAt.getTime() ?? 0);
	});

	const tracks: TrackSource[] = [];
	for (const list of ordered) {
		const aligned = list.find((o) => o.variant === "ALIGNED");
		const output = aligned ?? list.find((o) => o.variant === "RAW");
		const rec = output?.sourceRecording;
		if (!output?.masterKey || !rec) continue;
		const rawOffsetMs = Math.max(
			0,
			(rec.startOffsetMs ?? 0) + (firstChunkStart.get(rec.id) ?? 0),
		);
		const offsetMs = aligned ? 0 : rawOffsetMs;
		const person =
			rec.participant?.displayName || rec.participant?.user?.name || null;
		tracks.push({
			id: output.id,
			name: `${person ?? `Participant ${tracks.length + 1}`}${
				rec.isScreenShare ? " · Screen" : ""
			}`,
			avatar: rec.participant?.user?.avatar ?? null,
			isScreenShare: rec.isScreenShare,
			hasVideo: !!output.hasVideo,
			hasAudio: !!output.hasAudio,
			width: output.width,
			height: output.height,
			fps: output.fps,
			durationMs: output.durationMs ?? 0,
			offsetMs,
			mimeType: output.mimeType,
			masterKey: output.masterKey,
			fileSize: output.fileSize,
			audioKey: output.audioWavKey ?? output.masterKey,
			audioOffsetMs: output.audioWavKey ? rawOffsetMs : offsetMs,
		});
	}

	return {
		sessionId: session.id,
		spaceId: session.spaceId,
		userId: null,
		title: session.title || session.space?.title || "Untitled recording",
		fps: session.targetFps || 30,
		selfHosted: session.selfHosted,
		durationMs: tracks.reduce(
			(max, track) => Math.max(max, track.offsetMs + track.durationMs),
			0,
		),
		tracks,
	};
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

export interface StoredEdit {
	id: string;
	version: number;
	state: EditState;
}

async function getTakeEdit(
	sessionId: string,
	editId?: string,
): Promise<StoredEdit | null> {
	if (!editId) return getOrCreateMainEdit(sessionId);
	const edit = await prisma.edit.findFirst({
		where: { id: editId, recordingSessionId: sessionId },
		select: { id: true, version: true, state: true },
	});
	return edit
		? { ...edit, state: parseEditState(edit.state) ?? defaultEditState() }
		: null;
}

export async function createTakeClip(
	sessionId: string,
	editId: string,
	name: string,
	startMs: number,
	endMs: number,
): Promise<{ id: string } | null> {
	const [take, edit] = await Promise.all([
		loadTakeSources(sessionId),
		getTakeEdit(sessionId, editId),
	]);
	if (
		!take ||
		!edit ||
		!isMs(startMs) ||
		!isMs(endMs) ||
		startMs >= endMs ||
		endMs > take.durationMs
	)
		return null;
	const cuts = addCut(
		addCut(edit.state.cuts, 0, startMs, take.durationMs),
		endMs,
		take.durationMs,
		take.durationMs,
	);
	if (keptDuration(cuts, take.durationMs) <= 0) return null;
	return prisma.edit.create({
		data: {
			recordingSessionId: sessionId,
			kind: "clip",
			name,
			state: { ...edit.state, cuts } as object,
		},
		select: { id: true },
	});
}

/** The take's main edit, created on first open. */
export async function getOrCreateMainEdit(
	sessionId: string,
): Promise<StoredEdit> {
	return prisma.$transaction(
		async (tx) => {
			// Lock the parent row even when there is no edit row to lock yet.
			await tx.$queryRaw`
			SELECT "id" FROM "RecordingSession"
			WHERE "id" = ${sessionId} FOR NO KEY UPDATE
		`;
			const existing = await tx.edit.findFirst({
				where: { recordingSessionId: sessionId, kind: "main" },
				orderBy: [{ createdAt: "asc" }, { id: "asc" }],
				select: { id: true, version: true, state: true },
			});
			if (existing) {
				return {
					id: existing.id,
					version: existing.version,
					state: parseEditState(existing.state) ?? defaultEditState(),
				};
			}
			const state = defaultEditState();
			const created = await tx.edit.create({
				data: {
					recordingSessionId: sessionId,
					kind: "main",
					name: "Main edit",
					state: state as object,
				},
				select: { id: true, version: true },
			});
			return { ...created, state };
		},
		{ isolationLevel: "ReadCommitted" },
	);
}

export type SaveEditResult =
	| { ok: true; version: number }
	| { ok: false; reason: "NOT_FOUND" }
	| { ok: false; reason: "CONFLICT"; version: number };

const EDIT_HISTORY_LIMIT = 30;

export async function listEditVersions(sessionId: string, editId: string) {
	const edit = await prisma.edit.findFirst({
		where: { id: editId, recordingSessionId: sessionId },
		select: {
			version: true,
			updatedAt: true,
			revisions: {
				select: { version: true, savedAt: true },
				orderBy: { version: "desc" },
				take: EDIT_HISTORY_LIMIT - 1,
			},
		},
	});
	if (!edit) return null;
	return [
		{ version: edit.version, savedAt: edit.updatedAt, current: true },
		...edit.revisions
			.filter((revision) => revision.version < edit.version)
			.map((revision) => ({ ...revision, current: false })),
	];
}

export async function restoreEditVersion(
	sessionId: string,
	editId: string,
	baseVersion: number,
	version: number,
): Promise<SaveEditResult> {
	const revision = await prisma.editRevision.findFirst({
		where: { editId, version, edit: { recordingSessionId: sessionId } },
		select: { state: true },
	});
	const state = revision && parseEditState(revision.state);
	if (!state) return { ok: false, reason: "NOT_FOUND" };
	return saveEdit(sessionId, editId, baseVersion, state);
}

/**
 * Save only if nobody saved since `version`: a stale tab gets CONFLICT
 * instead of silently overwriting newer work.
 */
export async function saveEdit(
	sessionId: string,
	editId: string,
	version: number,
	state: EditState,
): Promise<SaveEditResult> {
	return prisma.$transaction(async (tx) => {
		const current = await tx.edit.findFirst({
			where: { id: editId, recordingSessionId: sessionId },
			select: { version: true, state: true, updatedAt: true },
		});
		if (!current) return { ok: false, reason: "NOT_FOUND" };
		if (current.version !== version) {
			return { ok: false, reason: "CONFLICT", version: current.version };
		}
		const updated = await tx.edit.updateMany({
			where: { id: editId, recordingSessionId: sessionId, version },
			data: { state: state as object, version: { increment: 1 } },
		});
		if (updated.count === 0) {
			const latest = await tx.edit.findFirst({
				where: { id: editId, recordingSessionId: sessionId },
				select: { version: true },
			});
			if (!latest) return { ok: false, reason: "NOT_FOUND" };
			return { ok: false, reason: "CONFLICT", version: latest.version };
		}
		const nextVersion = version + 1;
		await tx.editRevision.create({
			data: {
				editId,
				version,
				state: current.state as object,
				savedAt: current.updatedAt,
			},
		});
		await tx.editRevision.deleteMany({
			where: { editId, version: { lte: nextVersion - EDIT_HISTORY_LIMIT } },
		});
		return { ok: true, version: nextVersion };
	});
}

// ---------------------------------------------------------------------------
// The editor's view of a take
// ---------------------------------------------------------------------------

export interface EditorTrack
	extends Omit<
		TrackSource,
		"masterKey" | "fileSize" | "fps" | "audioKey" | "audioOffsetMs"
	> {
	url: string;
	/** Light 720p preview copy; null until the prep job has made it. */
	proxyUrl: string | null;
}

export interface EditorProject {
	sessionId: string;
	spaceId: string | null;
	title: string;
	durationMs: number;
	fps: number;
	/** Highest export quality the owner's plan allows. */
	maxQuality: number;
	tracks: EditorTrack[];
	edit: StoredEdit;
	edits: { id: string; name: string; kind: string }[];
}

export const EXPORT_QUALITIES = [720, 1080, 2160] as const;

async function maxExportQuality(take: TakeSources): Promise<number> {
	const limits = await sessionOutputLimits({
		spaceId: take.spaceId,
		userId: take.userId,
		selfHosted: take.selfHosted,
	});
	const allowed = EXPORT_QUALITIES.filter((q) => q <= limits.maxVideoHeight);
	return allowed[allowed.length - 1] ?? 720;
}

/** Media URLs per track; asks the worker for any prep that's missing. */
async function trackMedia(
	track: TrackSource,
): Promise<{ url: string; proxyUrl: string | null }> {
	const keys = prepKeys(track);
	const [url, hasProxy, hasPeaks] = await Promise.all([
		// The player keeps making range requests for as long as the editor is
		// open, so links must outlive a long editing session.
		presignGet(track.masterKey, { expiresInSeconds: EDITOR_URL_TTL_SECONDS }),
		track.hasVideo ? objectExists(keys.proxyKey) : Promise.resolve(false),
		objectExists(keys.peaksKey),
	]);
	if ((track.hasVideo && !hasProxy) || !hasPeaks) {
		await requestEditorPrepare(track.id);
	}
	return {
		url,
		proxyUrl: hasProxy
			? await presignGet(keys.proxyKey, {
					expiresInSeconds: EDITOR_URL_TTL_SECONDS,
				})
			: null,
	};
}

const toEditorTrack = async (track: TrackSource): Promise<EditorTrack> => {
	const {
		masterKey: _m,
		fileSize: _f,
		fps: _fps,
		audioKey: _a,
		audioOffsetMs: _ao,
		...rest
	} = track;
	return { ...rest, ...(await trackMedia(track)) };
};

export async function getEditorProject(
	sessionId: string,
	editId?: string,
): Promise<EditorProject | null> {
	const take = await loadTakeSources(sessionId);
	if (!take) return null;
	const [tracks, edit, maxQuality] = await Promise.all([
		Promise.all(take.tracks.map(toEditorTrack)),
		getTakeEdit(sessionId, editId),
		maxExportQuality(take),
	]);
	if (!edit) return null;
	const edits = await prisma.edit.findMany({
		where: { recordingSessionId: sessionId },
		select: { id: true, name: true, kind: true },
		orderBy: { createdAt: "asc" },
	});
	// Drop settings for tracks that no longer exist (a re-finalized output).
	const ids = new Set(tracks.map((t) => t.id));
	for (const id of Object.keys(edit.state.tracks)) {
		if (!ids.has(id)) delete edit.state.tracks[id];
	}
	return {
		sessionId: take.sessionId,
		spaceId: take.spaceId,
		title: take.title,
		durationMs: take.durationMs,
		fps: take.fps,
		maxQuality,
		tracks,
		edit,
		edits,
	};
}

/** Proxy URLs only, for an open editor polling until prep finishes. */
export async function getEditorMedia(
	sessionId: string,
): Promise<{ id: string; proxyUrl: string | null }[] | null> {
	const take = await loadTakeSources(sessionId);
	if (!take) return null;
	return Promise.all(
		take.tracks.map(async (track) => ({
			id: track.id,
			proxyUrl: (await trackMedia(track)).proxyUrl,
		})),
	);
}

// ---------------------------------------------------------------------------
// Waveform peaks
// ---------------------------------------------------------------------------

export interface Peaks {
	peaksPerSecond: number;
	/** 0-255 peak amplitude per bucket, base64. */
	data: string;
}

/** A track's waveform, or null while the prep job is still building it. */
export async function getTrackPeaks(
	sessionId: string,
	outputId: string,
): Promise<Peaks | null | "NOT_FOUND"> {
	const screenTrack = outputId.startsWith("screen_")
		? (await loadScreenEditorTracks(sessionId)).find(
				(track) => track.id === outputId,
			)
		: undefined;
	const output =
		screenTrack ??
		(await prisma.finalOutput.findFirst({
			where: {
				id: outputId,
				recordingSessionId: sessionId,
				status: "READY",
				masterKey: { not: null },
			},
			select: { masterKey: true, fileSize: true },
		}));
	if (!output?.masterKey) return "NOT_FOUND";
	const { peaksKey } = prepKeys({
		masterKey: output.masterKey,
		fileSize: output.fileSize,
	});
	if (await objectExists(peaksKey)) {
		const buf = await getObjectBuffer(peaksKey);
		return { peaksPerSecond: PEAKS_PER_SECOND, data: buf.toString("base64") };
	}
	await requestEditorPrepare(outputId);
	return null;
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

/** Renders that may run at once per edit, so a double click doesn't double-bill. */
const MAX_ACTIVE_EXPORTS = 2;

export type CreateExportResult =
	| { ok: true; exportId: string }
	| {
			ok: false;
			reason: "QUALITY" | "EMPTY" | "BUSY" | "NOT_FOUND";
			message: string;
	  };

export async function createExport(
	sessionId: string,
	options: {
		format?: EditorExportFormat;
		quality?: number;
		normalizeAudio: boolean;
		editId?: string;
	},
): Promise<CreateExportResult> {
	const format = options.format ?? "mp4";
	const quality = options.quality ?? Number.NaN;
	const take = await loadTakeSources(sessionId);
	if (!take)
		return { ok: false, reason: "NOT_FOUND", message: "Recording not found!" };
	if (take.tracks.length === 0 || take.durationMs <= 0) {
		return {
			ok: false,
			reason: "EMPTY",
			message: "This recording has no finished tracks yet!",
		};
	}
	if (format === "mp4") {
		const maxQuality = await maxExportQuality(take);
		if (
			!(EXPORT_QUALITIES as readonly number[]).includes(quality) ||
			quality > maxQuality
		) {
			return {
				ok: false,
				reason: "QUALITY",
				message: `Your plan exports up to ${maxQuality}p.`,
			};
		}
	}

	const edit = await getTakeEdit(sessionId, options.editId);
	if (!edit)
		return { ok: false, reason: "NOT_FOUND", message: "Edit not found." };
	if (format !== "mp4") {
		const plan = buildRenderPlan(
			edit.state,
			take.tracks,
			take.durationMs,
			take.fps,
			{
				width: 1920,
				height: 1080,
			},
		);
		if (
			!hasRetainedMusic(plan) &&
			!take.tracks.some((track) =>
				hasRetainedTrackAudio(plan, edit.state, track),
			)
		) {
			return { ok: false, reason: "EMPTY", message: NO_AUDIBLE_EXPORT_AUDIO };
		}
	}
	const watermark =
		format === "mp4" &&
		(
			await sessionOutputLimits({
				spaceId: take.spaceId,
				userId: take.userId,
				selfHosted: take.selfHosted,
			})
		).watermark;
	const reservation = await prisma.$transaction(
		async (tx): Promise<CreateExportResult> => {
			// All formats share one admission limit, including concurrent requests.
			const [target] = await tx.$queryRaw<{ id: string }[]>`
			SELECT "id" FROM "Edit" WHERE "id" = ${edit.id} FOR UPDATE
		`;
			if (!target)
				return { ok: false, reason: "NOT_FOUND", message: "Edit not found." };
			const active = await tx.editExport.count({
				where: { editId: edit.id, status: { in: ["QUEUED", "RENDERING"] } },
			});
			if (active >= MAX_ACTIVE_EXPORTS) {
				return {
					ok: false,
					reason: "BUSY",
					message: "Wait for the current exports to finish first.",
				};
			}
			const row = await tx.editExport.create({
				data: {
					editId: edit.id,
					format,
					quality: format === "mp4" ? quality : null,
					editVersion: edit.version,
					// Freeze the edit: later changes don't alter a render in flight.
					state: edit.state as object,
					normalizeAudio: options.normalizeAudio,
					watermark,
				},
				select: { id: true },
			});
			return { ok: true, exportId: row.id };
		},
	);
	if (!reservation.ok) return reservation;
	const { exportId } = reservation;

	if (isQueueConfigured()) {
		try {
			await enqueueExport(exportId);
		} catch (error) {
			// The maintenance sweep (or a retry) can pick a queued row up later.
			console.error(`[Editor] export enqueue failed for ${exportId}:`, error);
		}
	} else {
		// Local dev without Redis: render here.
		const { renderExport } = await import("./editor-export-service.ts");
		void renderExport(exportId).catch((error) =>
			console.error(`[Editor] export ${exportId} failed:`, error),
		);
	}
	return reservation;
}

export interface ExportSummary {
	id: string;
	format: EditorExportFormat;
	quality: number | null;
	status: string;
	progress: number;
	editVersion: number;
	width: number | null;
	height: number | null;
	durationMs: number | null;
	fileSize: string | null;
	error: string | null;
	createdAt: Date;
	finishedAt: Date | null;
	downloadUrl: string | null;
}

const safeName = (title: string) =>
	title
		.replace(/[^\p{L}\p{N} _-]+/gu, "")
		.trim()
		.replace(/\s+/g, "-")
		.slice(0, 80) || "openside-edit";

/** A render that hasn't moved in this long lost its worker (a crash, a
 *  redeploy, or no export worker deployed at all). */
const STALE_EXPORT_MS = 45 * 60 * 1000;

export async function listExports(
	sessionId: string,
	editId?: string,
): Promise<ExportSummary[]> {
	// Every finished chunk bumps updatedAt, so an old one means nobody's on it.
	await prisma.editExport.updateMany({
		where: {
			edit: { recordingSessionId: sessionId },
			status: { in: ["QUEUED", "RENDERING"] },
			updatedAt: { lt: new Date(Date.now() - STALE_EXPORT_MS) },
		},
		data: {
			status: "FAILED",
			error: "The render stopped responding.",
			finishedAt: new Date(),
		},
	});
	const [rows, session] = await Promise.all([
		prisma.editExport.findMany({
			where: {
				edit: {
					recordingSessionId: sessionId,
					...(editId ? { id: editId } : { kind: "main" }),
				},
				status: { not: "CANCELED" },
			},
			orderBy: { createdAt: "desc" },
			take: 20,
			include: { edit: { select: { kind: true, name: true } } },
		}),
		prisma.recordingSession.findUnique({
			where: { id: sessionId },
			select: { title: true, space: { select: { title: true } } },
		}),
	]);
	const title = safeName(session?.title || session?.space?.title || "");
	return Promise.all(
		rows.map(async (row) => ({
			id: row.id,
			format: row.format,
			quality: row.quality,
			status: row.status,
			progress: row.progress,
			editVersion: row.editVersion,
			width: row.width,
			height: row.height,
			durationMs: row.durationMs,
			fileSize: row.fileSize?.toString() ?? null,
			error:
				row.status === "FAILED"
					? row.error === NO_AUDIBLE_EXPORT_AUDIO
						? row.error
						: "The render failed."
					: null,
			createdAt: row.createdAt,
			finishedAt: row.finishedAt,
			downloadUrl:
				row.status === "READY" && row.outputKey
					? await presignGet(row.outputKey, {
							downloadName:
								row.format === "mp4"
									? `${title}-${row.quality}p.mp4`
									: `${row.edit.kind === "clip" ? safeName(row.edit.name) : title}.${row.format}`,
						})
					: null,
		})),
	);
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

type SessionAccess =
	| { ok: true }
	| { ok: false; reason: "NOT_FOUND" | "FORBIDDEN" | "PLAN" };

/** Only the recording owner edits a take, and only on Pro or self-host. */
export async function checkEditorAccess(
	sessionId: string,
	userId: string,
	access: "edit" | "manage-review-links" = "edit",
): Promise<SessionAccess> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: {
			source: true,
			spaceId: true,
			userId: true,
			selfHosted: true,
			space: { select: { hostId: true } },
		},
	});
	if (!session) return { ok: false, reason: "NOT_FOUND" };
	const ownerId =
		session.source === "SPACE" ? session.space?.hostId : session.userId;
	if (ownerId !== userId) {
		return { ok: false, reason: "FORBIDDEN" };
	}
	if (
		access === "edit" &&
		!(await sessionEditorAllowed({
			spaceId: session.spaceId,
			userId: session.userId,
			selfHosted: session.selfHosted,
		}))
	) {
		return { ok: false, reason: "PLAN" };
	}
	return { ok: true };
}

/**
 * Stop a render that's queued or running, or remove a finished one (and its
 * file). Returns what happened, or null when the export isn't this take's.
 */
export async function cancelOrDeleteExport(
	sessionId: string,
	exportId: string,
): Promise<"canceled" | "deleted" | null> {
	const row = await prisma.editExport.findFirst({
		where: { id: exportId, edit: { recordingSessionId: sessionId } },
		select: { status: true, outputKey: true },
	});
	if (!row) return null;
	if (row.status === "QUEUED" || row.status === "RENDERING") {
		await prisma.editExport.update({
			where: { id: exportId },
			data: { status: "CANCELED", finishedAt: new Date() },
		});
		await removeQueuedExport(exportId).catch((error) =>
			console.error(
				`[Editor] could not drop queued export ${exportId}:`,
				error,
			),
		);
		return "canceled";
	}
	if (row.outputKey) await deleteObjects([row.outputKey]);
	await prisma.editExport.delete({ where: { id: exportId } });
	return "deleted";
}
