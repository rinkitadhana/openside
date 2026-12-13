import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { prisma } from "../db/index.ts";
import { checkEditorAccess } from "./editor-service.ts";
import {
	buildEntitlements,
	hasSelfHostAccess,
} from "./entitlements-service.ts";
import { startLivestream } from "./livestream-service.ts";
import { createRecordingRequest } from "./recording-request-service.ts";
import { setSelfHostEnabled } from "./selfhost-service.ts";
import { assertCanRecord } from "./usage-service.ts";

// Prisma exposes operations through a proxy rather than ordinary methods.
function stubOperation<T>(
	context: TestContext,
	delegate: object,
	method: string,
	run: () => Promise<T>,
) {
	const original = Reflect.get(delegate, method);
	const stub = context.mock.fn(run);
	assert.ok(Reflect.set(delegate, method, stub));
	assert.equal(Reflect.get(delegate, method), stub);
	context.after(() => {
		Reflect.set(delegate, method, original);
	});
	return stub;
}

const demo = {
	id: "host",
	plan: "DEMO" as const,
	currentPeriodEnd: null,
	selfHostLicensedAt: null,
	selfHostConfig: null,
};
const selfHostConfig = { enabled: true, lastValidatedAt: new Date() };
const paid = { ...demo, plan: "PRO" as const };
const expired = { ...paid, currentPeriodEnd: new Date(0) };

test("a Self-host license unlocks paid tools even after Pro expires", () => {
	for (const user of [demo, expired]) {
		const licensed = {
			...user,
			selfHostLicensedAt: new Date(),
			selfHostConfig,
		};
		const account = buildEntitlements(licensed);
		assert.equal(account.plan, "selfhost");
		assert.equal(account.editor, true);
		assert.equal(account.videoUpload, true);
		assert.equal(account.livestream, true);
		assert.equal(account.studioPreview, true);
		assert.equal(account.maxUploadBytes, 5 * 1024 ** 3);
		const managed = buildEntitlements(licensed, false);
		assert.equal(managed.plan, "demo");
		assert.equal(managed.metered, true);
		assert.equal(managed.editor, true);
		assert.equal(managed.studioPreview, true);
		assert.equal(managed.videoUpload, true);
		assert.equal(managed.livestream, true);
		assert.equal(managed.maxUploadBytes, 2 * 1024 ** 3);
	}
});

test("self-host keys alone do not unlock paid tools", () => {
	const account = buildEntitlements({ ...demo, selfHostConfig });
	assert.equal(account.plan, "demo");
	assert.equal(account.selfHostAllowed, false);
	assert.equal(account.metered, true);
	assert.equal(account.editor, false);
	assert.equal(account.videoUpload, false);
	assert.equal(account.studioPreview, false);
	assert.equal(account.livestream, false);
	assert.equal(account.maxUploadBytes, 0);
});

test("Pro can enable Self-host without a purchase, then disable it after expiry", async (t) => {
	let user = { ...paid, currentPeriodEnd: new Date(Date.now() + 60_000) };
	stubOperation(t, prisma.user, "findUnique", async () => user);
	const update = stubOperation(
		t,
		prisma.selfHostConfig,
		"update",
		async () => ({
			...selfHostConfig,
		}),
	);
	assert.equal(await hasSelfHostAccess(user.id), true);
	await setSelfHostEnabled(user.id, true);
	const own = buildEntitlements({ ...user, selfHostConfig });
	assert.equal(own.plan, "selfhost");
	assert.equal(own.metered, false);
	assert.equal(own.retentionHours, null);
	assert.equal(
		buildEntitlements({ ...user, selfHostConfig }, false).plan,
		"pro",
	);
	user = expired;
	assert.equal(await hasSelfHostAccess(user.id), false);
	assert.equal(buildEntitlements({ ...user, selfHostConfig }).plan, "demo");
	await assert.rejects(
		setSelfHostEnabled(user.id, true),
		/SELFHOST_LICENSE_REQUIRED/,
	);
	await setSelfHostEnabled(user.id, false);
	assert.equal(update.mock.callCount(), 2);
});

