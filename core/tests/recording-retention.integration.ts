import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { serializeBigInt } from "../src/utils/serialize.ts";

// Only run against a disposable database. The sweep can remove expired test rows.
const url = new URL(process.env.RETENTION_TEST_DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
assert.equal(url.pathname, "/openside_retention_test");
assert.equal(url.search, "");
process.env.DATABASE_URL = url.href;
process.env.R2_ACCOUNT_ID = "test-account";
process.env.R2_BUCKET = "test-bucket";

const { prisma } = await import("../src/db/index.ts");
const { listScreenRecordings } = await import(
	"../src/services/recording-service.ts"
);
const { getFinalOutputsBySpaceId } = await import(
	"../src/services/final-output-service.ts"
);
const { sweepExpiredRecordings } = await import(
	"../src/services/retention-service.ts"
);
after(() => prisma.$disconnect());

test("dashboard deadlines follow each take through storage switches and Pro expiry", async (t) => {
	const now = Date.UTC(2026, 11, 20);
	t.mock.timers.enable({ apis: ["Date"], now });
	const day = 86_400_000;
	const userId = randomUUID();
	await prisma.user.create({
		data: {
			id: userId,
			email: `${userId}@example.invalid`,
			name: "Host",
			clerkId: userId,
			plan: "PRO",
			currentPeriodEnd: new Date(now + day),
			selfHostConfig: {
				create: {
					enabled: false,
					lastValidatedAt: new Date(now),
					livekitUrl: "wss://example.invalid",
					livekitApiKey: "test",
					livekitApiSecret: "test",
					r2AccountId: "test",
					r2AccessKeyId: "test",
					r2SecretAccessKey: "test",
					r2Bucket: "test",
				},
			},
		},
	});
	const { id: spaceId } = await prisma.space.create({
		data: { hostId: userId, title: "Retention", joinCode: randomUUID() },
	});
	const stoppedAt = new Date(now - 3 * day);
	const startedAt = new Date(now - 4 * day);
	for (const selfHosted of [false, true, null]) {
		const data = {
			selfHosted,
			title: String(selfHosted),
			status: "READY" as const,
			startedAt: selfHosted === null ? new Date(now) : startedAt,
			stoppedAt: selfHosted === null ? null : stoppedAt,
		};
		await prisma.recordingSession.create({
			data: {
				...data,
				userId,
				source: "SCREEN_RECORDER",
				spaceRecordingSessionId: randomUUID(),
			},
		});
		const take = await prisma.recordingSession.create({
			data: {
				...data,
				spaceId,
				source: "SPACE",
				spaceRecordingSessionId: randomUUID(),
			},
		});
		await prisma.finalOutput.create({
			data: {
				spaceId,
				recordingSessionId: take.id,
				type: "COMPOSITE",
				status: "READY",
			},
		});
	}

	async function check(managed: string | undefined, legacy: string | null) {
		const screens = (await listScreenRecordings(userId)).filter(
			(row) => row.status === "READY",
		);
		const meetings = (await getFinalOutputsBySpaceId(spaceId)).map(
			(row) => row.recordingSession,
		);
		for (const rows of [screens, meetings]) {
			const actual = Object.fromEntries(
				rows.map((row) => [row.title, row.retentionExpiresAt]),
			);
			const expected = {
				true: null,
				null: legacy,
				...(managed ? { false: managed } : {}),
			};
			assert.deepEqual(serializeBigInt(actual), expected);
		}
	}

	const pro = new Date(now + 27 * day).toISOString();
	const fallback = new Date(now + 30 * day).toISOString();
	await check(pro, fallback);
	await prisma.selfHostConfig.update({
		where: { userId },
		data: { enabled: true },
	});
	await check(pro, null);
	await sweepExpiredRecordings();
	await check(pro, null);
	await prisma.selfHostConfig.update({
		where: { userId },
		data: { enabled: false },
	});
	await check(pro, fallback);
	await prisma.user.update({
		where: { id: userId },
		data: { currentPeriodEnd: new Date(now - 1) },
	});
	const legacy = new Date(now + 2 * day).toISOString();
	await check(new Date(now - day).toISOString(), legacy);
	await sweepExpiredRecordings();
	await check(undefined, legacy);
});
