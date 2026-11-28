// Playwright project `canvas-perf` (derived from this file, see e2e/projects.mjs): the preloaded canvas: 12 screens → the loading screen shows, then hides with every screen's frame live → pan and zoom (drag, Ctrl+wheel far out and back, the zoom keys, Zoom to fit) load no frame and remove none → pan/zoom frame times; starts `inspa` itself
//
// The canvas's contract since the preload (founder: "preload the damn screens"; Canvas.tsx `started`): every screen
// runs a live frame from when the canvas opens, behind a loading screen, and a frame is never unmounted, re-keyed or
// re-pointed by a pan or a zoom (each of those reloaded the app: a white screen). Screenshots only stand in under a
// frame until it has loaded. This spec holds that contract:
//   - the loading screen is shown, then goes, and by then all 12 screens have a live frame that has loaded;
//   - panning and zooming (a drag, Ctrl+wheel far out past where frames used to go away and back in, + / −, Zoom to
//     fit) cause 0 iframe loads, 0 iframes added or removed and 0 `src` changes, during the gestures and 2 s after.
// The pan and zoom frame times are held to their budget the way perf.spec.ts holds its own (#1601,
// e2e/perf-fitness.ts): the median of three rounds against the budget as written, no retry, and
// "perf not measured: machine busy" (a skip, not a pass) when a metric is over on a machine that is not fit to measure on.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, startInspa } from "./helpers";
import { conclude, measureMetric, type Result } from "./perf-fitness";

/** p95 frame time while panning or zooming 12 live screens, ms. Lenient: headless CI machines are slow; the real numbers go on the PR. */
const FRAME_BUDGET_MS = 250;
const COUNT = 12;

// No retry (#1601): a pass must be a pass of the median of the rounds, not the better of two tries.
test.describe.configure({ retries: 0 });

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let inspaLog: () => string = () => "";
/** The dev server reloading every page by itself (see the settle wait below), from the inspa log. */
const devReloads = () => inspaLog().split(/\r?\n/).filter((l) => /optimized dependencies changed|reloading/i.test(l)).join(" | ");

const ROUTES = ["/invoices", "/dashboard", "/customers", "/settings"];
const COLS = 4;
const SCREENS = Array.from({ length: COUNT }, (_, i) => ({
  id: `s${i + 1}`,
  route: ROUTES[i % ROUTES.length]!,
  viewport: "desktop",
  x: (i % COLS) * 1400,
  y: Math.floor(i / COLS) * 1000,
  w: 1280,
  h: 800,
  // A dark row: themed screens are live frames too.
  ...(Math.floor(i / COLS) === 1 ? { theme: "dark" } : {}),
}));

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-perf-");
  mkdirSync(join(tmp, ".inspa"), { recursive: true });
  writeFileSync(join(tmp, ".inspa", "workspace.json"), JSON.stringify({ schemaVersion: 1, screens: SCREENS }, null, 2));
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
  inspaLog = started.log;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface FrameStats {
  frames: number;
  avg: number;
  p95: number;
  max: number;
}

/** Record requestAnimationFrame intervals while `act` runs. */
async function frameTimes(page: Page, act: () => Promise<void>): Promise<FrameStats> {
  await page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ft = [];
    w.__ftOn = true;
    let last = performance.now();
    const tick = (t: number) => {
      w.__ft.push(t - last);
      last = t;
      if (w.__ftOn) requestAnimationFrame(tick);
    };
    requestAnimationFrame((t) => {
      last = t;
      requestAnimationFrame(tick);
    });
  });
  await act();
  const ft = await page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ftOn = false;
    return w.__ft;
  });
  const sorted = [...ft].sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    frames: ft.length,
    avg: round(ft.reduce((a, b) => a + b, 0) / Math.max(1, ft.length)),
    p95: round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
    max: round(sorted.at(-1) ?? 0),
  };
}

interface FrameChurn {
  loads: number;
  added: number;
  removed: number;
  srcChanges: number;
  which: string[];
}

