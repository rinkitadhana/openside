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
      if (failure === "offline") return route.abort("internetdisconnected");
      if (failure === "conflict")
        return route.fulfill({ status: 409, json: {} });
      return route.fulfill({ json: { data: { version: 2 } } });
    }
    if (new URL(request.url()).pathname !== "/api/editor/take")
      return route.fulfill({ status: 404, json: {} });
    const data = await page.evaluate(() => window.project);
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
    connect: () => {
      failure = null;
    },
  };
}

test("offline exit keeps the cut and retries before opening the project", async (t) => {
  const { page, back, saves, connect } = await open(t, "offline");
  await back.click();
  await page.waitForURL("**/edit/take");
  await page.getByText("Retry save").waitFor();
  assert.equal(new URL(page.url()).pathname, "/edit/take");
  assert.equal(saves.length, 1);
  assert.equal((await page.evaluate(() => window.cuts())).length, 1);
  connect();
  await page.getByText("Retry save").click();
  await page.waitForURL("**/dashboard/project/screen/take");
  assert.deepEqual(saves[1], saves[0]);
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
