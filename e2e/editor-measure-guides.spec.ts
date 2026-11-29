// Playwright project `editor-measure-guides` (derived from this file, see e2e/projects.mjs): the pink geometry
// overlays of the v2 overlay (#561, master doc › E06 Overlay, OV-5 and OV-13) on examples/ledgerly, behind ?editor=2.
// OV-13, alignment guides while a frame is dragged by its header (#486's drag):
//   1. dragging a frame to about 80 px beside another snaps to the house gap: a pink gap line and an "80" label show
//      mid-drag, the guides clear on release, and the saved place is the snapped one after a reload;
//   2. dragging a frame's left edge near another's snaps the edges, with a vertical guide on that edge;
//   3. with ⌘ (Ctrl here) held, the same drag does not snap and shows no guide;
//   4. no main-thread task over 50 ms during the drag (SY-6).
// OV-5 Measure's cases join this spec when it lands.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  scratch: [{ id: "d1", kind: "draft", name: "Empty state idea", x: 60, y: 1000, w: 1280, h: 800 }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-guides-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

const saved = (id: string) => {
  const doc = JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; x: number; y: number }>;
    scratch?: Array<{ id: string; x: number; y: number }>;
  };
  return [...doc.screens, ...(doc.scratch ?? [])].find((s) => s.id === id)!;
};

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // Select the frame first (the press does), so a camera pan to clear the inspector (#545) happens before the drag.
  await page.waitForTimeout(400);
}

/** The camera's zoom, from the world layer's transform. */
const zoomOf = (page: Page) => page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);

/** Presses `id`'s header, selects it, and lets the camera settle; returns where to grab it. */
async function grab(page: Page, id: string) {
  const head = frame(page, id).getByTestId("editor-frame-header");
  const h = await box(head);
  await page.mouse.click(h.x + 20, h.y + 11);
  await page.waitForTimeout(400);
  const h2 = await box(head);
  return { x: h2.x + 20, y: h2.y + 11 };
}

test("a frame dragged to about 80 px beside another snaps to the house gap, with a gap line and an 80 label, and is saved there", async ({ page }) => {
  await open(page);
  const at = await grab(page, "s2");
  const zoom = await zoomOf(page);
  // From 1440 to 1363 in canvas px: 3 px short of the 80 gap after s1 (1280 + 80), within SNAP_PX on screen.
  const dx = -77 * zoom;
  await page.evaluate(() => {
    const w = window as unknown as { __long: string[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(`${Math.round(e.duration)} ms (${e.name})`);
    }).observe({ type: "longtask" });
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + 1, { steps: 12 });
  // Mid-drag: the gap guide and its label, and the frame drawn at the snapped place.
  const gap = page.getByTestId("editor-guide-gap");
  await expect(gap).toHaveText("80");
  await expect(page.locator('[data-testid="editor-guide"][data-gap="80"]')).toHaveCount(1);
  await expect(frame(page, "s2")).toHaveCSS("left", "1360px");
  // The label reads at screen size whatever the zoom (10 px mono, 16 px tall).
  expect(Math.abs((await box(gap)).height - 16)).toBeLessThan(1);
  // And the line is one device pixel: 1 / zoom canvas px, scaled by the zoom.
  const line = await box(page.locator('[data-testid="editor-guide"][data-gap="80"]'));
  expect(line.height).toBeLessThan(1.5);
  // Its two ends are the two frames' facing edges, on screen.
  const [a, b] = [await box(frame(page, "s1").locator(".ed-frame")), await box(frame(page, "s2").locator(".ed-frame"))];
  expect(Math.abs(line.x - (a.x + a.width))).toBeLessThan(1.5);
  expect(Math.abs(line.x + line.width - b.x)).toBeLessThan(1.5);
  await page.screenshot({ path: test.info().outputPath("guides-gap-mid-drag.png") });
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => saved("s2").x).toBe(1360);
  expect(saved("s2").y).toBe(0);
  const long = await page.evaluate(() => (window as unknown as { __long: string[] }).__long);
  expect(long, `long tasks (ms): ${long.join(", ")}`).toEqual([]);
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await expect(frame(page, "s2")).toHaveCSS("left", "1360px");
  await expect(frame(page, "s2")).toHaveCSS("top", "0px");
});

test("a frame's left edge snaps to another's left edge, with a vertical guide on it", async ({ page }) => {
  await open(page);
  // d1 to 3 canvas px from s1's left edge (0), wherever an earlier test in this worker left it.
  const start = saved("d1").x;
  const at = await grab(page, "d1");
  const zoom = await zoomOf(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y, { steps: 4 });
  await page.mouse.move(at.x + (3 - start) * zoom, at.y, { steps: 10 });
  await expect(page.locator('[data-testid="editor-guide"][data-axis="x"][data-at="0"]')).toHaveCount(1);
  await expect(frame(page, "d1")).toHaveCSS("left", "0px");
  await page.screenshot({ path: test.info().outputPath("guides-edge-mid-drag.png") });
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => saved("d1").x).toBe(0);
});

test("with ⌘ (Ctrl) held, the same drag does not snap and shows no guide; letting go snaps again", async ({ page }) => {
  await open(page);
  // d1 to 3 canvas px from s1's left edge (0), wherever an earlier test in this worker left it.
  const start = saved("d1").x;
  const at = await grab(page, "d1");
  const zoom = await zoomOf(page);
  const to = at.x + (3 - start) * zoom;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  // Out past the 4 px slop first, so the move has begun, then to 3 canvas px from s1's edge with ⌘ held.
  await page.mouse.move(at.x + 40, at.y, { steps: 4 });
  await page.keyboard.down("Control");
  await page.mouse.move(to, at.y, { steps: 6 });
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  const left = () => frame(page, "d1").evaluate((el) => parseFloat(el.style.left));
  expect(Math.abs((await left()) - 3)).toBeLessThanOrEqual(1);
  // Letting go of ⌘ mid-drag snaps again on the next move.
  await page.keyboard.up("Control");
  await page.mouse.move(to, at.y + 2);
  await expect(page.locator('[data-testid="editor-guide"][data-axis="x"][data-at="0"]')).toHaveCount(1);
  expect(await left()).toBe(0);
  // ⌘ again, and the release saves the unsnapped place.
  await page.keyboard.down("Control");
  await page.mouse.move(to, at.y);
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect.poll(() => saved("d1").x).not.toBe(start);
  expect(Math.abs(saved("d1").x - 3)).toBeLessThanOrEqual(1);
});