/**
 * Installed before the page loads: counts, while `__churn.on`, every `load` of a screen's frame, every frame added or
 * removed and every `src` change. The hidden frames that read a page (`.ip-canvas-scan`) come and go by themselves
 * and are not the canvas's screens.
 */
function watchFrames() {
  if (window.top !== window) return;
  const c = { on: false, loads: 0, added: 0, removed: 0, srcChanges: 0, which: [] as string[], sawLoading: false };
  (window as unknown as { __churn: typeof c }).__churn = c;
  const screenFrame = (f: Element) => f.tagName === "IFRAME" && !f.classList.contains("ip-canvas-scan");
  const watched = new WeakSet<Element>();
  const watch = () => {
    for (const f of Array.from(document.querySelectorAll("iframe"))) {
      if (watched.has(f) || !screenFrame(f)) continue;
      watched.add(f);
      f.addEventListener("load", () => {
        if (!c.on) return;
        c.loads++;
        c.which.push(`load "${f.title}"`);
      });
    }
  };
  const count = (nodes: NodeList, key: "added" | "removed") => {
    for (const n of Array.from(nodes)) {
      if (!(n instanceof Element)) continue;
      const all = [...(n.tagName === "IFRAME" ? [n] : []), ...Array.from(n.querySelectorAll("iframe"))].filter(screenFrame);
      if (!c.on) continue;
      c[key] += all.length;
      for (const f of all) c.which.push(`${key} "${f.getAttribute("title")}"`);
    }
  };
  new MutationObserver((recs) => {
    watch();
    if (document.querySelector('[data-testid="canvas-loading"]')) c.sawLoading = true;
    for (const r of recs) {
      if (r.type === "attributes" && r.target instanceof HTMLIFrameElement && screenFrame(r.target) && c.on) {
        c.srcChanges++;
        c.which.push(`src "${r.target.title}"`);
      }
      count(r.addedNodes, "added");
      count(r.removedNodes, "removed");
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
}

const churnOn = (page: Page) =>
  page.evaluate(() => Object.assign((window as unknown as { __churn: FrameChurn & { on: boolean } }).__churn, { on: true, loads: 0, added: 0, removed: 0, srcChanges: 0, which: [] }));
const churnOff = (page: Page) =>
  page.evaluate(() => {
    const c = (window as unknown as { __churn: FrameChurn & { on: boolean } }).__churn;
    c.on = false;
    return { loads: c.loads, added: c.added, removed: c.removed, srcChanges: c.srcChanges, which: [...c.which] };
  });

/** Ctrl+wheel (a trackpad pinch) on the canvas, dispatched at a trackpad's cadence. */
const pinch = (page: Page, dy: number, n: number) =>
  page.evaluate(
    async ([d, k]) => {
      const el = document.querySelector('[data-testid="canvas-layer"]')!.parentElement!;
      const r = el.getBoundingClientRect();
      for (let i = 0; i < k; i++) {
        el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, deltaY: d, ctrlKey: true }));
        await new Promise((res) => setTimeout(res, 16));
      }
    },
    [dy, n] as const,
  );

const zoomOf = async (page: Page) => parseInt((await page.getByTestId("canvas-zoom").textContent()) ?? "0", 10);

