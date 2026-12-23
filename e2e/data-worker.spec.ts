// Playwright project `data-worker` (derived from this file, see e2e/projects.mjs): the data service worker (DA-1,
// master doc › Architecture 3 · Data without a backend) on a throwaway copy of examples/ledgerly, INSPA_AGENT=fake.
//
// The copy's `invoices-api` plugin is removed from ITS vite.config.ts, so `GET /api/invoices` has no API (the app's
// code is untouched), and three hand-written fixtures stand in for it: inspa/fixtures/{data,empty,error}/GET api.invoices.json.
// With the real daemon and the app in the editor's frame (a real browser), the frame shows the invoices table in Data,
// the zero-invoices page in Empty and the error state in Error, switched by the frame's `__inspa_state` URL parameter;
// a hand edit of a fixture shows with no reload of the page (only a new request); a fixture-less project gets no worker.
// Screenshots go to test-results/data-worker/.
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

let app = "";
let inspa: ChildProcess | undefined;
let vite: ChildProcess | undefined;
let baseUrl = "";

const fixture = (state: string, content: unknown): void => {
  const dir = join(app, "inspa", "fixtures", state);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(designDir(dir), "GET api.invoices.json"), `${JSON.stringify(content, null, 2)}\n`);
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-data-worker-");
  // API turned off, and the zero-config setup (a repo with no inspa plugin, so inspa opens the app through its proxy):
  // only the copy's `invoices-api` and `inspa(...)` plugins leave its vite.config.ts; the app's code is untouched.
  const config = join(app, "vite.config.ts");
  const source = readFileSync(config, "utf8");
  const off = source.replace(/plugins: \[react\(\), inspa\(.*\), invoicesApi\(\)\]/, "plugins: [react()]");
  expect(off, "the plugin list changed, update this replace").not.toBe(source);
  writeFileSync(config, off);
  fixture("data", [
    { id: "INV-7001", customer: "Hand Written Ltd", amountCents: 125_000, due: "2026-12-01", status: "Paid" },
    { id: "INV-7002", customer: "Fixture Foods", amountCents: 48_250, due: "2026-12-09", status: "Overdue" },
  ]);
  fixture("empty", []);
  fixture("error", { status: 500, body: { message: "down" } });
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
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (vite) await killTree(vite);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Point the editor's app frame at the app's own invoices page in `state` (the parameter the state chip sets). */
async function showState(page: Page, state: string | null): Promise<FrameLocator> {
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

test("with the API off, the frame shows Data, Empty and Error from hand-written fixtures", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });

  // The first load registers the worker and reloads once; give it a state to settle in.
  let frame = await showState(page, null);
  await expect(frame.getByText("Hand Written Ltd")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Fixture Foods")).toBeVisible();
  await page.screenshot({ path: info.outputPath("data.png") });

  frame = await showState(page, "empty");
  await expect(frame.getByText("0 invoices")).toBeVisible({ timeout: 15_000 });
  await expect(frame.getByText("Hand Written Ltd")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("empty.png") });

  frame = await showState(page, "error");
  await expect(frame.getByText("We couldn't load your invoices")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("error.png") });

  // The worker is on the frame's own origin only, and a hand edit shows on the next request (no reload of the page).
  const appFrame = page.frames().find((f) => f !== page.mainFrame())!;
  const scope = await appFrame.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.scope));
  expect(scope).toBe(`${new URL(appFrame.url()).origin}/`);
  fixture("data", [{ id: "INV-7003", customer: "Edited By Hand", amountCents: 1_000, due: "2026-12-01", status: "Pending" }]);
  // The worker re-reads the fixtures set at most once per REFRESH_MS while requests flow, so the first load after the
  // edit can still answer from the old set: load the frame again until it shows the edit (the state itself, no sleep).
  await expect(async () => {
    // Wait for the new document (commit), so the old one's rows are gone before the check below.
    const committed = page.waitForEvent("framenavigated", (f) => f !== page.mainFrame());
    frame = await showState(page, null);
    await committed;
    // Settled either way: the edited row, or the old set's row; only the first passes.
    await expect(frame.getByText("Edited By Hand").or(frame.getByText("Hand Written Ltd"))).toBeVisible({ timeout: 15_000 });
    await expect(frame.getByText("Edited By Hand")).toBeVisible({ timeout: 0 });
  }).toPass({ timeout: 15_000 });
  await expect(frame.getByText("Hand Written Ltd")).toHaveCount(0);
});
