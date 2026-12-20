import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const url = new URL(process.env.ROTATION_TEST_DATABASE_URL ?? "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/openside_rotation_test");
assert.equal(url.search, "");
process.env.DATABASE_URL = url.href;
process.env.REDIS_URL = "";
const { prisma } = await import("../src/db/index.ts");
const { sweepActiveRecordingUsage } = await import(
	"../src/services/usage-service.ts"
);
after(() => prisma.$disconnect());

test("concurrent sweeps share a pass and wrap after deletions and new arrivals", async (t) => {
	const { nextRecordingPage } = await import(
		"../src/services/recording-sweep-service.ts"
	);
	const prefix = randomUUID();
	const name = "active-usage";
	const where = { id: { startsWith: prefix } };
	const insert = (...numbers: number[]) =>
		prisma.recordingSession.createMany({
			data: numbers.map((i) => ({
				id: `${prefix}-${i}`,
				spaceRecordingSessionId: randomUUID(),
				source: "SCREEN_RECORDER" as const,
			})),
		});
	const page = async () =>
		(await nextRecordingPage(name, where, 2)).map((row) => row.id.slice(-1));
	await prisma.recordingSweepCursor.deleteMany({ where: { name } });
	t.after(async () => {
		await prisma.recordingSession.deleteMany({ where });
		await prisma.recordingSweepCursor.deleteMany({ where: { name } });
	});
	await insert(1, 2, 3, 4, 5);
	const pages = await Promise.all([page(), page()]);
	assert.deepEqual(pages.flat().sort(), ["1", "2", "3", "4"]);
	await prisma.recordingSession.delete({ where: { id: `${prefix}-4` } });
	await insert(0, 6, 7);
	assert.deepEqual(await page(), ["5"]);
	assert.deepEqual(await page(), ["0", "1"]);
	await prisma.recordingSession.deleteMany({
		where: { AND: [where, { id: { gt: `${prefix}-1` } }] },
	});
	assert.deepEqual(await page(), ["0", "1"]);
});

test("metering reaches take 201 while the first 200 remain active", async (t) => {
	const id = randomUUID();
	const now = Date.now();
	t.mock.timers.enable({ apis: ["Date"], now });
	const startedAt = new Date(now - 60000);
	await prisma.user.create({
		data: {
			id,
			clerkId: id,
			email: `${id}@example.invalid`,
			name: "Meter rotation",
			plan: "PRO",
			currentPeriodStart: new Date(now - 86400000),
			currentPeriodEnd: new Date(now + 86400000),
		},
	});
	t.after(async () => {
		await prisma.recordingSession.deleteMany({ where: { userId: id } });
		await prisma.usagePeriod.deleteMany({ where: { userId: id } });
		await prisma.user.delete({ where: { id } });
	});
	const takes = Array.from({ length: 201 }, (_, i) => ({
		id: `${id}-${String(i).padStart(3, "0")}`,
		userId: id,
		source: "SCREEN_RECORDER" as const,
		spaceRecordingSessionId: randomUUID(),
		startedAt,
		selfHosted: false,
		pausedAt: i < 200 ? startedAt : null,
	}));
	await prisma.recordingSession.createMany({ data: takes });
	const last = () =>
		prisma.recordingSession.findUniqueOrThrow({ where: { id: `${id}-200` } });
	await sweepActiveRecordingUsage();
	assert.equal((await last()).meteredSeconds, 0);
	await sweepActiveRecordingUsage();
	assert.equal((await last()).meteredSeconds, 60);
	assert.equal(
		await prisma.recordingSession.count({
			where: { userId: id, status: "ACTIVE" },
		}),
		201,
	);
});
