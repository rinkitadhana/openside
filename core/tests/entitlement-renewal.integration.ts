import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const url = new URL(process.env.POLAR_TEST_DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
assert.ok(url.pathname.endsWith("_test") && !url.search);
process.env.DATABASE_URL = url.href;
process.env.R2_ACCOUNT_ID = "test-account";
process.env.R2_BUCKET = "test-bucket";

const { prisma } = await import("../src/db/index.ts");
const { getEntitlements } = await import(
	"../src/services/entitlements-service.ts"
);
const { processPolarWebhook } = await import(
	"../src/services/polar-service.ts"
);
const { purgeRecordingSessionCascade } = await import(
	"../src/services/recording-service.ts"
);
after(() => prisma.$disconnect());

async function expiredOwner() {
	const id = randomUUID();
	return prisma.user.create({
		data: {
			id,
			clerkId: id,
			name: "Owner",
			email: `${id}@example.invalid`,
			plan: "PRO",
			currentPeriodEnd: new Date(0),
		},
	});
}

async function renew(userId: string) {
	await processPolarWebhook(randomUUID(), {
		type: "subscription.active",
		data: {
			id: randomUUID(),
			status: "active",
			metadata: { userId },
			current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
		},
	});
}

test("a renewal committed during an expired lookup keeps Pro and 30 days of retention", async (t) => {
	const { id } = await expiredOwner();
	const find = prisma.user.findUnique;
	let renewed = false;
	// Commit the webhook after the database read but before returning its stale result.
	Reflect.set(
		prisma.user,
		"findUnique",
		async (args: Parameters<typeof find>[0]) => {
			const snapshot = await find(args);
			if (!renewed && args.where.id === id) {
				renewed = true;
				await renew(id);
			}
			return snapshot;
		},
	);
	t.after(() => {
		Reflect.set(prisma.user, "findUnique", find);
	});
	const duringRenewal = await getEntitlements(id, false);
	assert.ok(renewed);
	assert.equal(duringRenewal.plan, "pro");
	const current = await getEntitlements(id, false);
	assert.equal(current.plan, "pro");
	assert.equal(current.retentionHours, 720);
});

test("a genuinely expired account falls back to managed Demo limits", async () => {
	const { id } = await expiredOwner();
	const current = await getEntitlements(id, false);
	assert.equal(current.plan, "demo");
	assert.equal(current.retentionHours, 48);
});

test("a renewal after the sweep selects a recording prevents deletion and storage cleanup", async () => {
	const { id: ownerUserId } = await expiredOwner();
	const now = Date.now();
	const stoppedAt = new Date(now - 72 * 3_600_000);
	const { id } = await prisma.recordingSession.create({
		data: {
			spaceRecordingSessionId: randomUUID(),
			userId: ownerUserId,
			source: "SCREEN_RECORDER",
			status: "READY",
			selfHosted: false,
			startedAt: stoppedAt,
			stoppedAt,
		},
	});
	const policy = await getEntitlements(ownerUserId, false);
	assert.equal(policy.retentionHours, 48);
	await renew(ownerUserId);
	const cleanup = {
		prefixes: { has: `screen/${ownerUserId}/sessions/${id}/` },
	};
	await purgeRecordingSessionCascade(id, { ownerUserId, now });
	assert.ok(await prisma.recordingSession.findUnique({ where: { id } }));
	assert.equal(
		await prisma.recordingStorageCleanup.count({ where: cleanup }),
		0,
	);
	await purgeRecordingSessionCascade(id, {
		ownerUserId,
		now: now + 31 * 86_400_000,
	});
	assert.equal(
		await prisma.recordingSession.findUnique({ where: { id } }),
		null,
	);
	assert.equal(
		await prisma.recordingStorageCleanup.count({ where: cleanup }),
		1,
	);
});

test("a retention skip does not block an explicit owner deletion", async () => {
	const { id: ownerUserId } = await expiredOwner();
	await renew(ownerUserId);
	const { id } = await prisma.recordingSession.create({
		data: {
			spaceRecordingSessionId: randomUUID(),
			userId: ownerUserId,
			source: "SCREEN_RECORDER",
			status: "READY",
			selfHosted: false,
			stoppedAt: new Date(),
		},
	});
	await purgeRecordingSessionCascade(id, { ownerUserId, now: Date.now() });
	assert.ok(await prisma.recordingSession.findUnique({ where: { id } }));
	await purgeRecordingSessionCascade(id);
	assert.equal(
		await prisma.recordingSession.findUnique({ where: { id } }),
		null,
	);
});
