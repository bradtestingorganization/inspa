// Playwright project `data-gaps` (derived from this file, see e2e/projects.mjs): gaps, the Missing data chip and the Live
// URL (DA-6, master doc › Architecture 3 · Data without a backend), on a throwaway copy of examples/ledgerly,
// INSPA_AGENT=fake.
//
// The copy's `invoices-api` plugin is removed from ITS vite.config.ts, so `GET /api/invoices` has no API, and its
// inspa/fixtures has the new layout (one fixture for another call) but NOTHING for /api/invoices. With the real daemon
// and the app in the editor's frame (a real browser): the frame shows its empty state and a "Missing data · 1" chip
// that lists `GET /api/invoices`; Paste JSON with two invoices fills it in one click and the table renders them with no
// manual reload; the chip clears. Then a Live URL (a tiny local http server, set in Settings › Connections › Data)
// answers the unmatched call, nothing is written to fixtures, and when it stops answering the call is a gap again.
// Screenshots (light and dark, the popover open) go to test-results/data-gaps/.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { isUp, isWindows, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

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

// One daemon and one app for both tests, the second building on the first's project.
test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let vite: ChildProcess | undefined;
let live: Server | undefined;
let liveAnswers = true;
const liveAsked: string[] = [];
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-data-gaps-");
  const config = join(app, "vite.config.ts");
  const source = readFileSync(config, "utf8");
  const off = source.replace(/plugins: \[react\(\), inspa\(.*\), invoicesApi\(\)\]/, "plugins: [react()]");
  expect(off, "the plugin list changed, update this replace").not.toBe(source);
  writeFileSync(config, off);
  // The new layout is on (a fixture for some other call), and nothing answers /api/invoices.
  mkdirSync(join(app, "inspa", "fixtures", "data"), { recursive: true });
  writeFileSync(join(app, "inspa", "fixtures", "data", "GET api.other.json"), "[]\n");
  seedWorkspace(app, { schemaVersion: 1, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });

  live = createHttpServer((req, res) => {
    liveAsked.push(req.url ?? "");
    if (!liveAnswers) return void res.writeHead(500).end("down");
    // No CORS headers: the daemon fetches it server side, so the browser never needs them.
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify([{ id: "INV-9001", customer: "Live Ledger Co", amountCents: 99_900, due: "2026-12-20", status: "Pending" }]));
  });
  await new Promise<void>((r) => live!.listen(0, "127.0.0.1", r));

  const devPort = await freePort();
  vite = spawn(process.execPath, [join(product, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(devPort), "--strictPort"], {
    cwd: app,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: "ignore",
    detached: !isWindows,
    windowsHide: true,
  });
  for (let i = 0; i < 300 && !(await isUp(`http://127.0.0.1:${devPort}/`)); i++) await new Promise((r) => setTimeout(r, 200));
  const started = await startInspa(app, { INSPA_AGENT: "none" }, { args: ["--url", `http://127.0.0.1:${devPort}`, "--proxy"] });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  live?.close();
  if (inspa) await killTree(inspa);
  if (vite) await killTree(vite);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Point the editor's app frame at the app's invoices page (what a reload of the frame does). */
async function showInvoices(page: Page): Promise<FrameLocator> {
  const src = await page.locator(APP_FRAME).first().getAttribute("src");
  const url = new URL(src!, baseUrl);
  url.pathname = "/invoices";
  url.search = "";
  await page
    .locator(APP_FRAME)
    .first()
    .evaluate((el, u) => ((el as HTMLIFrameElement).src = u), url.toString());
  return page.frameLocator(APP_FRAME).first();
}

test("an unmatched call is a Missing data chip, filled in one click with Paste JSON, and the table renders it", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });
  // The first load registers the worker and reloads once; then the call is a gap: an empty list, not the network.
  const frame = await showInvoices(page);
  await expect(frame.getByText("0 invoices")).toBeVisible({ timeout: 30_000 });
  const chip = page.getByTestId("editor-frame-gaps");
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await expect(chip).toContainText("Missing data");
  await expect(chip).toContainText("1");

  await chip.click();
  const menu = page.getByTestId("editor-frame-gaps-menu");
  await expect(menu.getByTestId("editor-gap-list")).toContainText("GET /api/invoices");
  await page.screenshot({ path: info.outputPath("gaps-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("gaps-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });

  // Generate is DA-4's: with an agent-less project (or a daemon without the route) it says so plainly, never crashes.
  await menu.locator('[data-action="generate"]').click();
  await expect(page.getByTestId("editor-gap-note")).toContainText(/Connect an agent in Settings|isn't available|didn't work|Settings/, { timeout: 15_000 });

  await menu.locator('[data-action="paste"]').click();
  await page.getByRole("textbox", { name: /JSON answer/ }).fill("[{oops");
  await page.getByTestId("editor-gap-save").click();
  await expect(menu.getByRole("alert")).toContainText("valid JSON");
  await page.screenshot({ path: info.outputPath("paste-invalid.png") });
  await page.getByRole("textbox", { name: /JSON answer/ }).fill(
    JSON.stringify([
      { id: "INV-8001", customer: "Pasted Partners", amountCents: 210_000, due: "2026-12-03", status: "Paid" },
      { id: "INV-8002", customer: "Second Pasted Inc", amountCents: 54_500, due: "2026-12-11", status: "Overdue" },
    ]),
  );
  await page.getByTestId("editor-gap-save").click();

  // No manual reload: the host loads the frame again, and the table has both rows.
  await expect(frame.getByText("Pasted Partners")).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText("Second Pasted Inc")).toBeVisible();
  await expect(chip).toHaveCount(0);
  const written = join(app, "inspa", "fixtures", "data", "GET api.invoices.json");
  expect(JSON.parse(readFileSync(written, "utf8"))).toHaveLength(2);
  expect(JSON.parse(readFileSync(join(app, "inspa", "fixtures", "_manifest.json"), "utf8")).endpoints["GET api.invoices"].from).toBe("hand");
  await page.screenshot({ path: info.outputPath("filled.png") });
});