test("old Self-host spaces cannot start new recordings without current access", async (t) => {
	stubOperation(t, prisma.user, "findUnique", async () => ({
		...demo,
		selfHostConfig,
	}));
	await assert.rejects(
		assertCanRecord(demo.id, true),
		/SELFHOST_LICENSE_REQUIRED/,
	);
	// Old recordings keep their original output limits.
	assert.equal(buildEntitlements(demo, true).watermark, false);
});

test("Pro unlocks paid tools on managed and self-hosted infrastructure", () => {
	for (const [selfHosted, expectedPlan, uploadLimit] of [
		[false, "pro", 2 * 1024 ** 3],
		[true, "selfhost", 5 * 1024 ** 3],
	] as const) {
		const account = buildEntitlements(paid, selfHosted);
		assert.equal(account.plan, expectedPlan);
		assert.equal(account.editor, true);
		assert.equal(account.videoUpload, true);
		assert.equal(account.studioPreview, true);
		assert.equal(account.livestream, true);
		assert.equal(account.maxUploadBytes, uploadLimit);
	}
});

test("expired Pro cannot retain paid access by switching infrastructure", () => {
	for (const selfHosted of [false, true]) {
		const account = buildEntitlements(expired, selfHosted);
		assert.equal(account.editor, false);
		assert.equal(account.videoUpload, false);
		assert.equal(account.studioPreview, false);
		assert.equal(account.livestream, false);
	}
});

test("a Self-host owner can create guest requests without Pro until refunded", async (t) => {
	let selfHostLicensedAt: Date | null = new Date();
	stubOperation(t, prisma.user, "findUnique", async () => ({
		...demo,
		selfHostConfig,
		selfHostLicensedAt,
	}));
	const create = stubOperation(
		t,
		prisma.recordingRequest,
		"create",
		async () => ({
			id: "request",
		}),
	);
	const input = { title: "Test", prompt: "Test" };
	await createRecordingRequest("host", input);
	selfHostLicensedAt = null;
	await assert.rejects(createRecordingRequest("host", input), { status: 403 });
	assert.equal(create.mock.callCount(), 1);
});

test("free accounts cannot create a guest request through the API service", async (t) => {
	stubOperation(t, prisma.user, "findUnique", async () => ({
		...demo,
		selfHostConfig,
	}));
	const create = stubOperation(
		t,
		prisma.recordingRequest,
		"create",
		async () => {
			throw new Error("Unexpected request creation");
		},
	);
	await assert.rejects(
		createRecordingRequest("host", { title: "Test", prompt: "Test" }),
		{ status: 403 },
	);
	assert.equal(create.mock.callCount(), 0);
});

test("a free host cannot reserve a new livestream", async (t) => {
	stubOperation(t, prisma.space, "findUnique", async () => ({
		id: "space",
		hostId: "host",
		status: "LIVE",
		livekitRoomName: "room",
		livestream: null,
	}));
	stubOperation(t, prisma.user, "findUnique", async () => ({
		...demo,
		selfHostConfig,
	}));
	await assert.rejects(
		startLivestream("space", "host", {
			destination: "youtube",
			streamKey: "test_key",
		}),
		{ statusCode: 403 },
	);
});

test("only the owner can manage existing review links after paid access expires", async (t) => {
	stubOperation(t, prisma.recordingSession, "findUnique", async () => ({
		source: "SCREEN_RECORDER",
		spaceId: null,
		userId: "host",
		selfHosted: true,
		space: null,
	}));
	stubOperation(t, prisma.user, "findUnique", async () => ({
		...demo,
		selfHostConfig,
	}));
	assert.deepEqual(await checkEditorAccess("recording", "host"), {
		ok: false,
		reason: "PLAN",
	});
	assert.deepEqual(
		await checkEditorAccess("recording", "host", "manage-review-links"),
		{ ok: true },
	);
	assert.deepEqual(
		await checkEditorAccess("recording", "guest", "manage-review-links"),
		{ ok: false, reason: "FORBIDDEN" },
	);
});