test("the canvas preloads every screen behind a loading screen, and pan/zoom never loads a frame", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(watchFrames);
  const started = Date.now();
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(COUNT);

  // The loading screen was shown, and goes once every screen's frame has loaded.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __churn: { sawLoading: boolean } }).__churn.sawLoading), { timeout: 30_000 }).toBe(true);
  await expect(page.getByTestId("canvas-loading")).toHaveCount(0, { timeout: 120_000 });
  const loadedMs = Date.now() - started;
  const frames = page.locator("iframe.ip-screen-frame");
  await expect(frames).toHaveCount(COUNT);
  await expect(page.locator("iframe.ip-screen-frame[data-loading]")).toHaveCount(0, { timeout: 30_000 });
  // Each one runs the app (not a screenshot): its document has the app's content.
  for (let i = 0; i < COUNT; i++) await expect(frames.nth(i).contentFrame().locator("body *").first()).toBeAttached({ timeout: 30_000 });
  // A fresh copy's dev server optimises the dependencies it meets for the first time and then reloads every page by
  // itself ("optimized dependencies changed"): not the canvas. Wait until no frame has loaded for 4 s first.
  await churnOn(page);
  let quiet = 0;
  for (let waited = 0; waited < 90_000 && quiet < 4; waited += 1000) {
    await page.waitForTimeout(1000);
    const { loads } = await churnOff(page);
    quiet = loads ? 0 : quiet + 1;
    await churnOn(page);
  }
  await churnOff(page);
  await expect(frames).toHaveCount(COUNT);

  const space = page.getByTestId("canvas-space");
  const box = (await space.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // Pan and zoom every way the canvas moves; not one frame loads, goes or changes its page.
  await churnOn(page);
  // A drag pan on empty canvas.
  await page.mouse.move(box.x + box.width - 40, box.y + box.height - 40);
  await page.mouse.down();
  for (let i = 0; i < 40; i++) await page.mouse.move(box.x + box.width - 40 - i * 10, box.y + box.height - 40 - i * 5);
  await page.mouse.up();
  // Far out (screens a few percent big: where frames used to give way to screenshots) and back in.
  const zoomBefore = await zoomOf(page);
  await pinch(page, 12, 40);
  await page.waitForTimeout(400);
  const zoomedOut = await zoomOf(page);
  expect(zoomedOut).toBeLessThan(Math.min(20, zoomBefore));
  await pinch(page, -12, 40);
  await page.waitForTimeout(400);
  // The zoom keys and Zoom to fit.
  await space.focus();
  for (const key of ["-", "-", "+", "+", "+"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
  await page.waitForTimeout(2000);
  const churn = await churnOff(page);
  expect(churn, `frames churned during pan/zoom: ${churn.which.join(", ")}; dev server: ${devReloads()}`).toEqual({ loads: 0, added: 0, removed: 0, srcChanges: 0, which: [] });
  await expect(frames).toHaveCount(COUNT);

  // Pan (drag empty space) and zoom (Ctrl+wheel) frame times with 12 live screens.
  // Each is a budgeted metric: rounds of the same gesture, judged by the median; the last round's numbers are reported.
  const results: Result[] = [];
  const budgeted = async (key: string, label: string, act: () => Promise<void>): Promise<FrameStats> => {
    let stats!: FrameStats;
    results.push(
      await measureMetric({ key, label, budget: FRAME_BUDGET_MS }, async () => {
        stats = await frameTimes(page, act);
        return { value: stats.p95, samples: stats.frames };
      }),
    );
    return stats;
  };
  await churnOn(page);
  const pan = await budgeted("pan", `Pan with ${COUNT} live screens (p95 frame time)`, async () => {
    await page.mouse.move(box.x + box.width - 40, box.y + box.height - 40);
    await page.mouse.down();
    for (let i = 0; i < 60; i++) await page.mouse.move(box.x + box.width - 40 - i * 8, box.y + box.height - 40 - i * 4);
    await page.mouse.up();
  });
  const zoom = await budgeted("zoom", `Zoom with ${COUNT} live screens (p95 frame time)`, async () => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, i < 15 ? 4 : -4);
    await page.keyboard.up("Control");
  });
  await page.waitForTimeout(1000);
  const churnTimed = await churnOff(page);
  expect(churnTimed.loads + churnTimed.added + churnTimed.removed + churnTimed.srcChanges, `${churnTimed.which.join(", ")}; dev server: ${devReloads()}`).toBe(0);

  const numbers = { screens: COUNT, loadedMs, zoomBefore, zoomedOut, churn, pan, zoom };
  console.log(`canvas-perf: ${JSON.stringify(numbers)}`);
  await test.info().attach("canvas-perf.json", { body: JSON.stringify(numbers, null, 2), contentType: "application/json" });
  await conclude("canvas-perf budgets:", results, test.info());
});
