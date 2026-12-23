// From web, run pnpm exec playwright install chromium, then node --test tests/editor-navigation.browser.mjs.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { build } from "vite";

let browser, code;
before(async () => {
  const fixture = path.resolve("tests/editor-fixture.jsx");
  const bundle = await build({
    configFile: false,
    envFile: false,
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: "src/main.tsx",
        output: { codeSplitting: false },
      },
    },
    define: { "import.meta.env.VITE_API_URL": JSON.stringify("/api") },
    resolve: {
      alias: {
        "@/components/shared/AppProviders": fixture,
        "@": path.resolve("src"),
        "@editor-shared": path.resolve("../core/src/editor-shared"),
      },
    },
    plugins: [
      {
        name: "editor-test",
        enforce: "pre",
        resolveId(id, importer) {
          if (id === "@clerk/react") return "\0test-clerk";
          if (importer?.endsWith("main.tsx") && id === "./App") return fixture;
        },
        load(id) {
          if (id === "\0test-clerk")
            return "export const useAuth = () => ({isLoaded:true,isSignedIn:false}); export const useClerk = () => ({});";
        },
      },
    ],
  });
  code = bundle.output.find((item) => item.isEntry).code;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function open(t, failure) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => console.error(error.stack?.slice(0, 300)));
  await page.route("**/*", (route) => route.abort());
  const saves = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      saves.push(request.postDataJSON());
      if (typeof failure === "function") await failure(saves.length);
      if (failure === "offline") return route.abort("internetdisconnected");
      if (failure === "conflict")
        return route.fulfill({ status: 409, json: {} });
      return route.fulfill({ json: { data: { version: 2 } } });
    }
    if (new URL(request.url()).pathname !== "/api/editor/take")
      return route.fulfill({ status: 404, json: {} });
    const data = await page.evaluate(() => window.project);
    data.edit.id = new URL(request.url()).searchParams.get("edit") ?? "main";
    await route.fulfill({ json: { data } });
  });
  page.on("console", (msg) => {
    if (msg.text().includes("ErrorBoundary"))
      console.log(msg.text().slice(0, 950));
  });
  await page.route("http://editor.test/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
    }),
  );
  await page.route("**/src/main.tsx", (route) =>
    route.fulfill({ contentType: "text/javascript", body: code }),
  );
  await page.goto("http://editor.test/");
  await page.getByText("Open editor").click();
  const back = page.getByLabel("Back to project");
  await back.waitFor();
  await page.evaluate(() => window.cut());
  return {
    page,
    back,
    saves,
    disconnect: () => {
      failure = "offline";
    },
    connect: () => {
      failure = null;
    },
  };
}

test("offline exit keeps the cut and retries before opening the project", async (t) => {
  const { page, back, saves, connect } = await open(t, "offline");
  await back.click();
  await page.getByText("Retry save").waitFor();
  assert.equal(new URL(page.url()).pathname, "/edit/take");
  assert.equal(saves.length, 1);
  assert.equal((await page.evaluate(() => window.cuts())).length, 1);
  connect();
  await page.getByText("Retry save").click();
  await page.waitForURL("**/dashboard/project/screen/take");
  assert.deepEqual(saves[1], saves[0]);
  assert.equal(saves[1].state.cuts.length, 1);
});

test("same-edit history keeps the pending cut and the native unload warning", async (t) => {
  const { page, back, saves } = await open(t, "offline");
  await page.getByText("Details", { exact: true }).click();
  await page.waitForURL("**/edit/take#details");
  await page.goBack();
  await page.waitForURL("**/edit/take");
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(
    await page.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
    true,
  );
  await back.click();
  await page.getByText("Retry save").waitFor();
  assert.equal(saves.at(-1).state.cuts.length, 1);
});

test("Back after a conflict stays until explicit discard", async (t) => {
  const { page, saves } = await open(t, "conflict");
  await page.goBack();
  await page.getByText("Keep editing").click();
  assert.equal(new URL(page.url()).pathname, "/edit/take");
  assert.equal((await page.evaluate(() => window.cuts())).length, 1);
  await page.goBack();
  await page.getByText("Discard changes").click();
  await page.getByText("Open editor").waitFor();
  assert.equal(saves.length, 1);
});

test("Forward can be canceled and offline changes are discarded only on request", async (t) => {
  const { page, back, saves, disconnect } = await open(t);
  await back.click();
  await page.waitForURL("**/dashboard/project/screen/take");
  assert.equal(saves.length, 1);
  await page.goBack();
  await back.waitFor();
  disconnect();
  await page.evaluate(() => window.cut());
  await page.goForward();
  await page.getByText("Retry save").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal((await page.evaluate(() => window.cuts())).length, 1);
  await page.goForward();
  await page.getByText("Discard changes").click();
  await page.waitForURL("**/dashboard/project/screen/take");
  assert.equal(saves.length, 3);
});

test("switching edits drains a second cut made while the save is in flight", async (t) => {
  const release = Promise.withResolvers();
  const { page, saves } = await open(t, async (count) => {
    if (count === 1) {
      await release.promise;
    }
  });
  const started = page.waitForRequest((request) => request.method() === "PUT");
  await page
    .locator("select")
    .filter({ has: page.locator("option[value=clip]") })
    .selectOption("clip");
  await started;
  assert.equal(new URL(page.url()).search, "");
  await page.evaluate(() => window.cut(4000));
  release.resolve();
  await page.waitForURL("**/edit/take?edit=clip");
  assert.equal(saves.length, 2);
  assert.equal(saves[1].version, 2);
  assert.equal(saves[1].state.cuts.length, 2);
  assert.equal(saves[1].editId, "main");
});
