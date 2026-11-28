// E2E layout invariants for the UI revamp (#954, part of #894, "no regressions"): at the laptop and
// desktop widths designers use (1024x768, 1280x800, 1440x900, 1920x1080), on examples/ledgerly,
//   - the document never scrolls sideways (scrollWidth <= clientWidth),
//   - the top bar is one row (its height stays under TOPBAR_MAX),
//   - no side panel covers the app: the visible part of the app iframe (editor) or of the canvas
//     space (canvas home) does not intersect any side panel's box,
//   - every top-bar control is fully inside the viewport.
// Checked in the edit view with an element selected (left and right panels open), and on the canvas
// home view. The canvas home has no docked side panel on main (Flows is a floating popover over the
// pannable canvas, by design), so there the panel check covers whatever docked .ip-panel / .ip-rail
// the revamp adds and passes while there is none. Each (view, size, check) is its own test, measured
// once per (view, size), so a check that fails on main is marked test.fail() with its bug ticket
// (KNOWN_FAILING) and the revamp can flip it.
//
// "Visible part": the app iframe sits in a scrolling stage, so a Desktop (1280px) frame in a narrow
// stage has a bounding box wider than what is drawn. The check intersects the iframe's box with every
// ancestor that clips overflow, i.e. what the designer actually sees, before comparing with the panels.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";

const SIZES = [
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;
type View = "editor" | "canvas";
type Check = "no-sideways-scroll" | "one-row-topbar" | "panels-clear-app" | "topbar-in-viewport";
const CHECKS: Check[] = ["no-sideways-scroll", "one-row-topbar", "panels-clear-app", "topbar-in-viewport"];

/** One row of controls is 44px today; a wrapped bar would be at least two rows (~80px). */
const TOPBAR_MAX = 60;

/** Checks that fail on main today, keyed `view@width:check`, each with the P3 bug that tracks it. */
const KNOWN_FAILING: Record<string, string> = {};

let tmp = "";
let inspa: ChildProcess | undefined;
let base = "";

// One `inspa` for the whole file: run its tests in one worker, in order, without skipping after a failure.
test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-ui-layout-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  base = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Measure {
  scrollWidth: number;
  clientWidth: number;
  topbar: Box | null;
  /** Top-bar controls that are rendered (not display:none) and their boxes. */
  controls: Array<{ name: string; box: Box }>;
  /** The visible part of the app (iframe or canvas space), or null if nothing is visible. */
  app: Box | null;
  panels: Array<{ name: string; box: Box }>;
}

/** Everything the checks need, measured in one pass in the page. */
function measure(page: Page, appSelector: string, panelSelector: string): Promise<Measure> {
  return page.evaluate(
    ([appSel, panelSel]) => {
      const box = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
      const name = (el: Element) =>
        (el.getAttribute("aria-label") || el.getAttribute("data-testid") || (el.textContent ?? "").trim() || el.tagName).slice(0, 40);
      const doc = document.documentElement;
      const topbar = document.querySelector(".ip-topbar");
      const controls = topbar
        ? Array.from(topbar.querySelectorAll("button, input, select, a[href], [role=button]"))
            .filter((el) => (el as HTMLElement).offsetParent !== null || getComputedStyle(el).position === "fixed")
            .map((el) => ({ name: name(el), box: box(el.getBoundingClientRect()) }))
        : [];
      // The visible part of the app: its box clipped by every ancestor that clips overflow, and the viewport.
      const appEl = document.querySelector(appSel);
      let app: { x: number; y: number; width: number; height: number } | null = null;
      if (appEl) {
        let r = { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight };
        const clip = (b: DOMRect) => {
          r = { l: Math.max(r.l, b.left), t: Math.max(r.t, b.top), r: Math.min(r.r, b.right), b: Math.min(r.b, b.bottom) };
        };
        clip(appEl.getBoundingClientRect());
        for (let p = appEl.parentElement; p && p !== doc; p = p.parentElement) {
          const s = getComputedStyle(p);
          if (s.overflowX !== "visible" || s.overflowY !== "visible") clip(p.getBoundingClientRect());
        }
        if (r.r > r.l && r.b > r.t) app = { x: r.l, y: r.t, width: r.r - r.l, height: r.b - r.t };
      }
      const panels = Array.from(document.querySelectorAll(panelSel))
        // Filter by rendered box, not offsetParent: offsetParent is null for position:fixed elements,
        // so an offsetParent filter would silently drop fixed overlay/drawer panels. Fixed panels are covered.
        .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden")
        .map((el) => ({ name: name(el), box: box(el.getBoundingClientRect()) }));
      return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, topbar: topbar ? box(topbar.getBoundingClientRect()) : null, controls, app, panels };
    },
    [appSelector, panelSelector] as const,
  );
}

