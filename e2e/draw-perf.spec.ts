// Draw perf budgets (#1348; master doc › E16 Draw › DR-11 "Perf budgets in CI": drawing stays at 60 fps at 2,000
// layers; PM-Specs-WF › WF-2: no long task over 50 ms). A no-repo draft whose canvas document (`inspa/canvas.json`,
// #1150) already holds 2,000 drawn layers (40 frames of 49 rectangles) opens in the editor, and the spec measures:
//   - drawPan / drawZoom: the p95 frame time of a wheel pan there and back and a ⌘ zoom out and in, with every layer on
//     screen;
//   - drawDragLongTask / drawDragFrame: the longest main-thread task, and the p95 frame time, while one layer is dragged
//     (DR-11's "drag of one layer with guides on": snapping guides are not built yet (DR-3, WF-2), so the drag has none;
//     when they land on by default, this same drag measures them);
//   - selectAll: ⌘A to the frame that shows all 2,000 selected, once the draft host has a select-all (not built yet:
//     printed as such, never faked).
// Judged as e2e/perf.spec.ts is (e2e/perf-fitness.ts: the median of three rounds against the budget as written plus the
// tolerance, and a busy machine reads "not measured", never red). Budgets: e2e/draw-perf-budgets.json.
//
// It measures only when INSPA_DRAW_PERF=1 (.github/workflows/draw-perf.yml: nightly, and on pull requests that change
// packages/editor/src/scene/), so the e2e shards never time it next to other specs. INSPA_DRAW_PERF_SLOW=<ms> adds a
// synchronous layout read per drawn layer to every frame, for the red-run check of #1348's AC2 (it must go red).
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";
import { conclude, measureMetric, type Result } from "./perf-fitness";
import { p95 } from "./perf-stats.mjs";

interface Budget {
  label: string;
  p95: number;
  slack?: number;
  enforce?: boolean;
}
const config = JSON.parse(readFileSync(join(product, "e2e", "draw-perf-budgets.json"), "utf8")) as {
  warmup: number;
  samples: number;
  layers: number;
  budgets: Record<string, Budget>;
};
const { warmup: WARMUP, samples: SAMPLES } = config;

const COLS = 8;
const ROWS = 5;
const PER_FRAME = 49; // 7 × 7 rectangles
const FRAME = { w: 300, h: 260 };
const GAP = 40;

/** 40 frames in an 8 × 5 grid, each with 49 rectangles: 2,000 layers. */
function bigScene() {
  const layers: object[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const f = `f${r}-${c}`;
      layers.push({ id: f, kind: "frame", name: `Frame ${r * COLS + c + 1}`, parent: null, box: { x: c * (FRAME.w + GAP), y: r * (FRAME.h + GAP), ...FRAME } });
      for (let i = 0; i < PER_FRAME; i++) {
        layers.push({ id: `${f}-r${i}`, kind: "rect", parent: f, box: { x: 10 + (i % 7) * 40, y: 10 + Math.floor(i / 7) * 34, w: 30, h: 24 } });
      }
    }
  }
  return { version: 1, layers };
}

const measuring = process.env.INSPA_DRAW_PERF === "1";
test.skip(!measuring, "draw perf budgets run only with INSPA_DRAW_PERF=1 (.github/workflows/draw-perf.yml)");
test.describe.configure({ retries: 0, mode: "default" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  if (!measuring) return;
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draw-perf-");
  // One app screen above the drawing (the camera pans only as far as the screens reach); at the zoom that fits the
  // whole drawing it is a snapshot tile, not a live app (SH-3's level of detail).
  seedWorkspace(app, { schemaVersion: 2, screens: [{ id: "s1", route: "/", label: "Home", viewport: "desktop", x: 0, y: -1000, w: 1280, h: 800 }] });
  const scene = bigScene();
  expect(scene.layers).toHaveLength(config.layers);
  mkdirSync(join(app, "inspa"), { recursive: true });
  writeFileSync(join(designDir(app), "inspa", "canvas.json"), `${JSON.stringify({ scene })}\n`);
  // A draft with no repo keeps its drawing in its folder (#1150): the copy sits in the projects folder, with no remote.
  const started = await startInspa(app, { INSPA_PROJECTS_DIR: dirname(app) });
  inspa = started.child;
  baseUrl = started.url;
  expect(basename(app)).toMatch(/^\.e2e-draw-perf-/);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** rAF intervals while `act` runs. */
async function frameTimes(page: Page, act: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ft = [];
    w.__ftOn = true;
    let last = 0;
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
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ftOn = false;
    return w.__ft;
  });
}

