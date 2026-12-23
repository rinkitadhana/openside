// From web, run pnpm exec playwright install chromium, then node --test tests/chunk-recovery.browser.mjs.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { build } from "vite";

let browser, code;
before(async () => {
  const bundle = await build({
    configFile: false,
    envFile: false,
    build: {
      write: false,
      rolldownOptions: { input: "tests/chunk-fixture.jsx" },
    },
    define: { "import.meta.env.VITE_API_URL": JSON.stringify("/api") },
    resolve: { alias: { "@": path.resolve("src") } },
  });
  code = bundle.output.find((item) => item.isEntry).code;
  browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
});
after(() => browser?.close());

async function fixture(t, { loseRegistration = false } = {}) {
  const context = await browser.newContext();
  t.after(() => context.close());
  const presigns = [],
    registrations = [];
  const gate = Promise.withResolvers();
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<div id="root"></div><script type="module" src="/app.js"></script>',
      });
    if (pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: code });
    if (pathname === "/upload") {
      await gate.promise;
      return route.fulfill({ status: 200 });
    }
    if (pathname.endsWith("/presign")) {
      const body = request.postDataJSON();
      presigns.push(body.sequenceNumber);
      return route.fulfill({
        json: { data: { uploadUrl: "/upload", assetKey: "test" } },
      });
    }
    if (pathname.endsWith("/segment")) {
      registrations.push(request.postDataJSON().sequenceNumber);
      if (loseRegistration && registrations.length === 1)
        return route.abort("connectionreset");
      return route.fulfill({ json: { data: {} } });
    }
    return route.abort();
  });
  const open = async () => {
    const page = await context.newPage();
    await page.goto("http://127.0.0.1/");
    await page.waitForFunction(() => !!window.uploader);
    return page;
  };
  return {
    page: await open(),
    open,
    presigns,
    registrations,
    release: gate.resolve,
  };
}

async function seed(page, count, size = 16) {
  await page.evaluate(
    async ({ count, size }) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("openside-recordings", 17);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore("chunks", {
            keyPath: "id",
          });
          store.createIndex("bySession", "spaceRecordingSessionId");
          store.createIndex("byRecording", "participantRecordingId");
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const now = Date.now();
      const tx = db.transaction("chunks", "readwrite");
      const put = (track, seq, extra = {}) =>
        tx.objectStore("chunks").put({
          id: track + ":" + seq,
          participantRecordingId: track,
          recordingSessionId: "session",
          spaceRecordingSessionId: "space-session",
          spaceId: "space",
          participantSessionId: "member",
          sequenceNumber: seq,
          createdAt: now - 600000,
          trackType: "audio",
          mimeType: "audio/webm",
          startMs: seq * 1000,
          durationMs: 1000,
          blob: new Blob([new Uint8Array(size)]),
          ...extra,
        });
      for (let i = count - 1; i >= 0; i--) put("track", i);
      put("expired", 0, { createdAt: now - 4 * 86400000 });
      put("recent", 0, { createdAt: now, recordingSessionId: "other" });
      put("screen", 0, { uploadScope: "screen", recordingSessionId: "other" });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    },
    { count, size },
  );
}

for (const upgraded of [false, true]) {
  test(`bounded startup for 4096 chunks (already indexed: ${upgraded})`, async (t) => {
    const { page, release } = await fixture(t);
    await seed(page, 4096, 32768);
    if (upgraded)
      assert.equal(
        await page.evaluate(() => window.maxSequence("track")),
        4095,
      );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    const stats = await page.evaluate(async () => {
      const reads = [];
      for (const type of [IDBObjectStore, IDBIndex]) {
        const original = type.prototype.getAll;
        type.prototype.getAll = function (...args) {
          const req = original.apply(this, args);
          req.addEventListener("success", () => reads.push(req.result.length));
          return req;
        };
      }
      const start = performance.now(),
        base = performance.memory.usedJSHeapSize;
      let peak = base;
      const sample = setInterval(() => {
        peak = Math.max(peak, performance.memory.usedJSHeapSize);
      }, 5);
      const first = Promise.withResolvers();
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (...args) {
        if (args[0] instanceof Blob) first.resolve(performance.now() - start);
        return send.apply(this, args);
      };
      void window.uploader.resumeOrphans({ minAgeMs: 300000 });
      const firstMs = await first.promise;
      await new Promise((resolve) => setTimeout(resolve, 300));
      clearInterval(sample);
      return {
        firstMs,
        base,
        peak,
        reads,
        pending: window.uploader.pendingCount,
      };
    });
    console.log("4096 x 32 KiB, first PUT and sampled JS heap", stats);
    release();
    assert.ok(stats.reads.every((n) => n <= 64));
    assert.ok(stats.pending > 0 && stats.pending <= 64);
  });
}

