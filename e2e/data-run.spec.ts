// Playwright project `data-run` (derived from this file, see e2e/projects.mjs): "Generate sample data" is a normal run
// (master doc > ARCH-Data DA-4, E11 Runs, C11 History), INSPA_AGENT=fake, on a throwaway copy of examples/ledgerly whose
// `invoices-api` plugin is removed in the COPY only. Generate on the Missing data chip: the chip says "Generating...",
// the run shows in the Runs tray with its label and agent, the fixtures land, the frame loads again and the table renders,
// and History has the run as a step with the same label. Screenshots go to test-results/data-run/.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

// One daemon and one app.
test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let vite: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-data-run-");
  const config = join(app, "vite.config.ts");
  const source = readFileSync(config, "utf8");
  const off = source.replace(/plugins: \[react\(\), inspa\(.*\), invoicesApi\(\)\]/, "plugins: [react()]");
  expect(off, "the plugin list changed, update this replace").not.toBe(source);
  writeFileSync(config, off);
  // The new layout is on (a fixture for some other call), and nothing answers /api/invoices.
  mkdirSync(join(app, "inspa", "fixtures", "data"), { recursive: true });
  writeFileSync(join(app, "inspa", "fixtures", "data", "GET api.other.json"), "[]\n");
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

test("Generate on the Missing data chip is a run in the tray and a step in History, and the table renders", async ({ page }, info) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator(APP_FRAME).first()).toBeVisible({ timeout: 30_000 });
  const frame = await showInvoices(page);
  await expect(frame.getByText("0 invoices")).toBeVisible({ timeout: 30_000 });
  const chip = page.getByTestId("editor-frame-gaps");
  await expect(chip).toContainText("Missing data", { timeout: 15_000 });
  // V3-02: header chips are hidden at rest until the header is hovered (or the frame selected).
  await page.getByTestId("editor-frame-header").first().hover();
  await expect(chip).toBeVisible();
  await chip.click();
  const menu = page.getByTestId("editor-frame-gaps-menu");
  await menu.locator('[data-action="generate"]').click();
  await page.screenshot({ path: info.outputPath("generating.png") });

  // The fixtures land and the table renders them with no manual reload.
  await expect(chip).toHaveCount(0, { timeout: 180_000 });

  await expect(frame.getByText(/[1-9]\d* invoices/).first()).toBeVisible({ timeout: 30_000 });
  const written = join(app, "inspa", "fixtures", "data", "GET api.invoices.json");
  expect(existsSync(written)).toBe(true);
  expect(JSON.parse(readFileSync(join(app, "inspa", "fixtures", "_manifest.json"), "utf8")).endpoints["GET api.invoices"].from).toBe("agent-run");

  // The run is in the run stack with its label; once its landed line has left (V3-09, 4 s), under Landed today in
  // the expanded stack (⌘J), with its agent.
  const label = /Generated sample data \(\d+ fixtures?\)/;
  const stack = page.getByTestId("runs-stack");
  await expect(stack.locator('[data-status="landed"]')).toHaveCount(0, { timeout: 10_000 });
  await page.keyboard.press("ControlOrMeta+j");
  await page.getByTestId("runs-group-ended").click();
  await expect(stack.getByTestId("runs-list").getByText(label).first()).toBeVisible();
  await expect(stack.getByTestId("runs-list")).toContainText("fake");
  await page.screenshot({ path: info.outputPath("tray.png") });
  await page.keyboard.press("ControlOrMeta+j");

  // History has it as a step with the same label.
  await page.getByTestId("editor-steps").click();
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("history-entry").filter({ hasText: label }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("history.png") });
});