/** Start a longtask + long-animation-frame observer; `longTasksStop` returns the longest entry (0: none over 50 ms). */
const longTasksStart = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __lt?: { obs: PerformanceObserver; max: number } };
    w.__lt?.obs.disconnect();
    const state = { max: 0, obs: new PerformanceObserver((list) => list.getEntries().forEach((e) => (state.max = Math.max(state.max, e.duration)))) };
    state.obs.observe({ type: "longtask" });
    if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) state.obs.observe({ type: "long-animation-frame" });
    w.__lt = state;
  });
const longTasksStop = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __lt?: { obs: PerformanceObserver; max: number } };
    const s = w.__lt!;
    for (const e of s.obs.takeRecords()) s.max = Math.max(s.max, e.duration);
    s.obs.disconnect();
    delete w.__lt;
    return Math.round(s.max * 10) / 10;
  });
/** Two frames and an idle moment, so a gesture's last tasks are reported. */
const settle = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50)))));

const box = (page: Page, id: string) => page.locator(`[data-layer="${id}"]`).boundingBox();

test("draw perf budgets at 2,000 drawn layers (DR-11)", async ({ browser }, info) => {
  test.setTimeout(600_000);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const results: Result[] = [];
  try {
    const slow = Number(process.env.INSPA_DRAW_PERF_SLOW ?? 0);
    if (slow > 0) {
      // AC2's deliberate slowdown: every frame reads layout once per drawn layer after a style write (a forced reflow each).
      await page.addInitScript((ms: number) => {
        const tick = () => {
          const t = performance.now();
          for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-layer]"))) {
            el.style.outlineOffset = `${(t % 2) | 0}px`;
            void el.offsetWidth;
          }
          while (performance.now() - t < ms);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }, slow);
    }
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.locator("[data-layer]")).toHaveCount(config.layers, { timeout: 60_000 });

    // Put the whole drawing on screen: pan its top-left corner to the window's, then ⌘-zoom out until it fits.
    const vp = page.viewportSize()!;
    const fitted = async () => {
      const a = (await box(page, "f0-0"))!;
      const z = (await box(page, `f${ROWS - 1}-${COLS - 1}`))!;
      return { a, z, fits: a.x >= 0 && a.y >= 0 && z.x + z.width <= vp.width && z.y + z.height <= vp.height };
    };
    // On a slow machine a wheel shows some frames after it is sent: wait for the drawing to move, then to stand still.
    const place = async () => JSON.stringify([await box(page, "f0-0"), await box(page, `f${ROWS - 1}-${COLS - 1}`)]);
    const moved = async (from: string) => {
      await expect.poll(place, { message: "the wheel moves the drawing" }).not.toBe(from);
      for (let last = "", now = await place(); now !== last; ) {
        await settle(page);
        [last, now] = [now, await place()];
      }
    };
    // Centre the drawing (a plain wheel pans), then ⌘-zoom out about the window's centre until it fits.
    for (let i = 0; i < 80 && !(await fitted()).fits; i++) {
      const from = await place();
      const { a, z } = await fitted();
      const dx = (a.x + z.x + z.width) / 2 - vp.width / 2;
      const dy = (a.y + z.y + z.height) / 2 - vp.height / 2;
      await page.mouse.move(vp.width / 2, vp.height / 2);
      if (Math.abs(dx) > 40 || Math.abs(dy) > 40) {
        await page.mouse.wheel(Math.max(-400, Math.min(400, dx)), Math.max(-400, Math.min(400, dy)));
      } else {
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, 10);
        await page.keyboard.up("Control");
      }
      await moved(from);
    }
    expect((await fitted()).fits, "all 2,000 drawn layers are on screen").toBe(true);

    const centre = { x: vp.width / 2, y: vp.height / 2 };
    const pan = (dir: 1 | -1) => async () => {
      await page.mouse.move(centre.x, centre.y);
      for (let i = 0; i < 20; i++) await page.mouse.wheel(dir * 6, dir * 4);
    };
    const zoom = async () => {
      await page.mouse.move(centre.x, centre.y);
      await page.keyboard.down("Control");
      for (let i = 0; i < 16; i++) await page.mouse.wheel(0, i < 8 ? 3 : -3);
      await page.keyboard.up("Control");
    };
    // One layer dragged there and back, 24 pointer moves each way; it lands where it started, so every round drags the same.
    const drag = async () => {
      const b = (await box(page, "f2-3-r24"))!;
      const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 60, from.y + 40, { steps: 24 });
      await page.mouse.up();
      await settle(page);
      const moved = (await box(page, "f2-3-r24"))!;
      expect(Math.abs(moved.x - b.x), "the dragged layer moved").toBeGreaterThan(10);
      await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x, from.y, { steps: 24 });
      await page.mouse.up();
    };

    const metric = (key: string) => {
      const b = config.budgets[key]!;
      return { key, label: b.label, budget: b.p95, ...(b.slack ? { slack: b.slack } : {}), ...(b.enforce === false ? { enforce: false } : {}) };
    };
    const framesOf = async (gestures: (() => Promise<void>)[]) => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP; i++) for (const g of gestures) await g();
      for (let i = 0; i < SAMPLES; i++) for (const g of gestures) out.push(...(await frameTimes(page, g)));
      return { value: p95(out), samples: out.length };
    };

    results.push(await measureMetric(metric("drawPan"), () => framesOf([pan(1), pan(-1)])));
    results.push(await measureMetric(metric("drawZoom"), () => framesOf([zoom])));

    expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("longtask")), "this browser reports long tasks").toBe(true);
    // The instrument sees an 80 ms task, so a 0 below is a real "none over 50 ms".
    await longTasksStart(page);
    await page.evaluate(
      () =>
        new Promise<void>((r) =>
          setTimeout(
            () => (
              ((t) => {
                while (performance.now() - t < 80);
              })(performance.now()),
              r()
            ),
          ),
        ),
    );
    await settle(page);
    expect(await longTasksStop(page), "an 80 ms task is seen").toBeGreaterThanOrEqual(80);

    results.push(
      await measureMetric(metric("drawDragLongTask"), async () => {
        let max = 0;
        for (let i = 0; i < WARMUP; i++) await drag();
        for (let i = 0; i < SAMPLES; i++) {
          await longTasksStart(page);
          await drag();
          await settle(page);
          max = Math.max(max, await longTasksStop(page));
        }
        return { value: max, samples: SAMPLES };
      }),
    );
    results.push(await measureMetric(metric("drawDragFrame"), () => framesOf([drag])));

    // Select all: only once the draft host has one (⌘A selecting every drawn layer). Never faked.
    await page.mouse.click(vp.width - 20, vp.height - 200); // empty canvas: clears the drawn selection
    await page.keyboard.press("ControlOrMeta+a");
    await settle(page);
    const selected = await page.locator("[data-layer][data-selected]").count();
    await page.keyboard.press("Escape");
    if (selected >= config.layers - ROWS * COLS) {
      results.push(
        await measureMetric(metric("selectAll"), async () => {
          const ms: number[] = [];
          for (let i = 0; i < WARMUP + SAMPLES; i++) {
            await page.keyboard.press("Escape");
            await settle(page);
            await page.evaluate(() => {
              const w = window as unknown as { __sa?: Promise<number> };
              w.__sa = new Promise<number>((resolve) => {
                let at = -1;
                document.addEventListener("keydown", (e) => (at = e.timeStamp), { capture: true, once: true });
                const wait = () =>
                  at >= 0 && document.querySelectorAll("[data-layer][data-selected]").length > 1
                    ? resolve(performance.now() - at)
                    : requestAnimationFrame(wait);
                requestAnimationFrame(wait);
              });
            });
            await page.keyboard.press("ControlOrMeta+a");
            const t = await page.evaluate(() => (window as unknown as { __sa: Promise<number> }).__sa);
            ms.push(t);
          }
          return { value: p95(ms.slice(-SAMPLES)), samples: SAMPLES };
        }),
      );
    } else {
      console.log(`selectAll: not built yet: ⌘A selected ${selected} drawn layers, so the row is not measured (DR-3, WF-3).`);
      info.annotations.push({ type: "draw-perf", description: "selectAll not measured: the draft host has no select-all for drawn layers yet" });
    }
  } finally {
    await page.close();
  }
  await conclude("Draw perf budgets at 2,000 layers (#1348, DR-11)", results, info);
});
