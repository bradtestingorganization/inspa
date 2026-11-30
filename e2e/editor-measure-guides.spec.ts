// Playwright project `editor-measure-guides` (derived from this file, see e2e/projects.mjs): the pink geometry
// overlays of the v2 overlay (#561, master doc › E06 Overlay, OV-5 and OV-13) on examples/ledgerly, behind ?editor=2.
// OV-13, alignment guides while a frame is dragged by its header (#486's drag):
//   1. dragging a frame to about 80 px beside another snaps to the house gap: a pink gap line and an "80" label show
//      mid-drag, the guides clear on release, and the saved place is the snapped one after a reload;
//   2. dragging a frame's left edge near another's snaps the edges, with a vertical guide on that edge;
//   3. with ⌘ (Ctrl here) held, the same drag does not snap and shows no guide;
//   4. no main-thread task over 50 ms during the drag (SY-6).
// OV-5 Measure, hold ⌥ with a StatusPill selected:
//   5. hovering the next row's pill shows a pink line and a label whose px is the real distance between the two
//      boxes (within 1 px), placed across that gap on screen; releasing ⌥ clears it;
//   6. with nothing else hovered, the lines run to the parent's edges (insets), labelled in px and token, and the
//      labels are the same CSS px at a second zoom;
//   7. in Simple, ⌥ shows nothing.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
  scratch: [
    {
      id: "d1",
      kind: "draft",
      name: "Empty state idea",
      x: 60,
      y: 1000,
      w: 1280,
      h: 800,
    },
  ],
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
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
    timeout: 30_000,
  });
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
  await page.screenshot({
    path: test.info().outputPath("guides-gap-mid-drag.png"),
  });
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => saved("s2").x).toBe(1360);
  expect(saved("s2").y).toBe(0);
  const long = await page.evaluate(() => (window as unknown as { __long: string[] }).__long);
  expect(long, `long tasks (ms): ${long.join(", ")}`).toEqual([]);
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
    timeout: 30_000,
  });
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
  await page.screenshot({
    path: test.info().outputPath("guides-edge-mid-drag.png"),
  });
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

type Rect = { x: number; y: number; width: number; height: number };

/** The rect of `selector`'s `n`th match in frame `id`'s app: in the app's CSS px (`css`) and on the screen. */
async function inApp(page: Page, id: string, selector: string, n = 0): Promise<{ css: Rect; screen: Rect }> {
  const f = await frame(page, id)
    .locator("iframe.ed-app")
    .evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
  const css = await frame(page, id)
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return {
    css,
    screen: {
      x: f.x + css.x * f.k,
      y: f.y + css.y * f.k,
      width: css.width * f.k,
      height: css.height * f.k,
    },
  };
}

const mid = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Opens the canvas (all frames fitted) with the Invoices app loaded and its boxes in. */
async function openInvoices(page: Page) {
  await open(page);
  await expect(frame(page, "s2").locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(frame(page, "s2").frameLocator("iframe.ed-app").locator(".pill").nth(1)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

async function selectPill(page: Page, n = 0) {
  const p = mid((await inApp(page, "s2", ".pill", n)).screen);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText(/^(◇ )?StatusPill$/);
  // The inspector opening may ease the camera (#545): wait for the pill to stop moving.
  await expect
    .poll(async () => {
      const x = (await inApp(page, "s2", ".pill", n)).screen.x;
      await page.waitForTimeout(150);
      return Math.abs((await inApp(page, "s2", ".pill", n)).screen.x - x);
    })
    .toBeLessThan(0.5);
}

test("OV-5: hold ⌥ with a StatusPill selected and hover the next row's pill: a pink line at the real distance; releasing ⌥ clears it", async ({ page }) => {
  await openInvoices(page);
  await selectPill(page, 0);
  await page.keyboard.down("Alt");
  const next = await inApp(page, "s2", ".pill", 1);
  await page.mouse.move(mid(next.screen).x, mid(next.screen).y, { steps: 4 });
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  const line = page.getByTestId("editor-measure-line");
  await expect(line).toHaveCount(1);
  await expect(line).toHaveAttribute("data-side", "bottom");
  const first = await inApp(page, "s2", ".pill", 0);
  const real = next.css.y - (first.css.y + first.css.height);
  const text = (await page.getByTestId("editor-measure-label").textContent())!;
  const px = Number(text.split(" · ")[0]);
  expect(Math.abs(px - real), `label "${text}" vs real ${real}`).toBeLessThanOrEqual(1);
  // On screen the line spans the gap between the two pills.
  const l = await box(line);
  expect(Math.abs(l.y - (first.screen.y + first.screen.height))).toBeLessThanOrEqual(1);
  expect(Math.abs(l.y + l.height - next.screen.y)).toBeLessThanOrEqual(1);
  expect(l.width).toBeLessThan(1.5);
  await page.screenshot({ path: test.info().outputPath("measure-gap.png") });
  await page.keyboard.up("Alt");
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
});

test("OV-5: with nothing else hovered, the lines run to the parent's edges in px and token, the same at a second zoom", async ({ page }) => {
  await openInvoices(page);
  await selectPill(page, 0);
  await page.keyboard.down("Alt");
  await expect.poll(() => page.getByTestId("editor-measure-line").count()).toBeGreaterThan(0);
  const labels = await page.getByTestId("editor-measure-label").allTextContents();
  for (const t of labels) expect(t).toMatch(/^\d+(\.\d+)?( · space-[\w-]+)?$/);
  // The pill sits on the spacing scale in its row: at least one inset is named with its token, from /api/tokens.
  expect(
    labels.some((t) => t.includes(" · space-")),
    `labels: ${labels.join(", ")}`,
  ).toBe(true);
  await page.screenshot({ path: test.info().outputPath("measure-insets.png") });
  await page.keyboard.up("Alt");
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
  // A second zoom (⌘- once): the same labels, as they are the app's CSS px.
  await page.keyboard.press("Control+-");
  await page.waitForTimeout(500);
  await page.keyboard.down("Alt");
  await expect.poll(async () => (await page.getByTestId("editor-measure-label").allTextContents()).join("|")).toBe(labels.join("|"));
  await page.screenshot({
    path: test.info().outputPath("measure-insets-zoom2.png"),
  });
  await page.keyboard.up("Alt");
});

test("OV-5: in Simple, ⌥ shows nothing", async ({ page }) => {
  await openInvoices(page);
  await page.getByTestId("editor-depth-simple").click();
  await selectPill(page, 0);
  await page.keyboard.down("Alt");
  const next = await inApp(page, "s2", ".pill", 1);
  await page.mouse.move(mid(next.screen).x, mid(next.screen).y, { steps: 4 });
  await page.waitForTimeout(300);
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
  await page.keyboard.up("Alt");
});

// OV-7 resize handles (#561), on the Invoices page header's actions row (the Export / New invoice buttons' box; the
// Button component's own className is computed, which the direct style write refuses, so its rule isn't the target):
//   8. dragging its right edge shows the live label "W Hug → N", previews the width in the frame, and on release
//      writes a fixed px width to the source as one step (undo takes it back); double-clicking the edge writes Hug
//      (`width: fit-content`);
//   9. in Simple the label is plain words ("Width N"), and Esc cancels the drag.
/** Every source file in the demo copy whose text matches `re`. */
function sourcesMatching(re: RegExp): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(css|tsx?)$/.test(e.name) && re.test(readFileSync(p, "utf8"))) out.push(p);
    }
  };
  walk(join(app, "src"));
  return out;
}