test("a Live URL answers only the unmatched call, never writes it, and falls back to a gap when it stops answering", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The previous test's hand-written fixture goes, so /api/invoices is unmatched again.
  rmSync(join(app, "inspa", "fixtures", "data", "GET api.invoices.json"));
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });

  // Settings › Connections › Data: the Live URL field.
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.getByTestId("editor-settings-tab-connections").click();
  const field = page.getByTestId("editor-conn-liveurl");
  await expect(field).toBeVisible({ timeout: 15_000 });
  await field.fill("not a url");
  await field.press("Enter");
  await expect(page.getByTestId("editor-conn-liveurl-state")).toContainText("liveUrl");
  await field.fill(`http://127.0.0.1:${(live!.address() as { port: number }).port}/`);
  await field.press("Enter");
  await expect(page.getByTestId("editor-conn-liveurl-state")).toContainText("Saved");
  await page.screenshot({ path: info.outputPath("settings-liveurl.png") });
  expect(JSON.parse(readFileSync(join(app, ".inspa", "settings.json"), "utf8")).liveUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  await page.keyboard.press("Escape");

  // The worker re-reads the fixtures set (and the Live URL) at most once per REFRESH_MS while requests flow, so the first
  // load after saving can still answer from the old set: load the frame again until the Live URL answers (no sleep).
  let frame = page.frameLocator(APP_FRAME).first();
  await expect(async () => {
    // Wait for the new document (commit), so the old one's rows are gone before the check below.
    const committed = page.waitForEvent("framenavigated", (f) => f !== page.mainFrame());
    frame = await showInvoices(page);
    await committed;
    // Settled either way: the Live URL's row, or the old set's gap (0 invoices); only the first passes.
    await expect(frame.getByText("Live Ledger Co").or(frame.getByText("0 invoices"))).toBeVisible({ timeout: 30_000 });
    await expect(frame.getByText("Live Ledger Co")).toBeVisible({ timeout: 0 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId("editor-frame-gaps")).toHaveCount(0);
  expect(liveAsked).toContain("/api/invoices");
  expect(existsSync(join(app, "inspa", "fixtures", "data", "GET api.invoices.json")), "a Live URL answer is never recorded").toBe(false);
  await page.screenshot({ path: info.outputPath("live.png") });

  // The Live URL stops answering (a 500): the call is a gap again.
  liveAnswers = false;
  frame = await showInvoices(page);
  await expect(frame.getByText("0 invoices")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-frame-gaps")).toContainText("Missing data", { timeout: 15_000 });
});