/** Overlap area of two boxes (a 1px tolerance for shared borders and subpixel rounding). */
function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) - 1;
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) - 1;
  return w > 0 && h > 0 ? w * h : 0;
}

function assertCheck(view: View, check: Check, m: Measure, size: { width: number; height: number }): void {
  switch (check) {
    case "no-sideways-scroll":
      expect(m.scrollWidth, "the document scrolls sideways").toBeLessThanOrEqual(m.clientWidth);
      break;
    case "one-row-topbar":
      expect(m.topbar, "no .ip-topbar").not.toBeNull();
      expect(m.topbar!.height, "the top bar wraps onto a second row").toBeLessThan(TOPBAR_MAX);
      break;
    case "panels-clear-app": {
      expect(m.app, "the app is not visible at all").not.toBeNull();
      if (view === "editor") expect(m.panels.length, "no side panel to check against").toBeGreaterThan(0);
      const covering = m.panels.filter((p) => overlap(m.app!, p.box) > 0).map((p) => `${p.name} ${JSON.stringify(p.box)}`);
      expect(covering, `side panels over the app ${JSON.stringify(m.app)}`).toEqual([]);
      break;
    }
    case "topbar-in-viewport": {
      expect(m.controls.length, "no top-bar controls found").toBeGreaterThan(0);
      const out = m.controls
        .filter(({ box: b }) => b.x < 0 || b.y < 0 || b.x + b.width > size.width + 0.5 || b.y + b.height > size.height + 0.5 || b.width === 0)
        .map((c) => `${c.name} ${JSON.stringify(c.box)}`);
      expect(out, "top-bar controls outside the viewport").toEqual([]);
      break;
    }
  }
}

/** Open the editor and select the New invoice button. */
async function openEditor(page: Page): Promise<void> {
  await page.goto(new URL("/?view=editor", base).toString());
  const frame = page.frameLocator(APP_FRAME);
  const target = frame.getByRole("button", { name: "New invoice" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await selectInApp(page, target, ".tsx");
  // Both panels open (the default), so there is something to cover.
  await expect(page.getByTestId("left-panel")).toBeVisible();
  await expect(page.getByTestId("right-panel")).toBeVisible();
}

/** Open the canvas home view. */
async function openCanvas(page: Page): Promise<void> {
  await page.goto(base);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(1, { timeout: 30_000 });
}

const VIEWS: Record<View, { open: (page: Page) => Promise<void>; app: string; panels: string }> = {
  editor: { open: openEditor, app: APP_FRAME, panels: ".ip-panel, .ip-rail" },
  canvas: { open: openCanvas, app: '[data-testid="canvas-space"]', panels: ".ip-panel, .ip-rail" },
};

/** Measured once per (view, size): the checks of one size share it. */
const measured = new Map<string, Measure>();

for (const view of Object.keys(VIEWS) as View[]) {
  for (const size of SIZES) {
    for (const check of CHECKS) {
      const key = `${view}@${size.width}:${check}`;
      test(`${view} ${size.width}x${size.height}: ${check}`, async ({ page }) => {
        test.setTimeout(120_000);
        const bug = KNOWN_FAILING[key];
        test.fail(!!bug, `known failure on main, tracked in ${bug}`);
        const at = `${view}@${size.width}`;
        let m = measured.get(at);
        if (!m) {
          await page.setViewportSize(size);
          await VIEWS[view].open(page);
          m = await measure(page, VIEWS[view].app, VIEWS[view].panels);
          measured.set(at, m);
        }
        assertCheck(view, check, m, size);
      });
    }
  }
}
