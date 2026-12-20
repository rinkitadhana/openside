import { prisma } from "../db/index.ts";
import { enqueueExport, isQueueConfigured } from "../lib/queue.ts";

export const STALE_EXPORT_MS = 45 * 60 * 1000;
const RETRY_MS = 60_000;

async function failQueuedExports(
	where: { id: string } | { createdAt: { lt: Date } },
) {
	await prisma.editExport.updateMany({
		where: { ...where, status: "QUEUED" },
		data: {
			status: "FAILED",
			error: "The render could not be started.",
			finishedAt: new Date(),
		},
	});
}

export async function dispatchExport(id: string, publish = enqueueExport) {
	let result: Awaited<ReturnType<typeof enqueueExport>>;
	try {
		result = await publish(id);
	} catch (error) {
		// Redis may have accepted the job. Reconcile by the same ID next time.
		console.error(`[Editor] export dispatch unconfirmed for ${id}:`, error);
		return;
	}
	if (result === "failed") await failQueuedExports({ id });
}

export async function sweepQueuedExports(publish = enqueueExport) {
	if (!isQueueConfigured()) return;
	const now = new Date();
	await failQueuedExports({
		createdAt: { lt: new Date(now.getTime() - STALE_EXPORT_MS) },
	});
	const due = await prisma.editExport.findMany({
		where: {
			status: "QUEUED",
			updatedAt: { lt: new Date(now.getTime() - RETRY_MS) },
		},
		orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
		select: { id: true, updatedAt: true },
		take: 20,
	});
	// Rotate through waiting rows across replicas without extending their deadline.
	for (let offset = 0; offset < due.length; offset += 5) {
		await Promise.all(
			due.slice(offset, offset + 5).map(async ({ id, updatedAt }) => {
				const claimed = await prisma.editExport.updateMany({
					where: { id, status: "QUEUED", updatedAt },
					data: { updatedAt: now },
				});
				if (claimed.count) await dispatchExport(id, publish);
			}),
		);
	}
}
