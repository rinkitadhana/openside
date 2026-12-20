import { randomUUID } from "node:crypto";
import { prisma } from "../db/index.ts";
import {
	EXPORT_CONTENT_TYPE,
	type EditorExportFormat,
} from "../editor-shared/exportFormats.ts";
import { deleteObjects, putFileObject } from "./storage-service.ts";

export class ExportCanceledError extends Error {
	constructor() {
		super("Export canceled or superseded");
	}
}

interface RenderOutput {
	prefix: string;
	format: EditorExportFormat;
	path: string;
	width: number | null;
	height: number | null;
	durationMs: number;
	fileSize: bigint;
}

export async function claimExport(
	id: string,
	storage = { putFileObject, deleteObjects },
) {
	const renderToken = randomUUID();
	const owned = { id, status: "RENDERING" as const, renderToken };
	const claimed = await prisma.editExport.updateMany({
		where: {
			id,
			OR: [
				{ status: { in: ["QUEUED", "RENDERING"] } },
				{ status: "FAILED", startedAt: { not: null } },
			],
		},
		data: {
			status: "RENDERING",
			renderToken,
			progress: 0,
			startedAt: new Date(),
			finishedAt: null,
			error: null,
		},
	});
	if (!claimed.count) return null;

	async function check() {
		const current = await prisma.editExport.findUnique({
			where: owned,
			select: { id: true },
		});
		if (!current) throw new ExportCanceledError();
	}

	let last = 0;
	async function progress(value: number) {
		if (value - last < 0.01 && value < 1) return;
		last = value;
		await prisma.editExport
			.updateMany({
				where: { ...owned, progress: { lt: value } },
				data: { progress: value },
			})
			.catch(() => undefined);
	}

	async function fail(error: unknown) {
		await prisma.editExport.updateMany({
			where: owned,
			data: {
				status: "FAILED",
				renderToken: null,
				error: (error instanceof Error ? error.message : String(error)).slice(
					0,
					2000,
				),
				finishedAt: new Date(),
			},
		});
	}

	async function publish({
		prefix,
		format,
		path,
		width,
		height,
		durationMs,
		fileSize,
	}: RenderOutput) {
		await check();
		const outputKey = `${prefix}/${id}-${renderToken}.${format}`;
		await storage.putFileObject(outputKey, path, EXPORT_CONTENT_TYPE[format]);
		const finished = await prisma.editExport.updateMany({
			where: owned,
			data: {
				status: "READY",
				progress: 1,
				renderToken: null,
				outputKey,
				width,
				height,
				durationMs,
				fileSize,
				finishedAt: new Date(),
			},
		});
		if (!finished.count) {
			// Only a confirmed lost claim makes this upload safe to discard.
			await storage.deleteObjects([outputKey]);
			throw new ExportCanceledError();
		}
	}

	return { check, progress, fail, publish };
}
