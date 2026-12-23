// Playwright project `data-writes` (derived from this file, see e2e/projects.mjs): writes, fake sign-in and Slow (DA-7,
// master doc › Architecture 3 · Data without a backend), on a throwaway copy of examples/ledgerly, INSPA_AGENT=fake.
//
// The copy's `invoices-api` plugin is removed from ITS vite.config.ts, so `GET /api/invoices` has no API, and hand-written
// fixtures stand in: two invoices, and a manifest with a fake signed-in user. Ledgerly has no Create invoice form (and is
// never edited), so the write is made from the page itself, through the frame's own fetch; the list is loaded again by
// moving within the app (Customers, then Invoices: no reload of the page). With the real daemon and the app in the
// editor's frame (a real browser): the new row shows and the frame says "Edited data · 1"; Reset data brings the two
// invoices back; Save as state writes inspa/fixtures/<name>/GET api.invoices.json with three rows and the state is in
// the frame's state list; `GET /api/me` answers the fake user, in Signed out it answers 401; Slow adds 1.5 s.
// Screenshots (light and dark) go to test-results/data-writes/.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { designDir, isUp, isWindows, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const APP_FRAME = '[data-frame="s1"] iframe';
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let vite: ChildProcess | undefined;
let baseUrl = "";
const USER = { id: "u-1", name: "Ada Lovelace", email: "ada@example.com" };

