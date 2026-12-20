import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

// Dedicated local database and Redis DB with no worker consuming the queue.
const db = new URL(process.env.FINALIZE_ROTATION_TEST_DATABASE_URL ?? "");
assert.equal(db.hostname, "127.0.0.1");
assert.equal(db.pathname, "/openside_finalize_rotation_test");
assert.equal(db.search, "");
const redis = process.env.FINALIZE_ROTATION_TEST_REDIS_URL;
assert.equal(redis, "redis://127.0.0.1:55484/13");
process.env.DATABASE_URL = db.href;
process.env.REDIS_URL = redis;
process.env.FINALIZE_WORKER_WAKE_URL = "";
process.env.GENERAL_WORKER_WAKE_URL = "";
process.env.EXPORT_WORKER_WAKE_URL = "";
process.env.WORKER_WAKE_URL = "";

const { prisma } = await import("../src/db/index.ts");
const { getFinalizeQueue, closeQueueConnections } = await import(
	"../src/lib/queue.ts"
);
const { reconcileStaleRecordingSessions } = await import(
	"../src/services/recording-service.ts"
);
after(async () => {
	await closeQueueConnections();
	await prisma.$disconnect();
});

test("meeting and screen recovery reach the next page while earlier jobs wait", async (t) => {
	const owner = randomUUID();
	const meetings = Array.from(
		{ length: 26 },
		(_, i) => `${owner}-meeting-${i}`,
	);
	const screens = Array.from({ length: 26 }, (_, i) => `${owner}-screen-${i}`);
	const ids = [...meetings, ...screens];
	const pending = async () =>
		(await getFinalizeQueue().getWaiting()).filter((job) =>
			ids.includes(job.data.recordingSessionId),
		);
	t.after(async () => {
		for (const job of await pending()) await job.remove();
		await prisma.participantRecording.deleteMany({
			where: { recordingSessionId: { in: ids } },
		});
		await prisma.recordingSession.deleteMany({ where: { id: { in: ids } } });
		await prisma.space.deleteMany({ where: { id: owner } });
		await prisma.user.deleteMany({ where: { id: owner } });
	});
	await prisma.user.create({
		data: {
			id: owner,
			name: "Test host",
			clerkId: owner,
			email: `${owner}@example.invalid`,
		},
	});
	await prisma.space.create({
		data: { id: owner, title: "Test room", joinCode: owner, hostId: owner },
	});
	await prisma.recordingSession.createMany({
		data: ids.map((id) => ({
			id,
			spaceRecordingSessionId: id,
			status: "STOPPED" as const,
			stoppedAt: new Date(),
			...(meetings.includes(id)
				? { source: "SPACE" as const, spaceId: owner }
				: { source: "SCREEN_RECORDER" as const, userId: owner }),
		})),
	});
	await prisma.participantRecording.createMany({
		data: ids.map((id) => ({
			recordingSessionId: id,
			type: "VIDEO" as const,
			isComplete: true,
			status: "UPLOADED" as const,
		})),
	});

	await reconcileStaleRecordingSessions();
	const first = await pending();
	assert.equal(first.filter((job) => job.data.recordingId).length, 25);
	assert.equal(first.filter((job) => !job.data.recordingId).length, 25);

	await reconcileStaleRecordingSessions();
	const all = await pending();
	assert.deepEqual(
		all.map((job) => job.data.recordingSessionId).sort(),
		ids.sort(),
	);
});