test("recovery keeps numeric order, ignores young and screen chunks and drains all pages", async (t) => {
  const { page, release, registrations } = await fixture(t);
  await seed(page, 75);
  release();
  const drained = await page.evaluate(async () => {
    await Promise.all(
      [1, 2].map(() => window.uploader.resumeOrphans({ minAgeMs: 300000 })),
    );
    return window.uploader.waitUntilDrained(30000);
  });
  assert.equal(drained, true);
  assert.deepEqual(
    registrations,
    Array.from({ length: 75 }, (_, i) => i),
  );
  assert.deepEqual(
    await page.evaluate(() =>
      Promise.all(
        ["expired:0", "recent:0", "screen:0", "track:74"].map(window.hasChunk),
      ),
    ),
    [false, true, true, false],
  );
});

test("two tabs upgrading and resuming together upload each chunk once", async (t) => {
  const { page, open, release, presigns, registrations } = await fixture(t);
  await seed(page, 70);
  const tabs = [page, await open()];
  await Promise.all(
    tabs.map((tab) =>
      tab.evaluate(() => window.uploader.resumeOrphans({ minAgeMs: 300000 })),
    ),
  );
  release();
  for (const tab of tabs)
    assert.equal(
      await tab.evaluate(() => window.uploader.waitUntilDrained(30000)),
      true,
    );
  const expected = Array.from({ length: 70 }, (_, i) => i);
  assert.deepEqual(
    presigns.sort((a, b) => a - b),
    expected,
  );
  assert.deepEqual(
    registrations.sort((a, b) => a - b),
    expected,
  );
});

test("a lost registration response retries metadata without repeating the PUT", async (t) => {
  const { page, release, presigns, registrations } = await fixture(t, {
    loseRegistration: true,
  });
  await seed(page, 1);
  release();
  assert.equal(
    await page.evaluate(async () => {
      await window.uploader.resumeOrphans({ minAgeMs: 300000 });
      return window.uploader.waitUntilDrained(15000);
    }),
    true,
  );
  assert.deepEqual(presigns, [0]);
  assert.deepEqual(registrations, [0, 0]);
  assert.equal(await page.evaluate(() => window.hasChunk("track:0")), false);
});

test("discard during PUT removes queued and unread pages but keeps other sessions", async (t) => {
  const { page, release, presigns } = await fixture(t);
  await seed(page, 275);
  const uploading = page.waitForRequest("**/upload");
  await page.evaluate(() =>
    window.uploader.resumeOrphans({ minAgeMs: 300000 }),
  );
  await uploading;
  const discarded = page.evaluate(() =>
    window.uploader.discardSession("session"),
  );
  await page.waitForFunction(async () => !(await window.hasChunk("track:274")));
  release();
  await discarded;
  assert.equal(
    await page.evaluate(() => window.uploader.waitUntilDrained(5000)),
    true,
  );
  assert.equal(await page.evaluate(() => window.maxSequence("track")), -1);
  assert.equal(await page.evaluate(() => window.hasChunk("recent:0")), true);
  assert.deepEqual(presigns, [0]);
});

test("a blocked database upgrade cannot hold discard past its deadline", async (t) => {
  const { page } = await fixture(t);
  await seed(page, 1);
  await page.clock.install();
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("openside-recordings");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    window.unblock = () => db.close();
    const blocked = new Promise((resolve) => {
      db.onversionchange = () => resolve();
    });
    window.discardDone = false;
    void window.uploader.discardSession("session").then(() => {
      window.discardDone = true;
    });
    await blocked;
  });
  assert.equal(await page.evaluate(() => window.discardDone), false);
  await page.clock.fastForward(16000);
  assert.equal(await page.evaluate(() => window.discardDone), true);
  await page.evaluate(() => window.unblock());
  await page.waitForFunction(async () => !(await window.hasChunk("track:0")));
});