test.beforeAll(async ({ browser }) => {
  // Starting Vite and inspa (up to about 60 s each on a busy runner), then the warm-up load below.
  test.setTimeout(240_000);
  app = makeDemoCopy(".e2e-data-writes-");
  const config = join(app, "vite.config.ts");
  const source = readFileSync(config, "utf8");
  const off = source.replace(/plugins: \[react\(\), inspa\(.*\), invoicesApi\(\)\]/, "plugins: [react()]");
  expect(off, "the plugin list changed, update this replace").not.toBe(source);
  writeFileSync(config, off);
  const dir = join(app, "inspa", "fixtures");
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(
    join(dir, "data", "GET api.invoices.json"),
    JSON.stringify([
      { id: "INV-7001", customer: "Hand Written Ltd", amountCents: 125_000, due: "2026-12-01", status: "Paid" },
      { id: "INV-7002", customer: "Fixture Foods", amountCents: 48_250, due: "2026-12-09", status: "Overdue" },
    ]),
  );
  writeFileSync(
    join(designDir(dir), "_manifest.json"),
    JSON.stringify({ version: 1, auth: { user: USER }, endpoints: { "GET api.invoices": { from: "hand" } } }),
  );
  seedWorkspace(app, { schemaVersion: 1, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const devPort = await freePort();
  vite = spawn(process.execPath, [join(product, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(devPort), "--strictPort"], {
    cwd: app,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: "ignore",
    detached: !isWindows,
    windowsHide: true,
  });
  for (let i = 0; i < 300 && !(await isUp(`http://127.0.0.1:${devPort}/`)); i++) await new Promise((r) => setTimeout(r, 200));
  const started = await startInspa(app, {}, { args: ["--url", `http://127.0.0.1:${devPort}`, "--proxy"] });
  inspa = started.child;
  baseUrl = started.url;
  // Warm-up (#1519), like check-pass's: each run has a fresh copy of the demo, so the first load of the app's frame pays
  // Vite's cold start (pre-bundling the dependencies, then transforming every module of the app for the first time).
  // Under load that alone took more than the first step's 30 s, or used up the test's budget before its last step.
  // One throwaway load here, with no writes, pays it before the test; every step in the test keeps its timeout.
  const warm = await browser.newPage();
  try {
    await warm.goto(baseUrl);
    await expect(warm.locator(APP_FRAME).first()).toBeVisible({ timeout: 60_000 });
    await expect((await show(warm, null)).getByText("2 invoices")).toBeVisible({ timeout: 120_000 });
  } finally {
    await warm.close();
  }
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (vite) await killTree(vite);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Point the editor's app frame at the app's invoices page in `state` (what the state chip does). */
async function show(page: Page, state: string | null): Promise<FrameLocator> {
  const src = await page.locator(APP_FRAME).first().getAttribute("src");
  const url = new URL(src!, baseUrl);
  url.pathname = "/invoices";
  url.search = state ? `?__inspa_state=${state}` : "";
  await page
    .locator(APP_FRAME)
    .first()
    .evaluate((el, u) => ((el as HTMLIFrameElement).src = u), url.toString());
  return page.frameLocator(APP_FRAME).first();
}

const appFrame = (page: Page) => page.frames().find((f) => f !== page.mainFrame())!;
const call = (page: Page, method: string, url: string, body?: unknown) =>
  appFrame(page).evaluate(
    async ([m, u, b]) => {
      const t = performance.now();
      const r = await fetch(u as string, {
        method: m as string,
        headers: { "content-type": "application/json" },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null, ms: performance.now() - t };
    },
    [method, url, body] as const,
  );
/** The list loads again without a page reload: the app mounts its Invoices route afresh. */
async function refetch(page: Page, frame: FrameLocator): Promise<void> {
  // The editor's overlay owns clicks in the frame, so the app is moved the way its own sidebar does (pushState, then popstate).
  const go = (path: string) =>
    appFrame(page).evaluate((p) => {
      history.pushState(null, "", p);
      dispatchEvent(new PopStateEvent("popstate"));
    }, path);
  await go("/customers");
  await expect(frame.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
  await go("/invoices");
}

test("Create invoice shows the new row; Reset restores it; Save as state writes it", async ({ page }, info) => {
  // Four full loads of the app's frame (first show, Reset, the saved state, back to Data), each through the dev server
  // and the data worker, plus four screenshots: about 5 s on an idle runner, but on a busy one each load alone can take
  // 5-10 s, and the default 30 s ran out mid-scenario (#1519: "Test timeout of 30000ms exceeded" at the saved state's
  // "3 invoices", or later at the layout check, with the frame still loading). Each step keeps its own timeout.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });
  const frame = await show(page, null);
  await expect(frame.getByText("2 invoices")).toBeVisible({ timeout: 30_000 });
  const chip = page.getByTestId("editor-frame-edited");
  await expect(chip).toHaveCount(0);

  const created = await call(page, "POST", "/api/invoices", { customer: "Created Co", amountCents: 9_900, due: "2026-12-24", status: "Pending" });
  expect(created.status).toBe(201);
  expect(created.body).toMatchObject({ customer: "Created Co", id: "INV-7003" });
  await refetch(page, frame);
  await expect(frame.getByText("3 invoices")).toBeVisible({ timeout: 15_000 });
  await expect(frame.getByText("Created Co")).toBeVisible();
  await expect(chip).toContainText("Edited data", { timeout: 15_000 });
  await expect(chip).toContainText("1");
  // Nothing is on disk.
  expect(JSON.parse(readFileSync(join(designDir(app), "inspa", "fixtures", "data", "GET api.invoices.json"), "utf8"))).toHaveLength(2);
  await chip.click();
  const menu = page.getByTestId("editor-frame-edited-menu");
  await expect(menu.locator('[data-action="reset"]')).toBeVisible();
  await page.screenshot({ path: info.outputPath("edited-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("edited-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });

  // Reset data: the frame loads again on the files as they are.
  await menu.locator('[data-action="reset"]').click();
  await expect(frame.getByText("2 invoices")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Created Co")).toHaveCount(0);
  await expect(chip).toHaveCount(0);

  // Again, then Save as state.
  await call(page, "POST", "/api/invoices", { customer: "Saved Co", amountCents: 1_000, due: "2026-12-30", status: "Paid" });
  await refetch(page, frame);
  await expect(frame.getByText("3 invoices")).toBeVisible({ timeout: 15_000 });
  await expect(chip).toContainText("1", { timeout: 15_000 });
  await chip.click();
  await menu.locator('[data-action="save-state"]').click();
  await page.getByTestId("editor-state-name").fill("Bad Name");
  await page.getByTestId("editor-state-save").click();
  await expect(page.getByTestId("editor-edited-note")).toContainText("lower-case");
  await page.getByTestId("editor-state-name").fill("three-invoices");
  await page.screenshot({ path: info.outputPath("save-state.png") });
  await page.getByTestId("editor-state-save").click();
  const saved = join(app, "inspa", "fixtures", "three-invoices", "GET api.invoices.json");
  await expect.poll(() => existsSync(saved), { timeout: 15_000 }).toBe(true);
  const rows = JSON.parse(readFileSync(saved, "utf8")) as { customer: string }[];
  expect(rows).toHaveLength(3);
  expect(rows.at(-1)?.customer).toBe("Saved Co");
  expect(JSON.parse(readFileSync(join(designDir(app), "inspa", "fixtures", "data", "GET api.invoices.json"), "utf8"))).toHaveLength(2);

  // It shows in the frame's state list, and picking it shows three invoices from the file.
  // V3-02 T-CV-07: a frame's chips show on hover (hidden at rest).
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .hover({ position: { x: 4, y: 12 } });
  await page.locator('[data-frame="s1"]').getByTestId("editor-frame-state").click();
  const state = page.getByTestId("editor-frame-state-menu").locator('[data-item="three-invoices"]');
  await expect(state).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("state-list.png") });
  await state.click();
  await expect(page.frameLocator(APP_FRAME).first().getByText("3 invoices")).toBeVisible({ timeout: 30_000 });
  await expect(page.frameLocator(APP_FRAME).first().getByText("Saved Co")).toBeVisible();

  // Back to Data: picking a state is saved in the layout, and the next tests share this app and its layout.
  // Each probe is bounded, so a read that stalls on a busy runner is asked again within the poll, not waited out until
  // the test's own timeout (#1519: a local run under load sat in one request for the rest of the test).
  const layout = async () => (await page.request.get(new URL("/api/workspace", baseUrl).toString(), { timeout: 5_000 })).text();
  await expect.poll(async () => (await layout()).includes("three-invoices"), { timeout: 10_000 }).toBe(true);
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .hover({ position: { x: 4, y: 12 } });
  await page.locator('[data-frame="s1"]').getByTestId("editor-frame-state").click();
  await page.getByTestId("editor-frame-state-menu").locator('[data-item=""]').click();
  await expect(page.frameLocator(APP_FRAME).first().getByText("2 invoices")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await layout()).includes("three-invoices"), { timeout: 10_000 }).toBe(false);
});

test("sign-in answers the fake user; the Signed out state answers 401", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });
  const frame = await show(page, null);
  await expect(frame.getByText("2 invoices")).toBeVisible({ timeout: 30_000 });
  const me = await call(page, "GET", "/api/me");
  expect(me).toMatchObject({ status: 200, body: USER });
  const login = await call(page, "POST", "/api/auth/login", { email: "x", password: "y" });
  expect(login).toMatchObject({ status: 200, body: { user: USER, token: "inspa-fake-token" } });

  await show(page, "signed-out");
  await expect
    .poll(
      async () => {
        try {
          return (await call(page, "GET", "/api/me")).status;
        } catch {
          return 0;
        }
      },
      { timeout: 30_000 },
    )
    .toBe(401);
  expect((await call(page, "GET", "/api/me")).body).toEqual({ error: "unauthorized" });

  // V3-02 T-CV-07: a frame's chips show on hover (hidden at rest).
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .hover({ position: { x: 4, y: 12 } });
  await page.locator('[data-frame="s1"]').getByTestId("editor-frame-state").click();
  await expect(page.getByTestId("editor-frame-state-menu").locator('[data-item="signed-out"]')).toBeVisible();
  await page.screenshot({ path: info.outputPath("signed-out-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("signed-out-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
});

test("Slow adds 1.5 s to every request of the frame", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });
  const frame = await show(page, null);
  await expect(frame.getByText("2 invoices")).toBeVisible({ timeout: 30_000 });
  expect((await call(page, "GET", "/api/invoices")).ms).toBeLessThan(1000);

  // V3-02 T-CV-07: a frame's chips show on hover (hidden at rest).
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .hover({ position: { x: 4, y: 12 } });
  await page.locator('[data-frame="s1"]').getByRole("button", { name: "Frame menu" }).click();
  await page.getByRole("menuitem", { name: "Slow data" }).click();
  await expect(page.getByTestId("editor-frame-edited")).toContainText("Slow data");
  await expect.poll(async () => (await call(page, "GET", "/api/invoices")).ms, { timeout: 15_000 }).toBeGreaterThanOrEqual(1500);
  await page.screenshot({ path: info.outputPath("slow-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("slow-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });

  await page.getByTestId("editor-frame-edited").click();
  await page.getByTestId("editor-frame-edited-menu").locator('[data-action="slow"]').click();
  await expect.poll(async () => (await call(page, "GET", "/api/invoices")).ms, { timeout: 15_000 }).toBeLessThan(1000);
});
