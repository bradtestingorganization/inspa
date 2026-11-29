// Speed budgets (#742): hover highlight, select → Inspector filled, Inspector change → preview,
// ⌘K → palette and canvas pan/zoom frame time, measured with performance marks the UI and the
// overlay leave (packages/ui/src/perf.ts, overlay/client.ts) and checked against
// e2e/perf-budgets.json. Next to them (#1372): the overhead Inspa adds around the agent on an
// edit, from each fake-agent edit's recorded timing. And (#126) the same pan/zoom on a canvas of 40 screens, and the
// time from starting `inspa` next to a dev server that is already running to the canvas showing the app. And (#125) a
// direct edit written to the file (Apply styles → on disk) and the first sign
// an agent is working (prompt sent → run strip on screen). And (#416, master doc › E14-System › SY-6, E03-Canvas › Done
// when) any click to a visible change, the longest main-thread task during hover, drag and camera moves (E03's
// frame-timing check), and the daemon's start; and the same pan/zoom and long tasks on the new editor's canvas of 40
// frames with 8 live (SY-6, SH-3 level of detail), and the first frame after opening Ledgerly there (SY-6, SH-6). And
// (#724, SY-6, PP-1) a teammate's cursor end to end: two editors through the presence relay and an in-repo fake of
// Cloud's room (e2e/fake-presence-room.ts), so it measures inspa's side, not Cloud's network. Each metric gets warm-up runs that are thrown away, then `samples`
// measured runs; the p95 must be at or under the budget (+ slack). Over budget, the test fails with
// a table of measured vs budget (also attached to the report and printed). Marks in the app frame and
// in the Inspa page have different time origins, so durations across the two use epoch times (timeOrigin + t).
//
// The machine that runs this is often busy, and a busy machine is not a slow product (#1601,
// e2e/perf-fitness.ts). A budget is never scaled: each metric is measured in rounds and the MEDIAN of
// three rounds' p95 is held to the budget as written, with no retry of the test. An over-budget metric
// fails the test only when the machine was fit to measure on (load average per core and a fixed CPU
// benchmark in a Node worker, read outside the page before, between and after the rounds); on a busy
// machine the run says "perf not measured: machine busy" and the test is skipped, not passed.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, type Frame, type Locator, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import { APP_FRAME, expectInApp, isWindows, killTree, makeDemoCopy, product, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";
import { startFakePresenceRoom } from "./fake-presence-room";
import { attributed, attributionLine, type LongTaskEntry } from "./long-task-attribution.mjs";
import { conclude, config as rules, measureMetric, type Result } from "./perf-fitness";
import { median, p95 } from "./perf-stats.mjs";

interface Budget {
  label: string;
  p95: number;
  slack?: number;
  /** false: reported in the table, doesn't fail the run (a known gap with a follow-up ticket). */
  enforce?: boolean;
  /** Not ms: what the numbers count (`hoverFrames`: animation frames). */
  unit?: string;
}
const config = JSON.parse(readFileSync(join(product, "e2e", "perf-budgets.json"), "utf8")) as {
  warmup: number;
  samples: number;
  budgets: Record<string, Budget>;
};
const { warmup: WARMUP, samples: SAMPLES } = config;
/** `frame40` (#126): the canvas holds this many screens of the demo while it pans and zooms. */
const MANY_SCREENS = 40;
/** `devToCanvas` (#126): each sample is a whole start of `inspa`, so there are few of them and their median is judged. */
const DEV_WARMUP = 1;
const DEV_STARTS = 5;

// No retry (#1601): a pass must be a pass of the median of the rounds, not the better of two tries.
test.describe.configure({ retries: 0 });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-perf-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Doc = Page | Frame;

/** Epoch times (timeOrigin + startTime) of every mark or measure named `name` in a document. */
const marks = (doc: Doc, name: string) => doc.evaluate((n) => performance.getEntriesByName(n).map((e) => performance.timeOrigin + e.startTime), name);
/** Durations of every measure named `name` in a document. */
const durations = (doc: Doc, name: string) => doc.evaluate((n) => performance.getEntriesByName(n).map((e) => e.duration), name);
const clear = (doc: Doc) =>
  doc.evaluate(() => {
    performance.clearMarks();
    performance.clearMeasures();
  });

/**
 * Wait for a new entry named `name` in `doc` (past the first `n`, at or after epoch time `after`);
 * return the epoch time of the FIRST such entry (#794). The poll only checks every 100+ ms, so
 * taking the newest instead picked up later re-renders (e.g. the Inspector re-marking once the
 * component's usage count arrives) and read them as the time the first one took.
 */
async function nextMark(doc: Doc, name: string, n: number, after = -Infinity): Promise<number> {
  let first: number | undefined;
  await expect.poll(async () => (first = (await marks(doc, name)).slice(n).find((t) => t >= after)) !== undefined, { timeout: 10_000 }).toBe(true);
  return first!;
}

/** rAF intervals on `page` while `act` runs (same method as canvas-perf.spec.ts). */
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
  return page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ftOn = false;
    return w.__ft;
  });
}

/**
 * The canvas pan/zoom gesture the `frame` metrics time (#742, #126): a warm-up drag pan and Ctrl+wheel zoom, then
 * the rAF intervals of one more of each. The canvas must be open on `page`.
 */
async function panZoomFrames(page: Page): Promise<number[]> {
  const box = (await page.getByTestId("canvas-space").boundingBox())!;
  const pan = () =>
    frameTimes(page, async () => {
      await page.mouse.move(box.x + box.width - 40, box.y + box.height - 40);
      await page.mouse.down();
      for (let i = 0; i < 40; i++) await page.mouse.move(box.x + box.width - 40 - i * 6, box.y + box.height - 40 - i * 3);
      await page.mouse.up();
    });
  const zoom = () =>
    frameTimes(page, async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down("Control");
      for (let i = 0; i < 20; i++) await page.mouse.wheel(0, i < 10 ? 4 : -4);
      await page.keyboard.up("Control");
    });
  await pan(); // warm-up
  await zoom();
  return [...(await pan()), ...(await zoom())];
}

/**
 * The developer's own dev server (#126): the demo copy's `npm run dev`, started before `inspa` and in its own
 * process group, so `inspa` attaches to it (zero config) and stopping `inspa` leaves it running (inspa-exit.spec.ts).
 * Resolves once Vite prints its local address.
 */
function startDevServer(cwd: string): Promise<ChildProcess> {
  const dev = spawn("npm", ["run", "dev"], {
    cwd,
    env: { ...process.env, BROWSER: "none", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    shell: isWindows,
    windowsHide: true,
  });
  let out = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the dev server did not start in 90s:\n${out}`)), 90_000);
    const onData = (buf: Buffer) => {
      out += buf.toString();
      // eslint-disable-next-line no-control-regex
      if (/Local:\s+http/.test(out.replace(/\u001b\[[0-9;]*m/g, ""))) {
        clearTimeout(timer);
        resolve(dev);
      }
    };
    dev.stdout!.on("data", onData);
    dev.stderr!.on("data", onData);
    dev.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the dev server exited (code ${code}):\n${out}`));
    });
  });
}

/** Stop the dev server and its whole group (npm → vite). */
async function stopDevServer(dev: ChildProcess): Promise<void> {
  await killTree(dev);
  if (isWindows || dev.pid === undefined) return;
  try {
    process.kill(-dev.pid, "SIGKILL");
  } catch {
    /* gone */
  }
}

/**
 * Installed before the canvas loads (#126): the epoch time of the first `inspa:ready` posted by a canvas screen's
 * frame (the app has loaded in that screen, with the overlay in it), as `window.__screenReadyAt`. The hidden frames
 * that read a page (`.ip-canvas-scan`) post it too and are not a screen.
 */
function screenReady() {
  if (window.top !== window) return;
  window.addEventListener("message", (e: MessageEvent) => {
    const w = window as unknown as { __screenReadyAt?: number };
    if (w.__screenReadyAt !== undefined || (e.data as { type?: string } | null)?.type !== "inspa:ready") return;
    const screens = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.ip-screen-frame"));
    if (screens.some((f) => f.contentWindow === e.source)) w.__screenReadyAt = Date.now();
  });
}

/**
 * `firstFrame` (#416, SY-6 "first frame after opening Ledgerly: 1.5 s"; E03-Canvas › SH-6), installed before the new
 * editor loads: in the page's own clock (0 = the tab's navigation start), when the first live frame's iframe was put in
 * (`live`), when a frame skeleton first showed (`skeleton`), whether any snapshot tile showed (`snapshot`), and the
 * animation frame after the first live app loaded (`shown`: its 120 ms crossfade starts in that frame).
 * `tick` is when the probe's own `skeletonMs` timer, started with `live`, actually ran: the page's main thread was free
 * to run the editor's skeleton timer from then on. The demo's iframe is same-origin, so it loads on that same thread,
 * and on a busy runner the timer can wait until the load event: then the skeleton and `data-loaded` land in one commit
 * (equal timestamps, #322) and nobody could have seen a skeleton, whatever the editor does.
 */
