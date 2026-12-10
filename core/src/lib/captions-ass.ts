/**
 * Captions → an ASS subtitle file for ffmpeg's `ass` filter (libass).
 *
 * The look matches the editor preview: bold DejaVu Sans (the font bundled in
 * core/assets/fonts and served to the editor), white text with a black outline
 * or a dark box, the spoken word in the highlight color. Each word gets its own event with
 * that word colored, so the highlight steps word by word.
 */

import type { CaptionCue } from "../editor-shared/captions.ts";
import { unitScale } from "../editor-shared/layout.ts";
import {
	type CaptionSettings,
	DEFAULT_CAPTION_HIGHLIGHT,
} from "../editor-shared/types.ts";

const WHITE = "&H00FFFFFF&";

const ALIGNMENT = { bottom: 2, middle: 5, top: 8 } as const;

function assTime(ms: number): string {
	const cs = Math.max(0, Math.round(ms / 10));
	const h = Math.floor(cs / 360000);
	const m = Math.floor((cs % 360000) / 6000);
	const s = Math.floor((cs % 6000) / 100);
	const c = cs % 100;
	return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

/** ASS treats {} as override blocks and \\ as escapes. */
const escapeText = (text: string) =>
	text.replace(/\\/g, "/").replace(/[{}]/g, (c) => (c === "{" ? "(" : ")"));

/**
 * The captions inside [fromMs, toMs) of the output, re-timed so `fromMs` is
 * 0 (each export chunk is its own encode, starting at 0).
 */
export function buildAss(params: {
	cues: CaptionCue[];
	fromMs: number;
	toMs: number;
	settings: CaptionSettings;
	width: number;
	height: number;
}): string | null {
	const { cues, fromMs, toMs, settings, width, height } = params;
	const visible = cues.filter((c) => c.endMs > fromMs && c.startMs < toMs);
	if (visible.length === 0) return null;

	const unit = unitScale(width, height);
	const size = Math.round(settings.size * unit);
	const box = settings.style === "box";
	const color = settings.highlightColor ?? DEFAULT_CAPTION_HIGHLIGHT;
	const highlight =
		`&H00${color.slice(5, 7)}${color.slice(3, 5)}${color.slice(1, 3)}&`.toUpperCase();
	const outline = box
		? Math.round(size * 0.28)
		: Math.max(2, Math.round(size * 0.09));
	const marginV = Math.round(height * 0.08);
	const marginH = Math.round(width * 0.06);
	// Box: OutlineColour paints the box (BorderStyle 3), ~65% opaque.
	const outlineColour = box ? "&H59000000&" : "&H00000000&";

	const lines = [
		"[Script Info]",
		"ScriptType: v4.00+",
		`PlayResX: ${width}`,
		`PlayResY: ${height}`,
		"WrapStyle: 0",
		"ScaledBorderAndShadow: yes",
		"",
		"[V4+ Styles]",
		"Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
		`Style: Default,DejaVu Sans,${size},${WHITE},${WHITE},${outlineColour},&H80000000&,-1,0,0,0,100,100,0,0,${box ? 3 : 1},${outline},0,${ALIGNMENT[settings.position]},${marginH},${marginH},${marginV},1`,
		"",
		"[Events]",
		"Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
	];

	const clip = (ms: number) => Math.min(toMs, Math.max(fromMs, ms)) - fromMs;
	for (const cue of visible) {
		const texts = cue.words.map((w) => escapeText(w.text));
		if (!settings.highlight) {
			lines.push(
				`Dialogue: 0,${assTime(clip(cue.startMs))},${assTime(clip(cue.endMs))},Default,,0,0,0,,${texts.join(" ")}`,
			);
			continue;
		}
		cue.words.forEach((word, i) => {
			const start = i === 0 ? cue.startMs : word.startMs;
			const end = cue.words[i + 1]?.startMs ?? cue.endMs;
			if (clip(end) <= clip(start)) return;
			const text = texts
				.map((t, j) => (j === i ? `{\\c${highlight}}${t}{\\c${WHITE}}` : t))
				.join(" ");
			lines.push(
				`Dialogue: 0,${assTime(clip(start))},${assTime(clip(end))},Default,,0,0,0,,${text}`,
			);
		});
	}
	return `${lines.join("\n")}\n`;
}
