import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";

// Use an isolated Redis instance. The test worker consumes the export queue.
const db = new URL(process.env.EXPORT_TEST_DATABASE_URL ?? "");
assert.equal(db.hostname, "127.0.0.1");
assert.equal(db.pathname, "/openside_export_test");
assert.equal(db.search, "");
const redis = process.env.EXPORT_TEST_REDIS_URL;
assert.equal(redis, "redis://127.0.0.1:55484/15");
process.env.DATABASE_URL = db.href;
process.env.REDIS_URL = redis;
process.env.EXPORT_WORKER_WAKE_URL = "";
process.env.WORKER_WAKE_URL = "";

const { prisma } = await import("../src/db/index.ts");
const { enqueueExport, EXPORT_QUEUE } = await import("../src/lib/queue.ts");

test(
	"recover missing and unacknowledged exports without a list request",
	{ timeout: 20000 },
	async (t) => {
		const connection = new IORedis(redis, { maxRetriesPerRequest: null });
		const queue = new Queue(EXPORT_QUEUE, { connection });
		const ids: string[] = [];
		t.after(async () => {
			for (const id of ids) await queue.remove(`export-${id}`);
			await queue.close();
			connection.disconnect();
		});
		assert.equal(await queue.count(), 0);
		const session = await prisma.recordingSession.create({
			data: {
				spaceRecordingSessionId: randomUUID(),
				source: "SCREEN_RECORDER",
				status: "READY",
			},
		});
		t.after(async () => {
			await prisma.recordingSession.delete({ where: { id: session.id } });
			await prisma.$disconnect();
		});
		const edit = await prisma.edit.create({
			data: { recordingSessionId: session.id, state: {}, name: "Dispatch" },
		});
		const reserve = (age = 120_000) =>
			prisma.editExport.create({
				data: {
					editId: edit.id,
					editVersion: 1,
					createdAt: new Date(Date.now() - age),
					updatedAt: new Date(Date.now() - age),
				},
			});
		const missing = await reserve();
		const lost = await reserve();
		ids.push(missing.id, lost.id);
		const { sweepQueuedExports } = await import(
			"../src/services/export-dispatch-service.ts"
		);
		await sweepQueuedExports(async (id) => {
			if (id === lost.id) await enqueueExport(id);
			throw new Error("Simulated disconnect");
		});
		assert.equal(await queue.count(), 1);
		const original = await queue.getJob(`export-${lost.id}`);
		assert.ok(original?.id);
		await prisma.editExport.updateMany({
			where: { editId: edit.id },
			data: { updatedAt: new Date(Date.now() - 120_000) },
		});
		await Promise.all([sweepQueuedExports(), sweepQueuedExports()]);
		assert.equal(await queue.count(), 2);
		assert.equal(
			(await queue.getJob(original.id))?.timestamp,
			original.timestamp,
		);

		const rendered: string[] = [];
		const worker = new Worker(
			EXPORT_QUEUE,
			async (job) => {
				rendered.push(job.data.exportId);
				await prisma.editExport.updateMany({
					where: { id: job.data.exportId, status: "QUEUED" },
					data: { status: "READY" },
				});
			},
			{ connection },
		);
		try {
			await t.waitFor(
				async () => assert.equal(await queue.getCompletedCount(), 2),
				{ timeout: 5000 },
			);
		} finally {
			await worker.close();
		}
		assert.deepEqual(rendered.sort(), ids.slice().sort());
		assert.equal(await enqueueExport(lost.id), "failed");
		assert.equal(await queue.count(), 0);
		const expired = await reserve(46 * 60_000);
		await sweepQueuedExports();
		const row = await prisma.editExport.findUniqueOrThrow({
			where: { id: expired.id },
		});
		assert.equal(row.status, "FAILED");
		assert.ok(row.finishedAt);
		const { renderExport } = await import(
			"../src/services/editor-export-service.ts"
		);
		await renderExport(expired.id);
		const afterLateDelivery = await prisma.editExport.findUniqueOrThrow({
			where: { id: expired.id },
		});
		assert.equal(afterLateDelivery.startedAt, null);
		assert.equal(afterLateDelivery.status, "FAILED");
		assert.equal(
			await prisma.editExport.count({
				where: { editId: edit.id, status: "QUEUED" },
			}),
			0,
		);
	},
);
