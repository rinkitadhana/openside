import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, after, test } from "node:test";

const url = new URL(process.env.RECOVERY_TEST_DATABASE_URL ?? "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/openside_recovery_test");
assert.equal(url.search, "");
process.env.DATABASE_URL = url.href;
process.env.REDIS_URL = "";
process.env.STALE_RECORDING_UPLOAD_MS = "600000";
const { prisma } = await import("../src/db/index.ts");
const { setRecordingEventPublisher } = await import(
	"../src/lib/recording-events.ts"
);
const { createSegment, reconcileStaleRecordingSessions } = await import(
	"../src/services/recording-service.ts"
);
after(() => prisma.$disconnect());

async function fixture(t: TestContext, screen = false) {
	const id = randomUUID();
	const events: string[] = [];
	setRecordingEventPublisher({
		started() {},
		pauseChanged() {},
		stopped(room, take) {
			if (room === id) events.push(take);
		},
	});
	await prisma.user.create({
		data: { id, clerkId: id, name: "Recovery", email: `${id}@example.invalid` },
	});
	if (!screen)
		await prisma.space.create({
			data: {
				id,
				hostId: id,
				title: "Recovery",
				joinCode: id,
				recordingStatus: "RECORDING",
			},
		});
	await prisma.recordingSession.create({
		data: {
			id,
			spaceRecordingSessionId: id,
			startedAt: new Date(Date.now() - 1200000),
			...(screen ? { source: "SCREEN_RECORDER", userId: id } : { spaceId: id }),
		},
	});
	t.after(async () => {
		await prisma.recordingSegment.deleteMany({
			where: { spaceRecordingSessionId: id },
		});
		await prisma.participantRecording.deleteMany({
			where: { recordingSessionId: id },
		});
		await prisma.recordingSession.deleteMany({
			where: { OR: [{ spaceId: id }, { id }] },
		});
		await prisma.space.deleteMany({ where: { id } });
		await prisma.user.delete({ where: { id } });
	});
	const read = (key = id) =>
		prisma.recordingSession.findUniqueOrThrow({ where: { id: key } });
	const room = () => prisma.space.findUniqueOrThrow({ where: { id } });
	return { id, events, read, room };
}

for (const activity of [
	"chunk",
	"in-flight chunk",
	"screen heartbeat",
	"paused heartbeat",
	"restart",
	"two sweeps",
]) {
	test(`recording recovery rechecks ${activity} after selection`, async (t) => {
		const screen = activity === "screen heartbeat";
		const { id, events, read, room } = await fixture(t, screen);
		const next = randomUUID();
		if (activity === "chunk" || activity === "in-flight chunk")
			await prisma.participantRecording.create({
				data: { id, recordingSessionId: id, type: "AUDIO" },
			});
		const sweeps: Promise<void>[] = [];
		await prisma.$transaction(
			async (tx) => {
				if (activity === "in-flight chunk") {
					await tx.participantRecording.update({
						where: { id },
						data: { lastChunkAt: new Date() },
					});
				} else {
					if (!screen)
						await tx.$queryRaw`SELECT id FROM "Space" WHERE id=${id} FOR UPDATE`;
					await tx.$queryRaw`SELECT id FROM "RecordingSession" WHERE id=${id} FOR UPDATE`;
				}
				sweeps.push(reconcileStaleRecordingSessions());
				if (activity === "two sweeps")
					sweeps.push(reconcileStaleRecordingSessions());
				// Wait until each sweep has selected this take and reached its first write or lock.
				await t.waitFor(
					async () => {
						await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
						const [row] = await tx.$queryRaw<
							{ waiting: number }[]
						>`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()`;
						assert.equal(row?.waiting, sweeps.length);
					},
					{ timeout: 5000 },
				);
				if (activity === "chunk") {
					await createSegment({
						participantRecordingId: id,
						participantId: id,
						spaceRecordingSessionId: id,
						spaceId: id,
						sequenceNumber: 1,
						assetKey: "test",
						startMs: 1000,
						durationMs: 1000,
						sizeBytes: 5n,
					});
				} else if (activity === "restart") {
					await tx.recordingSession.update({
						where: { id },
						data: { status: "STOPPED", stoppedAt: new Date() },
					});
					await tx.space.update({
						where: { id },
						data: { recordingStatus: "STOPPED" },
					});
					await tx.space.update({
						where: { id },
						data: { recordingStatus: "RECORDING" },
					});
					await tx.recordingSession.create({
						data: { id: next, spaceId: id, spaceRecordingSessionId: next },
					});
				} else if (screen || activity === "paused heartbeat") {
					await tx.recordingSession.update({
						where: { id },
						data: {
							lastHeartbeatAt: new Date(),
							pausedAt: screen ? null : new Date(),
						},
					});
				}
			},
			{ timeout: 12000 },
		);
		await Promise.all(sweeps);
		const abandoned = activity === "two sweeps";
		assert.equal(
			(await read(activity === "restart" ? next : id)).status,
			abandoned ? "STOPPED" : "ACTIVE",
		);
		if (!screen)
			assert.equal(
				(await room()).recordingStatus,
				abandoned ? "STOPPED" : "RECORDING",
			);
		assert.deepEqual(events, abandoned ? [id] : []);
	});
}

test("an unpaused meeting heartbeat alone does not replace media", async (t) => {
	const { id, events, read, room } = await fixture(t);
	await prisma.recordingSession.update({
		where: { id },
		data: { lastHeartbeatAt: new Date() },
	});
	await reconcileStaleRecordingSessions();
	assert.equal((await read()).status, "STOPPED");
	assert.equal((await room()).recordingStatus, "STOPPED");
	assert.deepEqual(events, [id]);
});
