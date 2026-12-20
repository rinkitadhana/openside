import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

// Run with POLAR_TEST_DATABASE_URL pointing to a migrated local test database.
const url = new URL(process.env.POLAR_TEST_DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
assert.ok(url.pathname.endsWith("_test") && !url.search);
process.env.DATABASE_URL = url.href;
process.env.POLAR_TOPUP_5H_PRODUCT_ID = "test-five-hours";
process.env.POLAR_SELFHOST_PRODUCT_ID = "test-license";

const { prisma } = await import("../src/db/index.ts");
const { processPolarWebhook } = await import(
	"../src/services/polar-service.ts"
);
after(() => prisma.$disconnect());

function buyer() {
	const id = randomUUID();
	return {
		id,
		name: "Test buyer",
		clerkId: id,
		email: `${id}@example.invalid`,
	};
}

function purchase(userId: string, product = "test-five-hours") {
	return {
		type: "order.paid",
		data: { id: randomUUID(), product_id: product, metadata: { userId } },
	};
}

test("a failed credit can be retried with the same delivery ID", async () => {
	const user = buyer();
	const event = purchase(user.id);
	const delivery = randomUUID();
	// PostgreSQL rejects the increment at the signed integer limit.
	await prisma.user.create({ data: { ...user, topUpSeconds: 2_147_483_647 } });
	const deliver = () => processPolarWebhook(delivery, event);
	await assert.rejects(
		deliver,
		/integer out of range|numeric value out of range/i,
	);
	await prisma.user.update({
		where: { id: user.id },
		data: { topUpSeconds: 0 },
	});
	assert.equal(await deliver(), true);
	assert.equal(await deliver(), false);
	const updated = await prisma.user.findUniqueOrThrow({
		where: { id: user.id },
	});
	assert.equal(updated.topUpSeconds, 18_000);
	assert.equal(
		await prisma.processedWebhookEvent.count({ where: { id: delivery } }),
		1,
	);
});

for (const kind of ["top-up", "license", "subscription"]) {
	test(`an unmatched ${kind} succeeds once the buyer exists`, async () => {
		const user = buyer();
		const event =
			kind === "subscription"
				? {
						type: "subscription.active",
						data: {
							id: randomUUID(),
							status: "active",
							metadata: { userId: user.id },
						},
					}
				: purchase(
						user.id,
						kind === "license" ? "test-license" : "test-five-hours",
					);
		const delivery = randomUUID();
		const deliver = () => processPolarWebhook(delivery, event);
		await assert.rejects(deliver, (error: Error) =>
			error.message.includes(event.data.id),
		);
		assert.equal(
			await prisma.processedWebhookEvent.count({ where: { id: delivery } }),
			0,
		);
		await prisma.user.create({ data: user });
		assert.equal(await deliver(), true);
		assert.equal(await deliver(), false);
		const updated = await prisma.user.findUniqueOrThrow({
			where: { id: user.id },
		});
		if (kind === "license")
			assert.equal(updated.selfHostOrderId, event.data.id);
		else if (kind === "subscription") assert.equal(updated.plan, "PRO");
		else assert.equal(updated.topUpSeconds, 18_000);
	});
}

test("parallel deliveries of one order grant a single credit", async () => {
	const user = buyer();
	await prisma.user.create({ data: user });
	const event = purchase(user.id);
	const first = randomUUID();
	const second = randomUUID();
	const results = await Promise.all(
		[first, first, second, second].map((id) => processPolarWebhook(id, event)),
	);
	assert.equal(results.filter(Boolean).length, 2);
	const updated = await prisma.user.findUniqueOrThrow({
		where: { id: user.id },
	});
	assert.equal(updated.topUpSeconds, 18_000);
	assert.equal(
		await prisma.processedWebhookEvent.count({
			where: { id: { in: [first, second] } },
		}),
		2,
	);
});

test("a conflicting license rolls back the delivery receipt", async () => {
	const user = buyer();
	const previous = buyer();
	const event = purchase(user.id, "test-license");
	const delivery = randomUUID();
	await prisma.user.create({ data: user });
	await prisma.user.create({
		data: { ...previous, selfHostOrderId: event.data.id },
	});
	await assert.rejects(() => processPolarWebhook(delivery, event), {
		code: "P2002",
	});
	assert.equal(
		await prisma.processedWebhookEvent.count({ where: { id: delivery } }),
		0,
	);
});

test("a repeated full refund preserves the remaining balance", async () => {
	const user = buyer();
	await prisma.user.create({ data: { ...user, topUpSeconds: 900 } });
	const event = purchase(user.id);
	await processPolarWebhook(randomUUID(), event);
	const refund = {
		type: "order.refunded",
		data: { ...event.data, status: "refunded" },
	};
	const delivery = randomUUID();
	assert.equal(await processPolarWebhook(delivery, refund), true);
	assert.equal(await processPolarWebhook(delivery, refund), false);
	const updated = await prisma.user.findUniqueOrThrow({
		where: { id: user.id },
	});
	assert.equal(updated.topUpSeconds, 900);
});

test("distinct simultaneous refunds deduct the same pack only once", async (t) => {
	const user = buyer();
	const otherCredit = 36_000;
	await prisma.user.create({ data: { ...user, topUpSeconds: otherCredit } });
	const event = purchase(user.id);
	await processPolarWebhook(randomUUID(), event);
	const refund = {
		type: "order.refunded",
		data: { ...event.data, status: "refunded" },
	};
	const deliveries = [randomUUID(), randomUUID()];
	const pending: Promise<boolean>[] = [];
	await prisma.$transaction(async (tx) => {
		// Let both handlers observe the original purchase before either write commits.
		await tx.$queryRaw`SELECT id FROM "TopUpOrder" WHERE id = ${event.data.id} FOR UPDATE`;
		for (const id of deliveries) pending.push(processPolarWebhook(id, refund));
		await t.waitFor(
			async () => {
				await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
				const [row] = await tx.$queryRaw<{ waiting: number }[]>`
				SELECT count(*)::int AS waiting FROM pg_stat_activity
				WHERE datname = current_database() AND wait_event_type = 'Lock'
				AND query LIKE '%"TopUpOrder"%' AND pid <> pg_backend_pid()`;
				assert.equal(row?.waiting, 2);
			},
			{ timeout: 3500 },
		);
	});
	assert.deepEqual(await Promise.all(pending), [true, true]);
	const updated = await prisma.user.findUniqueOrThrow({
		where: { id: user.id },
	});
	assert.equal(updated.topUpSeconds, otherCredit);
	const order = await prisma.topUpOrder.findUniqueOrThrow({
		where: { id: event.data.id },
	});
	assert.equal(order.refunded, true);
	for (const id of deliveries)
		assert.equal(await processPolarWebhook(id, refund), false);
});

test("a partial refund keeps the pack eligible for a later full refund", async () => {
	const user = buyer();
	await prisma.user.create({ data: user });
	const event = purchase(user.id);
	await processPolarWebhook(randomUUID(), event);
	const refund = (status: string) =>
		processPolarWebhook(randomUUID(), {
			type: "order.refunded",
			data: { ...event.data, status },
		});
	const balance = async () => {
		const order = await prisma.topUpOrder.findUniqueOrThrow({
			where: { id: event.data.id },
			select: { refunded: true, user: { select: { topUpSeconds: true } } },
		});
		return { refunded: order.refunded, seconds: order.user.topUpSeconds };
	};
	assert.equal(await refund("partially_refunded"), true);
	assert.deepEqual(await balance(), { refunded: false, seconds: 18_000 });
	await prisma.user.update({
		where: { id: user.id },
		data: { topUpSeconds: 900 },
	});
	assert.equal(await refund("refunded"), true);
	assert.deepEqual(await balance(), { refunded: true, seconds: 0 });
});
