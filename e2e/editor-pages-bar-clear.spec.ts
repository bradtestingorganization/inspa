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

// md (1024 px) with the wide "… needs an example" form as well as "Add N more" (the route here is added to what
// `GET /api/routes` returns, the shape tanstack-start-basic's scan gives): the bar stays between the top islands.
for (const [size, width, height] of [
  ["xl", 1440, 900],
  ["md", 1024, 768],
] as const) {
  test(`the pages bar never covers a fitted screen or a top island (${size})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/api/routes*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { routes: unknown[] };
      body.routes.push({ path: "/posts_/:postId/deep", label: "deep", dynamic: true, source: "router", file: "src/main.tsx", line: 1 });
      await route.fulfill({ response: res, json: body });
    });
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
    await expect(page.getByTestId("editor-pages-bar").locator("form")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`pages-bar-clear-${size}.png`) });
    const b = (await bar.boundingBox())!;
    // One line, between the islands.
    expect(b.height, "the bar stays one line").toBeLessThanOrEqual(44);
    for (const isl of await page.locator(".ed-isl--top").all()) {
      const r = (await isl.boundingBox())!;
      const meets = b.x < r.x + r.width && r.x < b.x + b.width && b.y < r.y + r.height && r.y < b.y + b.height;
      expect(meets, `pages bar ${JSON.stringify(b)} meets a top island at ${JSON.stringify(r)}`).toBe(false);
    }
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
}
