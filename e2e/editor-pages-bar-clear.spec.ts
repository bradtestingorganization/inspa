// #1884 (master doc › E03 Canvas, V3-02 safe area): on a canvas with many screens the first open fits them at overview
// zoom, and the pages bar ("Add N more", "… needs an example") arrives seconds later. Discovery never moves the camera
// (CS-1, #1526), so the bar has to sit where a fitted screen never is: every screen stays clickable without panning.
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// 18 screens in a 3 × 6 grid, taller than wide (as arrange-by-flow lays out tanstack-start-basic): the fit is set by
// the height, so the top row sits right under the top islands, where the bar is.
const screens = Array.from({ length: 18 }, (_, i) => ({
  id: `s${i}`,
  route: `/p${i}`,
  label: `Screen ${i}`,
  viewport: "desktop",
  x: (i % 3) * 1440,
  y: Math.floor(i / 3) * 1000,
  w: 1280,
  h: 800,
}));

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeEach(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-pages-bar-clear-");
  seedWorkspace(app, { schemaVersion: 2, screens });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  inspa = undefined;
});

test("the pages bar never covers a fitted screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(18, { timeout: 30_000 });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
  const bar = page.getByTestId("editor-pages-bar");
  await expect(bar).toBeVisible({ timeout: 20_000 });
  // The bar's own transition (it steps down under the first-run hint) settles before it is measured.
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath("pages-bar-clear.png") });
  const b = (await bar.boundingBox())!;
  for (const frame of await page.getByTestId("editor-frame").all()) {
    const f = (await frame.boundingBox())!;
    const overlaps = b.x < f.x + f.width && f.x < b.x + b.width && b.y < f.y + f.height && f.y < b.y + b.height;
    expect(overlaps, `pages bar ${JSON.stringify(b)} covers a screen at ${JSON.stringify(f)}`).toBe(false);
    // And a click at the screen's centre lands on the screen, not on chrome.
    const hit = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[data-testid="editor-frame"]'),
      [f.x + f.width / 2, f.y + f.height / 2],
    );
    expect(hit, `the centre of the screen at ${JSON.stringify(f)} is clickable`).toBe(true);
  }
});
