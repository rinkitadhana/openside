import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, after, test } from "node:test";

// The sweep visits every active recording. Use a dedicated, migrated local database.
const url = new URL(process.env.METERING_TEST_DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
assert.equal(url.pathname, "/openside_metering_test");
assert.equal(url.search, "");
process.env.DATABASE_URL = url.href;

const { prisma } = await import("../src/db/index.ts");
const {
	heartbeatSession,
	pauseSessionMetering,
	resumeSessionMetering,
	sweepActiveRecordingUsage,
	reconcileRecordedSeconds,
} = await import("../src/services/usage-service.ts");
after(() => prisma.$disconnect());

const now = Date.UTC(2026, 11, 15);
const startedAt = new Date(now - 60_000);
const periodStart = new Date(Date.UTC(2026, 11, 1));
const periodEnd = new Date(Date.UTC(2027, 0, 1));
const before = { metered: 0, used: 71_980, topUp: 100, clock: null };

async function fixture(t: TestContext, active: boolean) {
	t.mock.timers.enable({ apis: ["Date"], now });
	const id = randomUUID();
	await prisma.user.create({
		data: {
			id,
			clerkId: id,
			email: `${id}@example.invalid`,
			name: "Meter test",
			plan: "PRO",
			currentPeriodStart: periodStart,
			currentPeriodEnd: periodEnd,
			topUpSeconds: before.topUp,
			usagePeriods: {
				create: { id, periodStart, periodEnd, secondsUsed: before.used },
			},
		},
	});
	await prisma.recordingSession.create({
		data: {
			id,
			userId: id,
			spaceRecordingSessionId: id,
			source: "SCREEN_RECORDER",
			startedAt,
			status: active ? "ACTIVE" : "STOPPED",
			selfHosted: false,
		},
	});
	t.after(async () => {
		await prisma.recordingSession.update({
			where: { id },
			data: { status: "STOPPED" },
		});
	});
	return id;
}

async function balances(id: string) {
	const where = { id };
	const session = await prisma.recordingSession.findUniqueOrThrow({ where });
	const period = await prisma.usagePeriod.findUniqueOrThrow({ where });
	const owner = await prisma.user.findUniqueOrThrow({ where });
	return {
		metered: session.meteredSeconds,
		used: period.secondsUsed,
		topUp: owner.topUpSeconds,
		clock: session.lastMeteredAt,
	};
}

const faults = [
	["RecordingSession", "meteredSeconds", before.metered],
	["UsagePeriod", "secondsUsed", before.used],
	["User", "topUpSeconds", before.topUp],
] as const;

for (const active of [true, false]) {
	for (const [table, field, initial] of faults) {
		test(`${active ? "heartbeat" : "reconciliation"} rolls back a failed ${field} write and retries once`, async (t) => {
			const id = await fixture(t, active);
			const run = () =>
				active ? heartbeatSession(id) : reconcileRecordedSeconds(id, 60);
			// Only this fixture's balance is frozen. All identifiers are local constants or UUIDs.
			const constraint = `meter_${id.replaceAll("-", "")}`;
			await prisma.$executeRawUnsafe(
				`ALTER TABLE "${table}" ADD CONSTRAINT "${constraint}" CHECK ("id" <> '${id}' OR "${field}" = ${initial}) NOT VALID`,
			);
			try {
				await assert.rejects(run, new RegExp(constraint));
			} finally {
				await prisma.$executeRawUnsafe(
					`ALTER TABLE "${table}" DROP CONSTRAINT "${constraint}"`,
				);
			}
			assert.deepEqual(await balances(id), before);
			await Promise.all([run(), active ? sweepActiveRecordingUsage() : run()]);
			assert.deepEqual(await balances(id), {
				metered: 60,
				used: 72_040,
				topUp: 60,
				clock: active ? new Date(now) : null,
			});
		});
	}
}

test("a paused take spends no credit until recording resumes", async (t) => {
	const id = await fixture(t, true);
	await pauseSessionMetering(id);
	const paused = await balances(id);
	assert.deepEqual(paused, {
		metered: 60,
		used: 72_040,
		topUp: 60,
		clock: new Date(now),
	});
	t.mock.timers.tick(120_000);
	await Promise.all([heartbeatSession(id), sweepActiveRecordingUsage()]);
	assert.deepEqual(await balances(id), paused);
	await resumeSessionMetering(id);
	t.mock.timers.tick(5_000);
	await Promise.all([heartbeatSession(id), sweepActiveRecordingUsage()]);
	assert.deepEqual(await balances(id), {
		metered: 65,
		used: 72_045,
		topUp: 55,
		clock: new Date(now + 125_000),
	});
});

test("a new billing period gets one charge and leaves the previous period unchanged", async (t) => {
	const id = await fixture(t, true);
	const renewal = new Date(now - 86_400_000);
	await prisma.user.update({
		where: { id },
		data: { currentPeriodStart: renewal },
	});
	const [a, b] = await Promise.all([
		heartbeatSession(id),
		heartbeatSession(id),
	]);
	for (const usage of [a, b]) {
		assert.equal(usage?.used, 60);
		assert.equal(usage?.topUp, 100);
	}
	const periods = await prisma.usagePeriod.findMany({
		where: { userId: id },
		orderBy: { periodStart: "asc" },
		select: { periodStart: true, secondsUsed: true },
	});
	assert.deepEqual(periods, [
		{ periodStart, secondsUsed: before.used },
		{ periodStart: renewal, secondsUsed: 60 },
	]);
});

test("self-hosted recording time never changes managed usage", async (t) => {
	const id = await fixture(t, true);
	await prisma.recordingSession.update({
		where: { id },
		data: { selfHosted: true },
	});
	assert.equal(await heartbeatSession(id), null);
	await prisma.recordingSession.update({
		where: { id },
		data: { status: "STOPPED" },
	});
	await reconcileRecordedSeconds(id, 60);
	assert.deepEqual(await balances(id), before);
});
