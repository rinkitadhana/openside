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