function firstFrameProbe(skeletonMs: number) {
  if (window.top !== window) return;
  const f: { live?: number; tick?: number; skeleton?: number; snapshot?: boolean; loaded?: number; shown?: number } = {};
  (window as unknown as { __ff: typeof f }).__ff = f;
  const look = () => {
    if (f.live === undefined && document.querySelector("iframe.ed-app")) {
      f.live = performance.now();
      setTimeout(() => (f.tick = performance.now()), skeletonMs);
    }
    if (f.skeleton === undefined && document.querySelector('[data-testid="editor-frame-skeleton"]')) f.skeleton = performance.now();
    if (!f.snapshot && document.querySelector('[data-testid="editor-snapshot"]')) f.snapshot = true;
    if (f.loaded === undefined && document.querySelector("iframe.ed-app[data-loaded]")) {
      f.loaded = performance.now();
      requestAnimationFrame(() => {
        f.shown = performance.now();
        obs.disconnect();
      });
    }
  };
  const obs = new MutationObserver(look);
  obs.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-loaded"] });
}
/**
 * SH-6's skeleton, checked on each open: a frame still loading this long after the page's thread was free to run a
 * 300 ms timer (the probe's `tick`) showed one. The margin covers the editor's timer starting a little after the probe's.
 */
const SKELETON_MS = 300;
const SKELETON_MARGIN = 200;

/** Per document and gesture, the longest entries over 50 ms `longTasksStart`'s observer keeps as records. */
const LONG_TASKS_KEPT = 6;
/**
 * `longTask` (#416, SY-6 "no main-thread task during hover, drag or camera < 50 ms"): start a `longtask`
 * PerformanceObserver in `doc`. The browser reports only tasks over 50 ms, so what it collects is the long tasks.
 * Where the browser has it, the same observer also takes `long-animation-frame` entries (frames over 50 ms, counting
 * the style, layout and paint a `longtask` leaves out; QA's note on #437), and the reading is the longest of both.
 */
const longTasksStart = (doc: Doc) =>
  doc.evaluate((keep) => {
    type Rec = Record<string, unknown> & { duration: number };
    const w = window as unknown as { __lt?: { obs: PerformanceObserver; max: number; take: (e: PerformanceEntry) => void; kept: Rec[] } };
    w.__lt?.obs.disconnect();
    // Each entry over 50 ms is also kept as a plain record (the `keep` longest), so the reading can name its script
    // (#416): a live PerformanceEntry does not come back through evaluate with its fields.
    const rec = (e: PerformanceEntry): Rec => {
      const x = e as PerformanceEntry & Record<string, unknown>;
      const base = { entryType: e.entryType, href: location.href, startTime: e.startTime, duration: e.duration };
      if (e.entryType === "long-animation-frame") {
        const scripts = ((x.scripts as Array<Record<string, unknown>> | undefined) ?? []).map((s) => ({
          invoker: String(s.invoker ?? ""),
          invokerType: String(s.invokerType ?? ""),
          sourceURL: String(s.sourceURL ?? ""),
          sourceFunctionName: String(s.sourceFunctionName ?? ""),
          sourceCharPosition: Number(s.sourceCharPosition ?? -1),
          duration: Number(s.duration ?? 0),
          forcedStyleAndLayoutDuration: Number(s.forcedStyleAndLayoutDuration ?? 0),
        }));
        return {
          ...base,
          blockingDuration: Number(x.blockingDuration ?? 0),
          renderStart: Number(x.renderStart ?? 0),
          styleAndLayoutStart: Number(x.styleAndLayoutStart ?? 0),
          scripts,
        };
      }
      const a = (x.attribution as Array<Record<string, unknown>> | undefined)?.[0];
      return a ? { ...base, container: { type: String(a.containerType ?? ""), src: String(a.containerSrc ?? ""), name: String(a.containerName ?? "") } } : base;
    };
    const state = {
      max: 0,
      kept: [] as Rec[],
      take: (e: PerformanceEntry) => {
        state.max = Math.max(state.max, e.duration);
        if (e.duration <= 50) return;
        state.kept.push(rec(e));
        state.kept.sort((p, q) => q.duration - p.duration);
        state.kept.length = Math.min(state.kept.length, keep);
      },
      obs: new PerformanceObserver((list) => {
        for (const e of list.getEntries()) state.take(e);
      }),
    };
    state.obs.observe({ type: "longtask" });
    if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) state.obs.observe({ type: "long-animation-frame" });
    w.__lt = state;
  }, LONG_TASKS_KEPT);
/**
 * The records of the long tasks `longTasksStop` collected since `metric` began the round (#416): `metric` picks the
 * one the round's reading came from, so the perf log names the script that ran in it.
 */
const longTaskRecords: LongTaskEntry[] = [];
/**
 * Stop `doc`'s observer and return the longest task it saw, ms (0: none over 50 ms). `takeRecords` reads the entries
 * the observer has not delivered yet (delivery is low priority and can lag the task). Its records go to
 * `longTaskRecords`.
 */
const longTasksStop = async (doc: Doc) => {
  const { max, kept } = await doc.evaluate(() => {
    const w = window as unknown as { __lt?: { obs: PerformanceObserver; max: number; take: (e: PerformanceEntry) => void; kept: unknown[] } };
    const state = w.__lt;
    if (!state) throw new Error("no long-task observer in this document");
    for (const e of state.obs.takeRecords()) state.take(e);
    state.obs.disconnect();
    delete w.__lt;
    return { max: state.max, kept: state.kept };
  });
  longTaskRecords.push(...(kept as LongTaskEntry[]));
  return max;
};
/**
 * `hoverFrames` (#416, SY-6 "hover outline follows the pointer: 1 frame"): in the app frame, count animation frames
 * from each pointer event to the frame whose callback places the hover outline. The overlay places it in a rAF
 * callback and makes its `inspa:hover` measure there right after (packages/overlay/src/client.ts, render), so a
 * wrapper on `performance.measure` (which calls through: `hover` still reads its measures) marks the frame. The
 * counting loop registers its next callback a frame ahead, so in every frame it runs before the overlay's: 1 is the
 * first frame after the event, 2 one frame late. Undone by `hoverFramesStop`, so the steps after see a plain page.
 */
const hoverFramesStart = (frame: Frame) =>
  frame.evaluate(() => {
    const w = window as unknown as { __hf?: { on: boolean; lags: number[]; onMove: () => void } };
    if (w.__hf) throw new Error("hoverFrames is already counting in this document");
    const original = performance.measure;
    const s = { n: 0, on: true, at: undefined as number | undefined, lags: [] as number[], onMove: () => {} };
    const tick = () => {
      s.n++;
      if (s.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    s.onMove = () => {
      if (s.at === undefined) s.at = s.n;
    };
    window.addEventListener("pointermove", s.onMove, { capture: true });
    performance.measure = function (this: Performance, ...args: Parameters<Performance["measure"]>) {
      const entry = original.apply(this, args);
      if (args[0] === "inspa:hover" && s.at !== undefined) {
        s.lags.push(s.n - s.at);
        s.at = undefined;
      }
      return entry;
    } as Performance["measure"];
    w.__hf = s;
  });
/** How many lags `hoverFramesStart` has counted so far. */
const hoverLags = (frame: Frame) => frame.evaluate(() => (window as unknown as { __hf?: { lags: number[] } }).__hf?.lags.length ?? 0);
/** Stop counting, put `performance.measure` back and return every lag, in frames. */
const hoverFramesStop = (frame: Frame) =>
  frame.evaluate(() => {
    const w = window as unknown as { __hf?: { on: boolean; lags: number[]; onMove: () => void } };
    const s = w.__hf;
    if (!s) return [];
    s.on = false;
    window.removeEventListener("pointermove", s.onMove, { capture: true });
    // The wrapper is an own property of this document's `performance`: deleting it uncovers Performance.prototype's.
    delete (performance as { measure?: unknown }).measure;
    delete w.__hf;
    return s.lags;
  });

/**
 * `hoverV2` and `hoverFramesV2` (#416, SY-6 "hover outline follows the pointer: 1 frame", on the new editor): the new
 * editor (`?editor=2`) draws the hover outline in its own layer in the editor's page (`editor-hover`, placed in a rAF
 * callback, packages/editor/src/overlay/OverlayLayer.tsx), with no performance mark. So a MutationObserver on that node
 * takes the time and the animation frame its attributes change in, from the first pointermove since the last change:
 * `ms` is the move's event time to then, `frames` counts frames as `hoverFramesStart` does (its counting loop runs
 * first in every frame, so 1 is the frame after the move). Undone by `hoverV2Stop`.
 */
const hoverV2Start = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __hv?: unknown };
    if (w.__hv) throw new Error("the new editor's hover is already being timed");
    const node = document.querySelector('[data-testid="editor-hover"]');
    if (!node) throw new Error("no editor-hover node");
    const s = { n: 0, on: true, at: undefined as undefined | { t: number; n: number }, ms: [] as number[], frames: [] as number[] };
    const tick = () => {
      s.n++;
      if (s.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const onMove = (e: PointerEvent) => {
      if (s.at === undefined) s.at = { t: e.timeStamp, n: s.n };
    };
    window.addEventListener("pointermove", onMove, { capture: true });
    const obs = new MutationObserver(() => {
      if (s.at === undefined) return;
      s.ms.push(performance.now() - s.at.t);
      s.frames.push(s.n - s.at.n);
      s.at = undefined;
    });
    obs.observe(node, { attributes: true });
    const stop = () => {
      window.removeEventListener("pointermove", onMove, { capture: true });
      obs.disconnect();
      s.on = false;
    };
    w.__hv = { s, stop };
  });
/** How many outline moves `hoverV2Start` has timed so far. */
const hoverV2Count = (page: Page) => page.evaluate(() => (window as unknown as { __hv?: { s: { ms: number[] } } }).__hv?.s.ms.length ?? 0);
/** Stop timing and return each move's ms and frames. */
const hoverV2Stop = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __hv?: { s: { ms: number[]; frames: number[] }; stop: () => void } };
    const h = w.__hv;
    if (!h) return { ms: [] as number[], frames: [] as number[] };
    h.stop();
    delete w.__hv;
    return { ms: h.s.ms, frames: h.s.frames };
  });

