import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const url = new URL(process.env.ATTEMPT_TEST_DATABASE_URL ?? "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/openside_attempt_test");
assert.equal(url.search, "");
process.env.DATABASE_URL = url.href;
process.env.REDIS_URL = "";
const { prisma } = await import("../src/db/index.ts");
const { claimExport, ExportCanceledError } = await import(
	"../src/services/export-attempt-service.ts"
);
const { cancelOrDeleteExport } = await import(
	"../src/services/editor-service.ts"
);
after(() => prisma.$disconnect());

async function fixture(t: import("node:test").TestContext) {
	const session = await prisma.recordingSession.create({
		data: { spaceRecordingSessionId: randomUUID(), source: "SCREEN_RECORDER" },
	});
	t.after(async () => {
		await prisma.recordingSession.delete({ where: { id: session.id } });
	});
	const edit = await prisma.edit.create({
		data: { recordingSessionId: session.id, name: "Overlap", state: {} },
	});
	const { id } = await prisma.editExport.create({
		data: { editId: edit.id, editVersion: 1 },
	});
	const files = new Map<string, string>();
	const read = () => prisma.editExport.findUniqueOrThrow({ where: { id } });
	async function start(path: string) {
		const uploaded = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const attempt = await claimExport(id, {
			async putFileObject(key, source) {
				files.set(key, source);
				uploaded.resolve();
				await resume.promise;
			},
			async deleteObjects(keys) {
				for (const key of keys) files.delete(key);
			},
		});
		assert.ok(attempt);
		const done = attempt.publish({
			prefix: "exports",
			format: "mp4",
			path,
			width: 640,
			height: 480,
			durationMs: 1000,
			fileSize: 5n,
		});
		await Promise.race([
			uploaded.promise,
			done.then(() => assert.fail("did not pause")),
		]);
		return {
			attempt,
			finish: () => {
				resume.resolve();
				return done;
			},
		};
	}
	return { id, sessionId: session.id, files, start, read };
}

for (const staleFirst of [true, false]) {
	test(`overlapping uploads preserve the current render (stale first: ${staleFirst})`, async (t) => {
		const { id, files, start, read } = await fixture(t);
		const old = await start("old");
		const current = await start("current");
		assert.equal(files.size, 2);
		await current.attempt.progress(0.7);
		await old.attempt.progress(0.2);
		await old.attempt.fail(new Error("stale"));
		await assert.rejects(old.attempt.check(), ExportCanceledError);
		assert.equal((await read()).progress, 0.7);
		if (staleFirst) await assert.rejects(old.finish(), ExportCanceledError);
		await current.finish();
		if (!staleFirst) await assert.rejects(old.finish(), ExportCanceledError);
		await old.attempt.progress(0.9);
		const row = await read();
		assert.equal(row.status, "READY");
		assert.equal(row.progress, 1);
		assert.ok(row.outputKey);
		assert.equal(files.get(row.outputKey), "current");
		assert.equal(files.size, 1);
		assert.equal(await claimExport(id), null);
	});
}

test("cancellation during upload discards the private object", async (t) => {
	const { sessionId, id, files, start, read } = await fixture(t);
	const render = await start("canceled");
	assert.equal(await cancelOrDeleteExport(sessionId, id), "canceled");
	await assert.rejects(render.finish(), ExportCanceledError);
	assert.equal(files.size, 0);
	assert.equal((await read()).status, "CANCELED");
	assert.equal((await read()).renderToken, null);
	assert.equal(await claimExport(id), null);
});

test("a retry owns a fresh claim after a failed render", async (t) => {
	const { id, read, sessionId } = await fixture(t);
	const first = await claimExport(id);
	assert.ok(first);
	const token = (await read()).renderToken;
	assert.ok(token);
	await first.fail(new Error("first failure"));
	assert.equal((await read()).status, "FAILED");
	const retry = await claimExport(id);
	assert.ok(retry);
	const row = await read();
	assert.ok(row.renderToken);
	assert.notEqual(row.renderToken, token);
	assert.equal(row.finishedAt, null);
	assert.equal(row.error, null);
	await first.fail(new Error("late failure"));
	await retry.check();
	await retry.fail(new Error("last failure"));
	assert.equal(await cancelOrDeleteExport(sessionId, id), "deleted");
});