const ACTIONS = ".page-header__actions";

/** Select the actions row: a ⌘-click (the element, not PageHeader) in the gap between its two buttons. */
async function selectActions(page: Page) {
  const exp = (await inApp(page, "s2", "button:has-text('Export')")).screen;
  const neu = (await inApp(page, "s2", "button:has-text('New invoice')")).screen;
  const at = { x: (exp.x + exp.width + neu.x) / 2, y: neu.y + neu.height / 2 };
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.move(at.x, at.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", /^div/);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  await expect(page.getByTestId("editor-selchip")).toHaveText(/div/);
  await expect
    .poll(async () => {
      const x = (await inApp(page, "s2", ACTIONS)).screen.x;
      await page.waitForTimeout(150);
      return Math.abs((await inApp(page, "s2", ACTIONS)).screen.x - x);
    })
    .toBeLessThan(0.5);
}

const widthOf = async (page: Page) => Math.round((await inApp(page, "s2", ACTIONS)).css.width);

test("OV-7: drag the header actions' right edge: the label reads W Hug → N, the file gets a fixed width as one undoable step, and double-clicking the edge writes Hug", async ({ page }) => {
  test.setTimeout(120_000);
  await openInvoices(page);
  await selectActions(page);
  const before = await inApp(page, "s2", ACTIONS);
  const east = page.locator("[data-testid=editor-resize-handle][data-edge=e]");
  const h = await box(east);
  // The handle sits on the button's right edge on the screen.
  expect(Math.abs(h.x + h.width / 2 - (before.screen.x + before.screen.width))).toBeLessThanOrEqual(1.5);
  const zoom = await zoomOf(page);
  const at = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 20, at.y, { steps: 4 });
  await page.mouse.move(at.x + 40, at.y, { steps: 4 });
  const want = Math.round(before.css.width + 40 / zoom);
  await expect(page.getByTestId("editor-resize-label")).toHaveText(`W Hug → ${want}`);
  // Mid-drag the frame previews the new width.
  await expect.poll(() => widthOf(page)).toBe(want);
  await page.screenshot({ path: test.info().outputPath("resize-mid-drag.png") });
  await page.mouse.up();
  await expect(page.getByTestId("editor-resize-label")).toHaveCount(0);
  await expect.poll(() => sourcesMatching(new RegExp(`width:\\s*${want}px`)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  // The app re-renders at that width from the source.
  await expect.poll(() => widthOf(page), { timeout: 30_000 }).toBe(want);
  // One step: undo takes the width back out of the file (the editor has no ⌘Z yet; History's undo is /api/undo).
  const undone = await page.request.post(`${baseUrl}/api/undo`, { data: {} });
  expect(undone.ok(), await undone.text()).toBeTruthy();
  await expect.poll(() => sourcesMatching(new RegExp(`width:\\s*${want}px`)).length, { timeout: 30_000 }).toBe(0);
  await expect.poll(() => widthOf(page), { timeout: 30_000 }).toBe(Math.round(before.css.width));
  // Double-click the edge: Hug is written.
  const h2 = await box(east);
  await page.mouse.dblclick(h2.x + h2.width / 2, h2.y + h2.height / 2);
  await expect.poll(() => sourcesMatching(/width:\s*fit-content/).length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => widthOf(page), { timeout: 30_000 }).toBe(Math.round(before.css.width));
});

test("OV-7: in Simple the resize label is plain words, and Esc cancels the drag", async ({ page }) => {
  await openInvoices(page);
  await page.getByTestId("editor-depth-simple").click();
  await selectActions(page);
  const w0 = await widthOf(page);
  const h = await box(page.locator("[data-testid=editor-resize-handle][data-edge=e]"));
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 30, h.y + h.height / 2, { steps: 4 });
  await expect(page.getByTestId("editor-resize-label")).toHaveText(/^Width \d+$/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-resize-label")).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => widthOf(page)).toBe(w0);
});