/**
 * `frame40x8` and `longTask40x8` (#416, SY-6 "pan and zoom, 40 frames, 8 live: 60 fps"; E03-Canvas › Done when): the
 * new editor (@inspa/editor, `?editor=2`) keeps at most this many frames live (SH-3, packages/editor/src/lod.ts
 * MAX_LIVE) from 40% zoom up (LIVE_FROM); the rest are snapshot tiles.
 */
const LIVE_FRAMES = 8;
const LIVE_FROM = 0.4;
/** The new editor's camera zoom, from its world layer's transform (matrix(zoom, 0, 0, zoom, x, y)). */
const zoomOf = (page: Page) => page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
const worldTransform = (page: Page) => page.getByTestId("editor-world").evaluate((el) => getComputedStyle(el).transform);
/** ⌘/Ctrl + wheel about the window's centre until the new editor's zoom is in [lo, hi] (as editor-lod.spec.ts does). */
async function zoomInto(page: Page, lo: number, hi: number): Promise<number> {
  const target = (lo + hi) / 2;
  const vp = page.viewportSize()!;
  await page.mouse.move(vp.width / 2, vp.height / 2);
  for (let i = 0; i < 40; i++) {
    const z = await zoomOf(page);
    if (z >= lo && z <= hi) return z;
    // The canvas zooms by exp(-deltaY / 100) per event, and takes at most 50 a time.
    const dy = Math.max(-50, Math.min(50, Math.log(z / target) * 100));
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, dy);
    await page.keyboard.up("Control");
    await expect.poll(() => zoomOf(page)).not.toBe(z);
  }
  throw new Error(`could not reach a zoom in [${lo}, ${hi}]: at ${await zoomOf(page)}`);
}
/**
 * The new editor's camera gestures, about the window's centre: a two-finger-scroll pan (the plain wheel pans in
 * @inspa/editor; a left drag on a frame would select it, not pan) of 600 × 360 px there and back, and a ⌘ zoom out and
 * back in. Ten zoom steps of 4 are a factor of exp(-0.4) ≈ 0.67, so from about 70% the zoom stays above 40% and the
 * frames in reach stay live throughout. The pan moves frames into and out of reach, so some go live mid-gesture.
 */
function cameraGestures(page: Page) {
  const vp = page.viewportSize()!;
  const pan = (dir: 1 | -1) => async () => {
    await page.mouse.move(vp.width / 2, vp.height / 2);
    const before = await worldTransform(page);
    for (let i = 0; i < 30; i++) await page.mouse.wheel(dir * 20, dir * 12);
    // The wheel really moved the camera (a gesture that changes nothing would time an idle canvas).
    await expect.poll(() => worldTransform(page)).not.toBe(before);
  };
  const zoom = async () => {
    await page.mouse.move(vp.width / 2, vp.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, i < 10 ? 4 : -4);
    await page.keyboard.up("Control");
  };
  return { there: pan(1), back: pan(-1), zoom };
}
/** Still the canvas the 40x8 metrics are about: at 40% or more, with no more than 8 frames live. */
async function expectLiveCanvas(page: Page) {
  expect(await zoomOf(page), "the zoom stayed in the live tier").toBeGreaterThanOrEqual(LIVE_FROM);
  expect(await page.locator("iframe.ed-app").count(), "the live-frame budget held").toBeLessThanOrEqual(LIVE_FRAMES);
}

/** `longTask`'s statistic: the longest of all its gestures' longest tasks (0 for none). */
const longestOf = (values: number[]) => Math.max(0, ...values);
/** Let the last task of a gesture end (and its long-task entry be made): the next frame, then 50 ms. */
const settle = (doc: Doc) => doc.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 50))));

/**
 * `click` (#416, SY-6 "any click to a visible change 100 ms"): arm the next click in the page. `sel` matching
 * (`present`) or not is the visible change the click makes; it must not hold yet. The start is the pointerdown's
 * event time (some clicks act on pointerdown: a screen selects on it), the end is the next animation frame after the
 * change is in the DOM (the frame that paints it, like perfMarkNextFrame). Both in the page's own clock. `on` is the
 * event that starts it: `composerSuggest` arms a key the same way (`keydown`).
 */
const armVisibleClick = (page: Page, sel: string, present: boolean, on: "pointerdown" | "keydown" = "pointerdown") =>
  page.evaluate(
    ({ sel, present, on }) => {
      const w = window as unknown as { __click?: { down?: number; shown?: number }; __clickObs?: MutationObserver };
      w.__clickObs?.disconnect();
      const done = () => (document.querySelector(sel) !== null) === present;
      if (done()) throw new Error(`before the click, ${sel} is already ${present ? "there" : "gone"}`);
      const c: { down?: number; shown?: number } = {};
      w.__click = c;
      window.addEventListener(on, (e) => (c.down = e.timeStamp), { capture: true, once: true });
      const obs = new MutationObserver(() => {
        if (c.down === undefined || c.shown !== undefined || !done()) return;
        obs.disconnect();
        c.shown = 0;
        requestAnimationFrame(() => (c.shown = performance.now()));
      });
      w.__clickObs = obs;
      obs.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    },
    { sel, present, on },
  );
/** pointerdown (or the armed key) → painted, ms, of the click `armVisibleClick` armed. */
async function visibleClickMs(page: Page, what: string): Promise<number> {
  let ms = 0;
  let seen = "";
  await expect
    .poll(
      async () => {
        const c = await page.evaluate(() => (window as unknown as { __click?: { down?: number; shown?: number } }).__click);
        seen = JSON.stringify(c);
        if (!c?.down || !c.shown) return false;
        ms = c.shown - c.down;
        return true;
      },
      { timeout: 10_000, intervals: [5], message: `the click (${what}) made its visible change` },
    )
    .toBe(true)
    .catch((e: Error) => {
      throw new Error(`${e.message}\nclick ${what}: ${seen}`);
    });
  return ms;
}

