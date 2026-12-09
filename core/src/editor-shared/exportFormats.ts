export const EXPORT_FORMATS = ["mp4", "wav", "mp3"] as const;

export type EditorExportFormat = (typeof EXPORT_FORMATS)[number];
export type AudioExportFormat = Exclude<EditorExportFormat, "mp4">;

export const EXPORT_CONTENT_TYPE: Record<EditorExportFormat, string> = {
	mp4: "video/mp4",
	wav: "audio/wav",
	mp3: "audio/mpeg",
};

export function isEditorExportFormat(
	value: unknown,
): value is EditorExportFormat {
	return EXPORT_FORMATS.some((format) => format === value);
}
