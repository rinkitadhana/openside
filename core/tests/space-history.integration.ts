import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const url = new URL(process.env.SPACES_TEST_DATABASE_URL ?? "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/openside_spaces_test");
assert.equal(url.search, "");
process.env.DATABASE_URL = url.href;
process.env.REDIS_URL = "";
const { prisma } = await import("../src/db/index.ts");
const { getUserSpaces, parseUserSpacesQuery } = await import(
	"../src/services/space-service.ts"
);
after(() => prisma.$disconnect());

test("space history traverses timestamp ties and repeated joins while a schedule completes", async (t) => {
	const prefix = randomUUID();
	const viewer = `${prefix}-viewer`;
	const host = `${prefix}-host`;
	const [newer, second, third, schedule, privateSpace] = [
		"z",
		"y",
		"x",
		"w",
		"v",
	].map((suffix) => `${prefix}-${suffix}`) as [
		string,
		string,
		string,
		string,
		string,
	];
	const createdAt = new Date("2026-01-01T00:00:00.000Z");
	const scheduledFor = new Date("2099-01-01T00:00:00.000Z");
	const email = `${viewer}@example.test`;
	const spaceIds = [newer, second, third, schedule, privateSpace];
	await prisma.user.createMany({
		data: [
			{ id: viewer, clerkId: viewer, name: viewer, email },
			{ id: host, clerkId: host, name: host, email: `${host}@example.test` },
		],
	});
	t.after(async () => {
		await prisma.spaceParticipant.deleteMany({
			where: { spaceId: { in: spaceIds } },
		});
		await prisma.space.deleteMany({ where: { id: { in: spaceIds } } });
		await prisma.user.deleteMany({ where: { id: { in: [viewer, host] } } });
	});

	await prisma.space.createMany({
		data: spaceIds.map((id) => ({
			id,
			hostId: id === newer ? viewer : host,
			title: "History test",
			joinCode: id,
			createdAt,
			status: id === schedule ? "SCHEDULED" : "ENDED",
			endTime: id === schedule ? null : createdAt,
			scheduledFor: id === schedule ? scheduledFor : null,
			invitees: id === schedule ? [email] : [],
		})),
	});
	await prisma.spaceParticipant.createMany({
		data: [second, second, third, schedule].map((spaceId, i) => ({
			spaceId,
			userId: viewer,
			participantSessionId: `${prefix}-join-${i}`,
			joinedAt: new Date(createdAt.getTime() + i),
		})),
	});

	const page = async (params: Record<string, unknown>) => {
		const query = parseUserSpacesQuery(params);
		assert.ok(query);
		return getUserSpaces(viewer, query);
	};
	const first = await page({ limit: "1" });
	assert.deepEqual(
		first.spaces.map(({ id }) => id),
		[newer],
	);
	assert.ok(first.nextCursor);
	const upcoming = await page({ view: "upcoming" });
	assert.deepEqual(
		upcoming.spaces.map(({ id }) => id),
		[schedule],
	);
	const calendar = await page({
		view: "calendar",
		from: scheduledFor.toISOString(),
		to: new Date(scheduledFor.getTime() + 1000).toISOString(),
	});
	assert.deepEqual(
		calendar.spaces.map(({ id }) => id),
		[schedule],
	);
	assert.equal(
		parseUserSpacesQuery({ view: "upcoming", cursor: first.nextCursor }),
		null,
	);
	assert.equal(parseUserSpacesQuery({ limit: "100" }), null);

	await prisma.space.update({
		where: { id: schedule },
		data: { status: "ENDED", endTime: new Date() },
	});
	const next = await page({ limit: "1", cursor: first.nextCursor });
	assert.deepEqual(
		next.spaces.map(({ id }) => id),
		[second],
	);
	assert.ok(next.nextCursor);
	assert.deepEqual(
		await page({ limit: "1", cursor: next.nextCursor }).then(
			({ spaces, nextCursor }) => [spaces.map(({ id }) => id), nextCursor],
		),
		[[third], null],
	);
	const refreshed = await page({});
	assert.deepEqual(
		refreshed.spaces.map(({ id }) => id),
		[newer, second, third, schedule],
	);
	assert.equal((await page({ view: "upcoming" })).count, 0);
	assert.deepEqual(
		(await page({ filter: "participated" })).spaces.map(({ id }) => id),
		[second, third, schedule],
	);
});