async function centre(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test("hover, select, Inspector preview, ⌘K and canvas pan/zoom stay within the speed budgets", async ({ browser, page }) => {
  // Up to `rounds` rounds of every metric.
  test.setTimeout(300_000 * rules.rounds);
  await page.setViewportSize({ width: 1440, height: 900 });
  const results: Result[] = [];
  /**
   * Measure the budget `key`: rounds of `sample`, each one's p95 (or `stat`: devToCanvas has too few samples for a
   * p95 and takes their median); the median of the rounds is judged.
   */
  const metric = async (key: string, sample: () => Promise<number[]>, stat: (values: number[]) => number = p95) => {
    const b = config.budgets[key]!;
    results.push(
      await measureMetric({ key, label: b.label, budget: b.p95, slack: b.slack, enforce: b.enforce, unit: b.unit }, async () => {
        longTaskRecords.length = 0;
        const values = await sample();
        const value = stat(values);
        // A long-task row's round over 50 ms: which entry it read, and the script that ran in it (#416).
        const a = attributed(longTaskRecords, value);
        longTaskRecords.length = 0;
        return { value, samples: values.length, ...(a ? { detail: { line: attributionLine(a), data: a } } : {}) };
      }),
    );
  };
  const frameLocator = page.frameLocator(APP_FRAME);
  const newInvoice = frameLocator.getByRole("button", { name: "New invoice" }).first();
  const exportBtn = frameLocator.getByRole("button", { name: "Export" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });

  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(newInvoice).toBeVisible({ timeout: 30_000 }));
  const appFrame = (await page.locator(APP_FRAME).elementHandle())!;
  const frame = (await appFrame.contentFrame())!;

  await test.step("hover highlight", async () => {
    const a = await centre(newInvoice);
    const b = await centre(exportBtn);
    // Counted across rounds (#4) and across `hover` and `hoverFrames`: WARMUP + SAMPLES is odd, so a per-round `i`
    // would start round 2 on the target round 1 ended on. That move goes nowhere, no hover is measured, and the poll
    // times out.
    let moves = 0;
    await metric("hover", async () => {
      await clear(frame);
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const before = (await durations(frame, "inspa:hover")).length;
        const to = moves++ % 2 ? b : a;
        await page.mouse.move(to.x, to.y);
        await expect.poll(async () => (await durations(frame, "inspa:hover")).length, { timeout: 5_000 }).toBeGreaterThan(before);
      }
      return (await durations(frame, "inspa:hover")).slice(-SAMPLES);
    });
    // The same moves, counted in animation frames (#416, SY-6 "1 frame"). Enforced since main's perf runs gave it a
    // baseline (#416, part 5).
    await metric("hoverFrames", async () => {
      await hoverFramesStart(frame);
      try {
        for (let i = 0; i < WARMUP + SAMPLES; i++) {
          const before = await hoverLags(frame);
          const to = moves++ % 2 ? b : a;
          await page.mouse.move(to.x, to.y);
          await expect.poll(() => hoverLags(frame), { timeout: 5_000 }).toBeGreaterThan(before);
        }
      } catch (e) {
        await hoverFramesStop(frame);
        throw e;
      }
      return (await hoverFramesStop(frame)).slice(-SAMPLES);
    });
  });

  await test.step("select → Inspector filled", async () => {
    await selectInApp(page, newInvoice, "InvoicesPage.tsx");
    await page.getByRole("tab", { name: "Design" }).click();
    await expect(panel.getByRole("textbox", { name: "Margin", exact: true })).toBeVisible({ timeout: 15_000 });
    await metric("select", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const target = i % 2 ? newInvoice : exportBtn;
        const nSel = (await marks(frame, "inspa:select")).length;
        const nFill = (await marks(page, "inspa:inspector-filled")).length;
        await target.click();
        const start = await nextMark(frame, "inspa:select", nSel);
        const end = await nextMark(page, "inspa:inspector-filled", nFill, start);
        out.push(end - start);
        // Let this selection's late re-renders (usage count, colours) land before the next click, so
        // none of them is taken for the next selection's "filled" (#794).
        await page.waitForTimeout(250);
      }
      return out.slice(-SAMPLES);
    });
  });

  await test.step("Inspector change → preview updated", async () => {
    // The select step left Export selected (the chip lives on the Prompt tab; we're on the Inspector).
    await newInvoice.click();
    const margin = panel.getByRole("textbox", { name: "Margin", exact: true });
    await expect(margin).toBeVisible({ timeout: 15_000 });
    await metric("preview", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const nChange = (await marks(page, "inspa:inspector-change")).length;
        const nPreview = (await marks(frame, "inspa:preview-applied")).length;
        await margin.fill(`${(i % 4) + 1}px`);
        await margin.press("Enter");
        const start = await nextMark(page, "inspa:inspector-change", nChange);
        const end = await nextMark(frame, "inspa:preview-applied", nPreview);
        out.push(end - start);
      }
      return out.slice(-SAMPLES);
    });
    // Leave the file alone: discard the pending preview.
    await page.keyboard.press("Escape");
  });

  await test.step("⌘K → palette shown", async () => {
    const dialog = page.getByRole("dialog");
    await metric("palette", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        await page.getByRole("tab", { name: "Design" }).focus();
        const nKey = (await marks(page, "inspa:palette-key")).length;
        const nShown = (await marks(page, "inspa:palette-shown")).length;
        await page.keyboard.press("ControlOrMeta+k");
        await expect(dialog.getByRole("combobox").or(dialog.getByRole("textbox")).first()).toBeVisible();
        const start = await nextMark(page, "inspa:palette-key", nKey);
        const end = await nextMark(page, "inspa:palette-shown", nShown);
        out.push(end - start);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }
      return out.slice(-SAMPLES);
    });
  });

  await test.step("canvas pan/zoom frame time", async () => {
    await page.goto(baseUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await metric("frame", () => panZoomFrames(page));
  });

  // Any click to a visible change ≤ 100 ms (#416, SY-6), on the canvas the frame step left open: switching a tool on
  // and off (Pen, Section), selecting the screen by its title and clearing the selection on empty canvas, in turn.
  // Each is pointerdown → the frame that paints the change it makes (armVisibleClick). Enforced since main's perf runs
  // gave it a baseline (#416: 9 to 13 ms in 24 of 24 jobs).
  await test.step("any click → visible change", async () => {
    const space = page.getByTestId("canvas-space");
    const title = page.getByTestId("canvas-screen-title").first();
    const selected = '[data-testid="canvas-screen"][data-selected]';
    const at = async (l: Locator, dx: number, dy: number) => {
      const b = (await l.boundingBox())!;
      return { x: b.x + (dx < 0 ? b.width + dx : dx), y: b.y + (dy < 0 ? b.height + dy : dy) };
    };
    const tool = (id: string, on: boolean) => ({
      sel: `[data-testid="${id}"][aria-pressed="true"]`,
      present: on,
      where: () => centre(page.getByTestId(id)),
    });
    const clicks = [
      tool("canvas-sketch", true),
      tool("canvas-sketch", false),
      tool("canvas-section-tool", true),
      tool("canvas-section-tool", false),
      { sel: selected, present: true, where: async () => ({ x: (await at(title, 10, 0)).x, y: (await centre(title)).y }) },
      // Empty canvas: the corner the pan gestures start from.
      { sel: selected, present: false, where: () => at(space, -40, -40) },
    ];
    // The frame step's pans moved the camera off the screen: fit it back in view (Shift+1, Fit all).
    await page.keyboard.press("Shift+Digit1");
    await expect(async () => {
      const b = (await title.boundingBox())!;
      expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= 1440 && b.y + b.height <= 900, `the screen's title is in view: ${JSON.stringify(b)}`).toBe(true);
    }).toPass({ timeout: 10_000 });
    await expect(page.locator(selected)).toHaveCount(0);
    // Counted across rounds, like hover's moves: each click expects the state the one before it left.
    let n = 0;
    const next = async () => {
      const c = clicks[n++ % clicks.length]!;
      const p = await c.where();
      await armVisibleClick(page, c.sel, c.present);
      await page.mouse.click(p.x, p.y);
      return visibleClickMs(page, `${c.sel} ${c.present ? "on" : "off"} at ${Math.round(p.x)},${Math.round(p.y)}`);
    };
    await metric("click", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) out.push(await next());
      return out.slice(-SAMPLES);
    });
    // Finish the turn (unmeasured), so no tool is left on and nothing selected for the next step.
    while (n % clicks.length) await next();
    await expect(page.locator(selected)).toHaveCount(0);
    for (const id of ["canvas-sketch", "canvas-section-tool"]) await expect(page.getByTestId(id)).toHaveAttribute("aria-pressed", "false");
  });

  // No main-thread task over 50 ms during hover, drag or a camera move (#416, SY-6; E03-Canvas › Done when, "the e2e
  // frame-timing check"), on the same canvas: a `longtask` PerformanceObserver in the Inspa page and in the live screen's
  // app frame while one gesture runs, in turn a hover across the live app, a drag of the screen by its title (there
  // and back) and a pan and zoom of the camera. Each sample is the longest task of one gesture (0: none over 50 ms), and
  // a round's value is the longest of them, not a p95: SY-6 and E03 say no task, so two slow gestures must show.
  // Enforced in #416's part 6 (0 in all 39 perf jobs of its baseline), reported only again since #743 (main read 93.2
  // and 65.2 ms; which script, the old shell's or its live screen's overlay, is #312's to find; perf-budgets.json has
  // the numbers).
  await test.step("long tasks during hover, drag and camera", async () => {
    // The hover must reach a live app (the overlay's hover), not a picture of one.
    await expect(page.locator("iframe.ip-screen-frame")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("iframe.ip-screen-frame[data-loading]")).toHaveCount(0, { timeout: 60_000 });
    const docs = async (): Promise<Doc[]> => {
      const live = (await (await page.locator("iframe.ip-screen-frame").elementHandle())!.contentFrame())!;
      return [page, live];
    };
    expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("longtask")), "this browser reports long tasks").toBe(true);
    // The instrument works in both documents: an 80 ms task in each is read as one.
    for (const doc of await docs()) {
      await longTasksStart(doc);
      await doc.evaluate(
        () =>
          new Promise<void>((r) =>
            setTimeout(() => {
              const t = performance.now();
              while (performance.now() - t < 80);
              r();
            }),
          ),
      );
      await settle(doc);
      longTaskRecords.length = 0;
      const seen = await longTasksStop(doc);
      expect(seen, "an 80 ms task is seen as a long task").toBeGreaterThanOrEqual(80);
      // What a long-task row prints for an over-budget round, shown on the known one (no assertion: whether the browser
      // attributes a script to code that evaluate injected varies).
      const a = attributed(longTaskRecords, seen);
      console.log(`long-task self-check: ${a ? attributionLine(a) : `no record for ${seen} ms`}`);
    }
    const space = page.getByTestId("canvas-space");
    const title = page.getByTestId("canvas-screen-title").first();
    const liveFrame = page.locator("iframe.ip-screen-frame").first();
    let drags = 0;
    let pans = 0;
    const gestures: Array<() => Promise<void>> = [
      async () => {
        const b = (await liveFrame.boundingBox())!;
        const y = b.y + Math.min(b.height / 3, 200);
        for (let i = 0; i <= 20; i++) await page.mouse.move(b.x + b.width * (0.1 + (0.8 * (i % 11)) / 10), y + (i > 10 ? 40 : 0));
      },
      async () => {
        const b = (await title.boundingBox())!;
        const dx = drags++ % 2 ? -60 : 60;
        await page.mouse.move(b.x + 10, b.y + b.height / 2);
        await page.mouse.down();
        for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + 10 + (dx * i) / 10, b.y + b.height / 2 + (i * 4) / 10);
        await page.mouse.up();
      },
      async () => {
        // A pan there and back across samples, so the screen stays in view.
        const b = (await space.boundingBox())!;
        const back = pans++ % 2 ? -1 : 1;
        const x0 = back > 0 ? b.x + b.width - 40 : b.x + b.width - 40 - 19 * 6;
        const y0 = back > 0 ? b.y + b.height - 40 : b.y + b.height - 40 - 19 * 3;
        await page.mouse.move(x0, y0);
        await page.mouse.down();
        for (let i = 0; i < 20; i++) await page.mouse.move(x0 - back * i * 6, y0 - back * i * 3);
        await page.mouse.up();
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await page.keyboard.down("Control");
        for (let i = 0; i < 10; i++) await page.mouse.wheel(0, i < 5 ? 4 : -4);
        await page.keyboard.up("Control");
      },
    ];
    let n = 0;
    await metric(
      "longTask",
      async () => {
        const out: number[] = [];
        for (let i = 0; i < WARMUP + SAMPLES; i++) {
          const watched = await docs();
          for (const doc of watched) await longTasksStart(doc);
          await gestures[n++ % gestures.length]!();
          await settle(page);
          let longest = 0;
          for (const doc of watched) longest = Math.max(longest, await longTasksStop(doc));
          out.push(longest);
        }
        return out.slice(-SAMPLES);
      },
      longestOf,
    );
  });

  // The same SY-6 rows on the new editor (#416; master doc › E14-System › SY-6, E03-Canvas › Done when), next to the
  // old shell's above, so they are measured before SY-7 deletes the old shell: the hover outline (ms and frames), any
  // click to a visible change and the longest task during hover and drag. On this file's `inspa` and demo (one `/`
  // screen), opened with `?editor=2` in a tab of its own, so the steps after keep the old shell's page as it was. The
  // camera is at 75% (⌘0 then ⌘−: the frame's top-left at 40, 60), the frame live and loaded, its box tree in the
  // overlay layer. Reported only until main's perf runs give them a baseline.
  await test.step("new editor: hover, click, long tasks during hover and drag, composer suggestions", async () => {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await tab.goto(new URL("/?editor=2", baseUrl).toString());
      await expect(tab.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
      const iframe = tab.locator("iframe.ed-app");
      await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
      const app2 = tab.frameLocator("iframe.ed-app");
      const newInvoice2 = app2.getByRole("button", { name: "New invoice" }).first();
      const export2 = app2.getByRole("button", { name: "Export" }).first();
      await expect(newInvoice2).toBeVisible({ timeout: 60_000 });
      await expect(tab.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
      await tab.keyboard.press("Control+0");
      await tab.keyboard.press("Control+-");
      await expect(tab.getByTestId("editor-zoom-pct")).toHaveText("75%");
      /** The on-screen centre of an element in the live frame: the iframe's rect plus the element's, times the zoom. */
      const inApp = async (l: Locator) => {
        const f = await iframe.evaluate((el: HTMLIFrameElement) => {
          const r = el.getBoundingClientRect();
          return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
        });
        const r = await l.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        });
        return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
      };
      /** Empty canvas: under the frame, clear of it and of the islands (checked, not assumed). */
      const emptyCanvas = async () => {
        const b = (await tab.getByTestId("editor-frame").first().boundingBox())!;
        const p = { x: b.x + 200, y: Math.min(b.y + b.height + 80, 860) };
        // The composer (E10 CM-1) is centred between the open panels, so with the inspector open it moves left and can
        // sit on that point: step beside it (left if there's room, else right), still on bare canvas.
        const c = await tab.getByTestId("composer").boundingBox();
        if (c && p.x >= c.x - 8 && p.x <= c.x + c.width + 8 && p.y >= c.y - 8 && p.y <= c.y + c.height + 8) {
          p.x = c.x - 40 > 120 ? c.x - 40 : c.x + c.width + 40;
        }
        const ok = await tab.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          return !!el?.closest('[data-testid="editor-canvas"]') && !el.closest(".ed-frame") && !el.closest("button");
        }, p);
        expect(ok, `empty canvas at ${Math.round(p.x)},${Math.round(p.y)}`).toBe(true);
        return p;
      };

      // Hover: moves between New invoice and Export, as the old shell's `hover` step does, counted across rounds.
      const a = await inApp(newInvoice2);
      const b = await inApp(export2);
      let moves = 0;
      const hoverRun = async (pick: "ms" | "frames") => {
        await hoverV2Start(tab);
        try {
          for (let i = 0; i < WARMUP + SAMPLES; i++) {
            const before = await hoverV2Count(tab);
            const to = moves++ % 2 ? b : a;
            await tab.mouse.move(to.x, to.y);
            await expect.poll(() => hoverV2Count(tab), { timeout: 5_000 }).toBeGreaterThan(before);
          }
        } catch (e) {
          await hoverV2Stop(tab);
          throw e;
        }
        return (await hoverV2Stop(tab))[pick].slice(-SAMPLES);
      };
      await metric("hoverV2", () => hoverRun("ms"));
      await metric("hoverFramesV2", () => hoverRun("frames"));
      await expect(tab.getByTestId("editor-hover")).toHaveAttribute("data-name", /\S/);

      // Any click → visible change: the minimap on and off, the frame selected by its header, the selection cleared on
      // empty canvas, in turn (pointerdown → the frame that paints it, armVisibleClick).
      const minimapOn = '[data-testid="editor-minimap-toggle"][aria-pressed="true"]';
      const selectedFrame = '[data-testid="editor-frame"][data-selected]';
      const header = tab.getByTestId("editor-frame-header").first();
      const startsOn = (await tab.locator(minimapOn).count()) > 0;
      const toggle = { sel: minimapOn, where: () => centre(tab.getByTestId("editor-minimap-toggle")) };
      const clicks = [
        { ...toggle, present: !startsOn },
        { ...toggle, present: startsOn },
        { sel: selectedFrame, present: true, where: async () => ({ x: (await header.boundingBox())!.x + 10, y: (await centre(header)).y }) },
        { sel: selectedFrame, present: false, where: emptyCanvas },
      ];
      await expect(tab.locator(selectedFrame)).toHaveCount(0);
      let n = 0;
      const next = async () => {
        const c = clicks[n++ % clicks.length]!;
        const p = await c.where();
        await armVisibleClick(tab, c.sel, c.present);
        await tab.mouse.click(p.x, p.y);
        return visibleClickMs(tab, `${c.sel} ${c.present ? "on" : "off"} at ${Math.round(p.x)},${Math.round(p.y)}`);
      };
      await metric("clickV2", async () => {
        const out: number[] = [];
        for (let i = 0; i < WARMUP + SAMPLES; i++) out.push(await next());
        return out.slice(-SAMPLES);
      });
      while (n % clicks.length) await next();
      await expect(tab.locator(selectedFrame)).toHaveCount(0);
      await expect(tab.locator(minimapOn)).toHaveCount(startsOn ? 1 : 0);

      // Long tasks during hover and drag: the editor page's observer (as `longTask40x8`), checked first to see an 80 ms
      // task in the page and in the live frame, so a 0 is a real "none over 50 ms". In turn: a hover across the live
      // app, a marquee drag from empty canvas into the frame, and a middle-button drag pan there and back.
      const live = (await (await iframe.elementHandle())!.contentFrame())!;
      for (const doc of [tab, live] as Doc[]) {
        await longTasksStart(tab);
        await doc.evaluate(
          () =>
            new Promise<void>((r) =>
              setTimeout(() => {
                const t = performance.now();
                while (performance.now() - t < 80);
                r();
              }),
            ),
        );
        await settle(tab);
        expect(
          await longTasksStop(tab),
          `an 80 ms task in the ${doc === tab ? "editor" : "live frame"} is seen by the editor's observer`,
        ).toBeGreaterThanOrEqual(80);
      }
      let pans = 0;
      const gestures: Array<() => Promise<void>> = [
        async () => {
          const f = (await iframe.boundingBox())!;
          const y = f.y + Math.min(f.height / 3, 200);
          for (let i = 0; i <= 20; i++) await tab.mouse.move(f.x + f.width * (0.1 + (0.8 * (i % 11)) / 10), y + (i > 10 ? 40 : 0));
        },
        async () => {
          const p = await emptyCanvas();
          await tab.mouse.move(p.x, p.y);
          await tab.mouse.down();
          for (let i = 1; i <= 10; i++) await tab.mouse.move(p.x + i * 10, p.y - i * 16);
          await tab.mouse.up();
        },
        async () => {
          const p = await emptyCanvas();
          const dir = pans++ % 2 ? -1 : 1;
          const before = await worldTransform(tab);
          await tab.mouse.move(p.x, p.y);
          await tab.mouse.down({ button: "middle" });
          for (let i = 1; i <= 20; i++) await tab.mouse.move(p.x + dir * i * 4, p.y + dir * i * 2);
          await tab.mouse.up({ button: "middle" });
          // The drag really moved the camera.
          await expect.poll(() => worldTransform(tab)).not.toBe(before);
        },
      ];
      let g = 0;
      await metric(
        "longTaskV2",
        async () => {
          const out: number[] = [];
          for (let i = 0; i < WARMUP + SAMPLES; i++) {
            await longTasksStart(tab);
            await gestures[g++ % gestures.length]!();
            await settle(tab);
            out.push(await longTasksStop(tab));
          }
          return out.slice(-SAMPLES);
        },
        longestOf,
      );

      // Composer suggestions after a key (SY-6 "composer suggestions after a key < 50 ms"; E10 CM-11): the new
      // editor's composer, focused and empty, then "/" typed with the real keyboard; keydown → the frame that paints
      // the suggestion list with its rows (the list is not in the DOM while the input is empty). Backspace empties it
      // again between samples, unmeasured.
      const input = tab.getByTestId("composer-input");
      const rows = '[data-testid="composer-sugg"] [role="option"]';
      await input.click();
      await expect(input).toBeFocused();
      await expect(tab.getByTestId("composer")).toHaveAttribute("data-open", "");
      await expect(input).toHaveValue("");
      await metric("composerSuggest", async () => {
        const out: number[] = [];
        for (let i = 0; i < WARMUP + SAMPLES; i++) {
          await armVisibleClick(tab, rows, true, "keydown");
          await tab.keyboard.press("/");
          out.push(await visibleClickMs(tab, `"/" in the composer → its suggestions`));
          await tab.keyboard.press("Backspace");
          await expect(tab.locator(rows)).toHaveCount(0);
          await expect(input).toHaveValue("");
        }
        return out.slice(-SAMPLES);
      });
    } finally {
      await tab.close();
    }
  });

  // The two new budgets (#125, docs/architecture.md › Budgets), enforced since main's baseline (#180).
  // Both edit the file, so they come after the read-only metrics.
  const applyStyles = panel.getByRole("button", { name: "Apply styles" });
  const status = page.locator('.ip-status[role="status"][data-state]');
  /** Back to the editor with New invoice selected and the Design tab open (the canvas step left it). */
  const editorWithNewInvoice = async () => {
    await page.goto(new URL("/?view=editor", baseUrl).toString());
    await expectInApp(page, () => expect(newInvoice).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, newInvoice, "InvoicesPage.tsx");
    await page.getByRole("tab", { name: "Design" }).click();
    await expect(panel.getByRole("textbox", { name: "Margin", exact: true })).toBeVisible({ timeout: 15_000 });
  };
  /** Epoch time of the next `click` on `l`, read in the page (no Playwright round trip in the measurement). */
  const armClick = (l: Locator) =>
    l.evaluate((el) => {
      const w = window as unknown as { __clickAt?: number };
      delete w.__clickAt;
      el.addEventListener("click", () => (w.__clickAt = performance.timeOrigin + performance.now()), { capture: true, once: true });
    });
  const clickedAt = () => page.evaluate(() => (window as unknown as { __clickAt?: number }).__clickAt);

  // Direct edit written to the file (300 ms): the same Inspector margin change the preview step makes, applied with
  // Apply styles → the new text is on disk. The end is the file's mtime once its content has the new value (the
  // atomic write's rename keeps the time the bytes were written), so the poll's interval isn't in the reading.
  // Both clocks are the machine's wall clock: the page's timeOrigin + now() and the file system's mtime.
  await test.step("direct edit written to the file", async () => {
    const file = join(app, "src", "billing", "InvoicesPage.tsx");
    await editorWithNewInvoice();
    const margin = panel.getByRole("textbox", { name: "Margin", exact: true });
    let n = 0;
    await metric("written", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        // 1–4 px in turn, counted across rounds, so each value differs from the one already in the file.
        const px = `${(n++ % 4) + 1}px`;
        const before = readFileSync(file, "utf8");
        await expect(margin).toBeEditable({ timeout: 15_000 });
        await margin.fill(px);
        await margin.press("Enter");
        await expect(applyStyles).toBeEnabled();
        await armClick(applyStyles);
        await applyStyles.click();
        let end = 0;
        await expect
          .poll(
            () => {
              const now = readFileSync(file, "utf8");
              if (now === before || !now.includes(`"${px}`)) return false;
              end = statSync(file).mtimeMs;
              return true;
            },
            { timeout: 30_000, intervals: [5] },
          )
          .toBe(true);
        const start = await clickedAt();
        expect(start, "the click on Apply styles was seen in the page").toBeDefined();
        out.push(end - start!);
        // The step is recorded and the Inspector is clear before the next change.
        await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
        await expect(panel.getByTestId("inspector-pending")).toHaveText("No changes");
      }
      return out.slice(-SAMPLES);
    });
  });

  // First sign an agent is working (1 s): a prompt sent to the fake agent from the composer (Apply) → the run strip
  // above the dock is on screen. The strip is the one place a running edit is shown (packages/ui/src/RunStrip.tsx):
  // it appears as the run starts, before the agent's first progress line. A MutationObserver in the page sees it
  // added and takes the time on the next animation frame (the frame that shows it), like perfMarkNextFrame.
  await test.step("first sign an agent is working", async () => {
    const composer = page.getByLabel("Describe the change");
    const send = page.getByRole("button", { name: "Apply", exact: true });
    let n = 0;
    await metric("agentSign", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        await expect(page.getByTestId("run-strip")).toHaveCount(0, { timeout: 30_000 });
        // A different padding each time, so every run really changes the file. Agent only: not a direct write.
        await composer.fill(`- padding: ${(n++ % 4) + 1}px`);
        await expect(page.getByTestId("direct-chip")).toHaveCount(0);
        await expect(send).toBeEnabled();
        await page.evaluate(() => {
          const w = window as unknown as { __signAt?: number; __signObs?: MutationObserver };
          delete w.__signAt;
          w.__signObs?.disconnect();
          const seen = () => {
            if (w.__signAt !== undefined || !document.querySelector('[data-testid="run-strip"]')) return;
            w.__signObs?.disconnect();
            w.__signAt = 0;
            requestAnimationFrame(() => (w.__signAt = performance.timeOrigin + performance.now()));
          };
          w.__signObs = new MutationObserver(seen);
          w.__signObs.observe(document.body, { childList: true, subtree: true });
        });
        await armClick(send);
        await send.click();
        let end = 0;
        await expect
          .poll(async () => (end = (await page.evaluate(() => (window as unknown as { __signAt?: number }).__signAt)) ?? 0) > 0, { timeout: 10_000 })
          .toBe(true);
        const start = await clickedAt();
        expect(start, "the click on Apply was seen in the page").toBeDefined();
        out.push(end - start!);
        await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
      }
      return out.slice(-SAMPLES);
    });
  });

  // Edit overhead (#1372): what Inspa adds around the agent. Fake-agent edits through the real edit API
  // (the page stays open, so the app hot-reloads each one); each session step's `timing` says when the edit
  // was queued, when the agent started and finished and when the step was recorded. Last, because it edits a file.
  await test.step("edit overhead around the agent", async () => {
    const file = "src/billing/InvoiceTable.tsx";
    const line =
      readFileSync(join(app, file), "utf8")
        .split(/\r?\n/)
        .findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
    expect(line).toBeGreaterThan(0);
    const headers = { origin: new URL(baseUrl).origin };
    let edits = 0;
    await metric("editOverhead", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const res = await page.request.post(new URL("/api/edit", baseUrl).toString(), {
          headers,
          data: { selection: { src: `${file}:${line}:11`, component: "InvoiceTable" }, prompt: `- padding: ${++edits}px` },
        });
        expect(res.status(), await res.text()).toBe(200);
        const { session } = (await (await page.request.get(new URL("/api/session", baseUrl).toString())).json()) as {
          session: { steps: Array<{ timing?: { agentStartedMs: number; agentFinishedMs: number; doneMs: number } }> };
        };
        const t = session.steps.at(-1)!.timing!;
        out.push(t.doneMs - (t.agentFinishedMs - t.agentStartedMs));
      }
      return out.slice(-SAMPLES);
    });
  });

  // Pan and zoom with 40 screens at 60 fps (#126, docs/architecture.md › Budgets): its own `inspa` on its own copy of
  // the demo, seeded with 40 screens (e2e/canvas-screens.mjs, the canvas scripts/canvas-zoom-perf.mjs --screens 40
  // opens), each a live frame once the loading screen has gone; then the same gesture as `frame`. Enforced since #180.
  await test.step("canvas pan/zoom frame time with 40 screens", async () => {
    const dir = makeDemoCopy(".e2e-perf-40-");
    let child: ChildProcess | undefined;
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      seedWorkspace(dir, canvasWorkspace(MANY_SCREENS));
      const started = await startInspa(dir);
      child = started.child;
      await tab.goto(started.url);
      await expect(tab.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
      // Really 40 screens, each with a live frame that has loaded, before anything is timed.
      await expect(tab.getByTestId("canvas-screen")).toHaveCount(MANY_SCREENS);
      await expect(tab.getByTestId("canvas-loading")).toHaveCount(0, { timeout: 180_000 });
      await expect(tab.locator("iframe.ip-screen-frame")).toHaveCount(MANY_SCREENS);
      await expect(tab.locator("iframe.ip-screen-frame[data-loading]")).toHaveCount(0, { timeout: 60_000 });
      await metric("frame40", () => panZoomFrames(tab));
    } finally {
      await tab.close();
      if (child) await killTree(child);
      await removeDir(dir);
    }
  });

  // First frame after opening Ledgerly within 1.5 s (#416, master doc › E14-System › SY-6; E03-Canvas › SH-6 and Done
  // when): the new editor (`?editor=2`) opened on the demo by this file's `inspa`, whose app is already running, in a
  // fresh tab each time (its own context: a cold cache, as opening the project is). From the tab's navigation start to
  // the animation frame after the first live frame's app has loaded; the median of a few opens, like `devToCanvas`.
  // Each open also checks "a skeleton appears at 300 ms if it hasn't": a live frame with no snapshot that took well
  // over 300 ms to load showed its skeleton first. Enforced since #416's part 6 (361 to 1200 ms in all 39 perf jobs of
  // its baseline, fail line 1800; perf-budgets.json has the numbers).
  await test.step("first frame after opening Ledgerly (new editor)", async () => {
    await metric(
      "firstFrame",
      async () => {
        const out: number[] = [];
        for (let i = 0; i < DEV_WARMUP + DEV_STARTS; i++) {
          const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
          try {
            await tab.addInitScript(firstFrameProbe, SKELETON_MS);
            await tab.goto(new URL("/?editor=2", baseUrl).toString());
            await tab.waitForFunction(() => (window as unknown as { __ff: { shown?: number } }).__ff.shown !== undefined, null, {
              timeout: 60_000,
            });
            const f = await tab.evaluate(
              () =>
                (window as unknown as { __ff: { live: number; tick?: number; skeleton?: number; snapshot?: boolean; loaded: number; shown: number } })
                  .__ff,
            );
            // Applies only when the thread ran a 300 ms timer well before the load; a starved runner is not a skeleton
            // the editor failed to show (#322). Each open says whether it applied, so the check is never silently off.
            const applies = !f.snapshot && f.tick !== undefined && f.loaded - f.tick > SKELETON_MARGIN;
            const at = (t?: number) => (t === undefined ? "-" : Math.round(t - f.live));
            console.log(
              `firstFrame open ${i + 1}: live ${Math.round(f.live)} ms, tick +${at(f.tick)}, skeleton +${at(f.skeleton)}, loaded +${at(f.loaded)}; skeleton check ${applies ? "applied" : "n/a"}`,
            );
            if (applies) {
              expect(f.skeleton, `a frame that took ${Math.round(f.loaded - f.live)} ms to load showed its skeleton (SH-6)`).toBeDefined();
              expect(f.skeleton!, "the skeleton showed before the app").toBeLessThan(f.loaded);
            }
            out.push(Math.round(f.shown));
          } finally {
            await tab.close();
          }
        }
        return out.slice(-DEV_STARTS);
      },
      median,
    );
  });

  // Pan and zoom with 40 frames, 8 live, at 60 fps, and no task over 50 ms during a camera move (#416, master doc ›
  // E14-System › SY-6; E03-Canvas › Done when, both bullets of its first column): the new editor (`?editor=2`), whose
  // level of detail (SH-3) keeps at most 8 frames live, on its own `inspa` and copy of the demo seeded with the same 40
  // screens as `frame40`. Snapshot tiles from the fake source (`?snapshots=fake`), standing in for the engine's (#314),
  // so frames off the budget draw a picture as SH-3 has them. The camera is put at about 70%, where 16 frames are in
  // reach and 8 are live, and every live frame has loaded before anything is timed. `frame40x8` is the p95 of the rAF
  // intervals of a pan there and back and a zoom out and in (as `frame`); `longTask40x8` is the longest task of 40 of
  // those gestures in turn, each watched by a `longtask` observer in the editor's page (as `longTask`), which also
  // sees the live frames' tasks: checked first, so a 0 is a real "none over 50 ms". `frame40x8` is enforced since
  // main's perf runs gave it a baseline (#416, part 5); `longTask40x8` is not until they give it one.
  await test.step("canvas pan/zoom with 40 frames, 8 live (new editor)", async () => {
    const dir = makeDemoCopy(".e2e-perf-40x8-");
    let child: ChildProcess | undefined;
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      seedWorkspace(dir, canvasWorkspace(MANY_SCREENS));
      const started = await startInspa(dir);
      child = started.child;
      await tab.goto(new URL("/?editor=2&snapshots=fake", started.url).toString());
      await expect(tab.getByTestId("editor-frame")).toHaveCount(MANY_SCREENS, { timeout: 30_000 });
      await zoomInto(tab, 0.66, 0.76);
      // More than 8 frames are in the camera plus a screen of margin: the budget, not the layout, keeps it to 8.
      const inReach = await tab.getByTestId("editor-frame-body").evaluateAll(
        (els) =>
          els.filter((el) => {
            const r = el.getBoundingClientRect();
            return r.right > -r.width && r.left < innerWidth + r.width && r.bottom > -r.height && r.top < innerHeight + r.height;
          }).length,
      );
      expect(inReach, "frames in reach at this zoom").toBeGreaterThan(LIVE_FRAMES);
      await expect.poll(() => tab.locator("iframe.ed-app").count(), { timeout: 30_000 }).toBe(LIVE_FRAMES);
      await expect(tab.locator("iframe.ed-app:not([data-loaded])")).toHaveCount(0, { timeout: 60_000 });
      const g = cameraGestures(tab);

      await metric("frame40x8", async () => {
        await g.there(); // warm-up
        await g.back();
        await g.zoom();
        const out = [...(await frameTimes(tab, g.there)), ...(await frameTimes(tab, g.back)), ...(await frameTimes(tab, g.zoom))];
        await expectLiveCanvas(tab);
        return out;
      });

      // The editor page's observer is the instrument: it sees an 80 ms task in the page and one in a live frame (Chromium
      // reports a live frame's long tasks to the editor's observer too, which also covers frames that go live
      // mid-gesture). If a browser ever stopped doing that, this fails instead of the metric reading 0.
      expect(await tab.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("longtask")), "this browser reports long tasks").toBe(true);
      const live = (await (await tab.locator("iframe.ed-app[data-loaded]").first().elementHandle())!.contentFrame())!;
      for (const doc of [tab, live] as Doc[]) {
        await longTasksStart(tab);
        await doc.evaluate(
          () =>
            new Promise<void>((r) =>
              setTimeout(() => {
                const t = performance.now();
                while (performance.now() - t < 80);
                r();
              }),
            ),
        );
        await settle(tab);
        expect(
          await longTasksStop(tab),
          `an 80 ms task in the ${doc === tab ? "editor" : "live frame"} is seen by the editor's observer`,
        ).toBeGreaterThanOrEqual(80);
      }
      const gestures = [g.there, g.back, g.zoom];
      let n = 0;
      await metric(
        "longTask40x8",
        async () => {
          const out: number[] = [];
          for (let i = 0; i < WARMUP + SAMPLES; i++) {
            await longTasksStart(tab);
            await gestures[n++ % gestures.length]!();
            await settle(tab);
            out.push(await longTasksStop(tab));
          }
          await expectLiveCanvas(tab);
          return out.slice(-SAMPLES);
        },
        longestOf,
      );
    } finally {
      await tab.close();
      if (child) await killTree(child);
      await removeDir(dir);
    }
  });

  // Running dev server to canvas ≤ 5 s (#126, docs/architecture.md › Budgets): the demo's dev server is already
  // running (the developer's own `npm run dev`); each sample starts `inspa` in that folder with no flags (it attaches,
  // the zero-config path) and opens the canvas in a fresh browser context, from spawning `inspa` until the first
  // screen's frame has loaded the app with the overlay (`inspa:ready` from that frame). Enforced since #180.
  await test.step("daemon start and running dev server → canvas", async () => {
    const dir = makeDemoCopy(".e2e-perf-dev-");
    let dev: ChildProcess | undefined;
    let child: ChildProcess | undefined;
    try {
      seedWorkspace(dir);
      dev = await startDevServer(dir);
      // Daemon start < 1 s (#416, SY-6): the same start of `inspa` next to the running dev server, from spawning it
      // until its health endpoint (`GET /api/health`) answers `ok`; the median of a few starts. The daemon is the
      // project's `inspa` (the server the editor talks to), started as every e2e start does it (fake agent, no
      // screenshot browser). Not enforced until main's perf runs give it a baseline.
      await metric(
        "daemonStart",
        async () => {
          const out: number[] = [];
          for (let i = 0; i < DEV_WARMUP + DEV_STARTS; i++) {
            const t0 = Date.now();
            const started = await startInspa(dir);
            child = started.child;
            try {
              const res = await fetch(new URL("/api/health", started.url));
              const end = Date.now();
              expect(res.status, "the daemon's health endpoint answers").toBe(200);
              expect(((await res.json()) as { ok?: boolean }).ok).toBe(true);
              expect(started.log(), "inspa attaches to the dev server that is already running").toMatch(/Attaching to your dev server at/);
              out.push(end - t0);
            } finally {
              await killTree(child);
              child = undefined;
            }
          }
          return out.slice(-DEV_STARTS);
        },
        median,
      );
      await metric(
        "devToCanvas",
        async () => {
          const out: number[] = [];
          for (let i = 0; i < DEV_WARMUP + DEV_STARTS; i++) {
            const t0 = Date.now();
            const started = await startInspa(dir);
            child = started.child;
            expect(started.log(), "inspa attaches to the dev server that is already running").toMatch(/Attaching to your dev server at/);
            const tab = await browser.newPage();
            try {
              await tab.addInitScript(screenReady);
              await tab.goto(started.url);
              await tab.waitForFunction(() => (window as unknown as { __screenReadyAt?: number }).__screenReadyAt !== undefined, null, {
                timeout: 60_000,
              });
              out.push((await tab.evaluate(() => (window as unknown as { __screenReadyAt: number }).__screenReadyAt)) - t0);
            } finally {
              await tab.close();
            }
            await killTree(child);
            child = undefined;
          }
          return out.slice(-DEV_STARTS);
        },
        median,
      );
    } finally {
      if (child) await killTree(child);
      if (dev) await stopDevServer(dev);
      await removeDir(dir);
    }
  });

  // Teammate cursor, end to end (#724, master doc › E14-System › SY-6 'teammate cursor, end to end: 150 ms'; E13-People
  // › PP-1). Two editors on a second inspa server whose presence relay is pointed at e2e/fake-presence-room.ts, an
  // in-repo stand-in for Cloud's editor-presence room: the number is inspa's side (editor A's frame → A's editor →
  // inspa's relay → the room → the relay → editor B → B's frame, painted), not Cloud's network. The clock starts at
  // the pointermove in A's frame and stops at the first animation frame in B's frame where A's cursor has left the
  // point it was on. Both tabs have reduced motion, so the cursor jumps there: the spring's easing is not in the number
  // (the budget is arrival). Moves are spaced past the editor's 80 ms pointer throttle, so each one is sent at once.
  await test.step("teammate cursor, end to end through the presence relay", async () => {
    const room = await startFakePresenceRoom();
    const dir = makeDemoCopy(".e2e-perf-room-");
    seedWorkspace(dir);
    let child: ChildProcess | undefined;
    try {
      const started = await startInspa(dir, room.env);
      child = started.child;
      const editorUrl = new URL("/?view=editor", started.url).toString();
      const tabs: Page[] = [];
      for (let i = 0; i < 2; i++) {
        const tab = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
        tabs.push(tab);
        await tab.goto(editorUrl);
        await expectInApp(tab, () => expect(tab.frameLocator(APP_FRAME).locator("h1").first()).toBeVisible({ timeout: 30_000 }));
      }
      const [a, b] = tabs as [Page, Page];
      try {
        await expect.poll(() => room.members(), { timeout: 15_000 }).toBe(2);
        const frameA = (await (await a.locator(APP_FRAME).elementHandle())!.contentFrame())!;
        const frameB = (await (await b.locator(APP_FRAME).elementHandle())!.contentFrame())!;
        const box = (await a.locator(APP_FRAME).boundingBox())!;
        const points = [
          { x: box.x + box.width * 0.35, y: box.y + box.height * 0.4 },
          { x: box.x + box.width * 0.6, y: box.y + box.height * 0.55 },
        ];
        // A's cursor shows up in B's frame once A is watched and has moved (re-moved until it does).
        let moves = 0;
        const cursorB = b.frameLocator(APP_FRAME).locator('[data-inspa-overlay="peer-cursor"]');
        await expect(async () => {
          const p = points[moves++ % 2]!;
          await a.mouse.move(p.x, p.y);
          await expect(cursorB).toHaveCount(1, { timeout: 1_000 });
        }).toPass({ timeout: 20_000 });
        await a.waitForTimeout(300);
        // A's frame: the epoch time of every pointermove. B's frame: the epoch time of every animation frame where the
        // cursor's box moved.
        await frameA.evaluate(() => {
          const w = window as unknown as { __tcMoves: number[] };
          w.__tcMoves = [];
          addEventListener("pointermove", (e) => w.__tcMoves.push(performance.timeOrigin + e.timeStamp), { capture: true, passive: true });
        });
        await frameB.evaluate(() => {
          const w = window as unknown as { __tcSeen: number[] };
          w.__tcSeen = [];
          let last = "";
          const tick = () => {
            const el = document.querySelector('[data-inspa-overlay="peer-cursor"]');
            const r = el?.getBoundingClientRect();
            const at = r ? `${Math.round(r.left)},${Math.round(r.top)}` : "";
            if (at && last && at !== last) w.__tcSeen.push(performance.timeOrigin + performance.now());
            if (at) last = at;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        const read = (f: Frame, key: string) => f.evaluate((k) => (window as unknown as Record<string, number[]>)[k] ?? [], key);
        await metric("teammateCursor", async () => {
          const out: number[] = [];
          for (let i = 0; i < WARMUP + SAMPLES; i++) {
            const sentBefore = (await read(frameA, "__tcMoves")).length;
            const seenBefore = (await read(frameB, "__tcSeen")).length;
            const p = points[moves++ % 2]!;
            await a.mouse.move(p.x, p.y);
            await expect.poll(async () => (await read(frameB, "__tcSeen")).length, { timeout: 5_000, intervals: [5] }).toBeGreaterThan(seenBefore);
            const sent = (await read(frameA, "__tcMoves"))[sentBefore]!;
            const seen = (await read(frameB, "__tcSeen"))[seenBefore]!;
            if (i >= WARMUP) out.push(seen - sent);
            // Past the editor's 80 ms pointer throttle, so the next move is sent as it happens.
            await a.waitForTimeout(120);
          }
          return out;
        });
      } finally {
        for (const t of tabs) await t.close();
      }
    } finally {
      if (child) await killTree(child);
      await room.close();
      await removeDir(dir);
    }
  });

  // Every budget in the file was measured: a metric that is in the file and not in the run is a hole.
  expect(results.map((r) => r.key).sort()).toEqual(Object.keys(config.budgets).sort());
  await conclude("perf budgets (#742):", results, test.info());
});
