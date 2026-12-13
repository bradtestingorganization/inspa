// Speed budgets (#742, #416: master doc › E14-System › SY-6, E03-Canvas › Done when), checked against
// e2e/perf-budgets.json, on the editor (@inspa/editor, the only editor since #885: `inspa` opens it at `/`). The
// hover outline (ms and frames), any click to a visible change, the longest main-thread task during hover and drag,
// and composer suggestions after a key, on the demo's one-screen canvas; the overhead Inspa adds around the agent on an
// edit (#1372), from each fake-agent edit's recorded timing; the first frame after opening Ledgerly (SY-6, SH-6), warm
// and, in main-e2e's perf job, on a cold start (#1454); pan
// and zoom and long tasks on a canvas of 40 frames with 8 live (SY-6, SH-3 level of detail); the daemon's start and the
// time from starting `inspa` next to a dev server that is already running to the canvas showing the app (#126, #416);
// and (#724, SY-6, PP-1) a teammate's cursor end to end: two editors through the presence relay and an in-repo fake of
// Cloud's room (e2e/fake-presence-room.ts), so it measures inspa's side, not Cloud's network; and (#1414, ARCH-Target)
// a direct edit written to the file, a direct edit visible in the live frame and the first sign an agent is working.
// The classic editor's rows (hover, select, Inspector preview, ⌘K palette, its canvas's pan/zoom and clicks, the direct
// write and the run strip) went with it in #885; the editor rows above replace them (perf-budgets.json says which).
// Each metric gets warm-up runs that are thrown away, then
// `samples` measured runs; the p95 must be at or under the budget (+ slack). Over budget, the test fails with a table
// of measured vs budget (also attached to the report and printed). Marks in an app frame and in the Inspa page have
// different time origins, so durations across the two use epoch times (timeOrigin + t).
//
// The machine that runs this is often busy, and a busy machine is not a slow product (#1601,
// e2e/perf-fitness.ts). A budget is never scaled: each metric is measured in rounds and the MEDIAN of
// three rounds' p95 is held to the budget as written, with no retry of the test. An over-budget metric
// fails the test only when the machine was fit to measure on (load average per core and a fixed CPU
// benchmark in a Node worker, read outside the page before, between and after the rounds); on a busy
// machine the run says "perf not measured: machine busy" and the test is skipped, not passed.
//
// Runs against a throwaway copy of examples/ledgerly (makeDemoCopy in e2e/inspa-process.ts).
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Frame, type Locator, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import { isWindows, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";
import { startFakePresenceRoom } from "./fake-presence-room";
import { attributed, attributionLine, type LongTaskEntry, owned } from "./long-task-attribution.mjs";
import { coldLine, coldOpen } from "./perf-cold-start";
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
/** `frame40x8` (#126, #416): the canvas holds this many frames of the demo while it pans and zooms. */
const MANY_SCREENS = 40;
/** `devToCanvas` (#126): each sample is a whole start of `inspa`, so there are few of them and their median is judged. */
const DEV_WARMUP = 1;
const DEV_STARTS = 5;
/** `firstFrameCold` and `whiteBoxCold` (#1454): each open is a whole cold start, so few of them, and their median. */
const COLD_OPENS = 3;
/** `editOverheadToken` (#1599): edits to a token value; fewer than `samples`, as each is a whole fake-agent edit. */
const TOKEN_SAMPLES = 20;

// No retry (#1601): a pass must be a pass of the median of the rounds, not the better of two tries.
// One test at a time (#1131): the config is fullyParallel, so with the CI runner's 2 workers T-MO-08's long-task
// readings ran beside the budgets test (its dev servers, 40-frame canvas and start-ups) and read that load, not the
// editor (main-e2e's perf job went red on them in 5 of 6 runs while the budgets test, judged on the same machine,
// called it busy). In `default` mode this file's tests run in order in one worker, so each measures alone.
test.describe.configure({ retries: 0 });
test.describe.configure({ mode: "default" });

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

// T-MO-08's own demo copy and daemon (#1131), started by its first test. T-MO-08 reads motion, so it must not read
// what the budgets test leaves behind: in this file's order that test runs first and records ~130 fake-agent edit
// turns in the shared daemon, and History then mounts all of them on each open (one 75-90 ms keydown task on a fit
// runner, #1178). Before `mode: "default"` the T-MO-08 tests ran in another worker, on a fresh copy.
let motionApp = "";
let motionInspa: ChildProcess | undefined;
let motionUrl = "";
const motionBaseUrl = async () => {
  if (!motionUrl) {
    motionApp = makeDemoCopy(".e2e-perf-motion-");
    seedWorkspace(motionApp);
    const started = await startInspa(motionApp);
    motionInspa = started.child;
    motionUrl = started.url;
    console.log(`T-MO-08 runs on its own demo copy ${motionApp} at ${motionUrl}`);
  }
  return motionUrl;
};

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (motionInspa) await killTree(motionInspa);
  if (app) await removeDir(app);
  if (motionApp) await removeDir(motionApp);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
  expect(motionApp && existsSync(motionApp), `demo copy ${motionApp} should be removed`).toBeFalsy();
});

type Doc = Page | Frame;

/** rAF intervals on `page` while `act` runs: each frame callback's time since the one before. */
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
    const screens = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.ed-app"));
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
  const f: {
    live?: number;
    tick?: number;
    skeleton?: number;
    snapshot?: boolean;
    loaded?: number;
    shown?: number;
  } = {};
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
  obs.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-loaded"],
  });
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
 * The long-task rows (#416, SY-6 "no main-thread task during hover, drag or camera < 50 ms"): start a `longtask`
 * PerformanceObserver in `doc`. The browser reports only tasks over 50 ms, so what it collects is the long tasks.
 * Where the browser has it, the same observer also takes `long-animation-frame` entries (frames over 50 ms, counting
 * the style, layout and paint a `longtask` leaves out; QA's note on #437), and the reading is the longest of both.
 * It also keeps the longest owned time (`owned` in e2e/long-task-attribution.mjs, #1135), which T-MO-08 reads.
 */
const longTasksStart = (doc: Doc) =>
  doc.evaluate((keep) => {
    type Rec = Record<string, unknown> & { duration: number };
    const w = window as unknown as {
      __lt?: {
        obs: PerformanceObserver;
        max: number;
        ownedMax: number;
        take: (e: PerformanceEntry) => void;
        settle: () => void;
        top: () => Rec | undefined;
        kept: Rec[];
      };
    };
    w.__lt?.obs.disconnect();
    // Each entry over 50 ms is also kept as a plain record (the `keep` longest), so the reading can name its script
    // (#416): a live PerformanceEntry does not come back through evaluate with its fields.
    // `owned` in e2e/long-task-attribution.mjs, which can't be imported here (#1135): a longtask's whole duration, a
    // long animation frame's scripts plus its render, at most its duration. Its unit tests hold the formula.
    const ownedOf = (e: PerformanceEntry): number => {
      if (e.entryType !== "long-animation-frame") return e.duration;
      const x = e as PerformanceEntry & { scripts?: Array<{ duration: number }>; renderStart?: number };
      const script = (x.scripts ?? []).reduce((t, sc) => t + Number(sc.duration ?? 0), 0);
      const render = Number(x.renderStart ?? 0) > 0 ? e.startTime + e.duration - Number(x.renderStart) : 0;
      return Math.round(Math.min(e.duration, script + render) * 10) / 10;
    };
    const rec = (e: PerformanceEntry): Rec => {
      const x = e as PerformanceEntry & Record<string, unknown>;
      const base = {
        entryType: e.entryType,
        href: location.href,
        startTime: e.startTime,
        duration: e.duration,
      };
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
          owned: ownedOf(e),
          blockingDuration: Number(x.blockingDuration ?? 0),
          renderStart: Number(x.renderStart ?? 0),
          styleAndLayoutStart: Number(x.styleAndLayoutStart ?? 0),
          scripts,
        };
      }
      const a = (x.attribution as Array<Record<string, unknown>> | undefined)?.[0];
      return a
        ? {
            ...base,
            name: e.name,
            owned: e.duration,
            container: {
              type: String(a.containerType ?? ""),
              src: String(a.containerSrc ?? ""),
              name: String(a.containerName ?? ""),
            },
          }
        : { ...base, name: e.name, owned: e.duration };
    };
    // `ownedTop` is the entry `ownedMax` came from, kept even when `keep` longer ones push it out of `kept`, so T-MO-08's
    // reading can always name its entry.
    let ownedTop: Rec | undefined;
    // Every entry over 50 ms, for `settle` (`kept` holds only the `keep` longest, which can leave a longtask's frame out).
    const all: Rec[] = [];
    const state = {
      max: 0,
      ownedMax: 0,
      kept: [] as Rec[],
      take: (e: PerformanceEntry) => {
        state.max = Math.max(state.max, e.duration);
        if (e.duration <= 50) return;
        const r = rec(e);
        all.push(r);
        state.kept.push(r);
        state.kept.sort((p, q) => q.duration - p.duration);
        state.kept.length = Math.min(state.kept.length, keep);
      },
      // `ownedAll` in e2e/long-task-attribution.mjs (#1599), which can't be imported here: a longtask that ran inside a
      // long animation frame of this document owns what that frame owns (its scripts and render), not its whole
      // duration; one with no frame around it keeps its duration. Then `ownedMax` is the longest owned time of all.
      settle: () => {
        const at = (r: Rec) => r.startTime as number;
        for (const r of all) {
          if (r.entryType === "long-animation-frame") continue;
          // Only a task of this document itself (`ownTask`): one in an iframe keeps its duration. A cross-origin live
          // frame's task comes with container "window" and name "cross-origin-descendant", so the name decides.
          if (r.name && r.name !== "self") continue;
          const c = (r.container as { type?: string } | undefined)?.type;
          if (c && c !== "window") continue;
          const f = all.find((x) => x.entryType === "long-animation-frame" && at(x) <= at(r) + 1 && at(x) + x.duration >= at(r) + r.duration - 1);
          if (f) {
            r.owned = f.owned;
            r.paired = true;
          }
        }
        state.ownedMax = 0;
        ownedTop = undefined;
        // A paired longtask ties with its frame: the frame is the top, as it names the scripts (#416).
        for (const r of all)
          if (!r.paired && (r.owned as number) > state.ownedMax) {
            state.ownedMax = r.owned as number;
            ownedTop = r;
          }
      },
      top: () => ownedTop,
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
const longTasksStop = async (doc: Doc) => (await longTasksEnd(doc)).max;
/**
 * T-MO-08's `longTasksStop` (#1135): the longest time the page owned in one task or frame, ms (`owned` in
 * e2e/long-task-attribution.mjs), not the frame's whole duration. The reading's entry is in `longTaskRecords`.
 * It lets the gesture's last frame end first (`frameEnd`, #1599): a long animation frame is reported only once its
 * render is done, after the `longtask` that ran in it, so without that wait `settle` can't pair a longtask with its
 * frame. On #1719's CI run a 62 ms longtask was read raw although it sat in a 162.1 ms frame owning 2.9 ms: the frame
 * arrived after the round's `takeRecords`, in the next round's observer.
 */
const motionTasksStop = async (doc: Doc) => (await longTasksEnd(doc, true)).owned;
const longTasksEnd = async (doc: Doc, frameEnd = false) => {
  const {
    max,
    owned: ownedMax,
    kept,
  } = await doc.evaluate(async (frameEnd) => {
    // Two animation frames: the frame the gesture ended in has rendered, so its long-animation-frame entry is queued
    // for `takeRecords`. A hidden page runs no animation frames, hence the 1 s cap.
    if (frameEnd)
      await new Promise<void>((done) => {
        const cap = setTimeout(done, 1000);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(cap);
            done();
          }),
        );
      });
    const w = window as unknown as {
      __lt?: {
        obs: PerformanceObserver;
        max: number;
        ownedMax: number;
        take: (e: PerformanceEntry) => void;
        settle: () => void;
        top: () => unknown;
        kept: unknown[];
      };
    };
    const state = w.__lt;
    if (!state) throw new Error("no long-task observer in this document");
    for (const e of state.obs.takeRecords()) state.take(e);
    state.obs.disconnect();
    state.settle();
    delete w.__lt;
    const top = state.top();
    return { max: state.max, owned: state.ownedMax, kept: top && !state.kept.includes(top) ? [...state.kept, top] : state.kept };
  }, frameEnd);
  longTaskRecords.push(...(kept as LongTaskEntry[]));
  return { max, owned: ownedMax };
};

/**
 * `hoverV2` and `hoverFramesV2` (#416, SY-6 "hover outline follows the pointer: 1 frame", on the new editor): the new
 * editor draws the hover outline in its own layer in the editor's page (`editor-hover`, placed in a rAF
 * callback, packages/editor/src/overlay/OverlayLayer.tsx), with no performance mark. So a MutationObserver on that node
 * takes the time and the animation frame its attributes change in, from the first pointermove since the last change:
 * `ms` is the move's event time to then, `frames` counts animation frames from the move (the counting loop registers
 * its next callback a frame ahead, so it runs first in every frame: 1 is the frame after the move). Undone by
 * `hoverV2Stop`.
 */
const hoverV2Start = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __hv?: unknown };
    if (w.__hv) throw new Error("the new editor's hover is already being timed");
    const node = document.querySelector('[data-testid="editor-hover"]');
    if (!node) throw new Error("no editor-hover node");
    const s = {
      n: 0,
      on: true,
      at: undefined as undefined | { t: number; n: number },
      ms: [] as number[],
      frames: [] as number[],
    };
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
    const w = window as unknown as {
      __hv?: { s: { ms: number[]; frames: number[] }; stop: () => void };
    };
    const h = w.__hv;
    if (!h) return { ms: [] as number[], frames: [] as number[] };
    h.stop();
    delete w.__hv;
    return { ms: h.s.ms, frames: h.s.frames };
  });

/**
 * `frame40x8` and `longTask40x8` (#416, SY-6 "pan and zoom, 40 frames, 8 live: 60 fps"; E03-Canvas › Done when): the
 * new editor (@inspa/editor) keeps at most this many frames live (SH-3, packages/editor/src/lod.ts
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

/** The long-task rows' statistic: the longest of all its gestures' longest tasks (0 for none). */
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
      const w = window as unknown as {
        __click?: { down?: number; shown?: number };
        __clickObs?: MutationObserver;
      };
      w.__clickObs?.disconnect();
      const done = () => (document.querySelector(sel) !== null) === present;
      if (done()) throw new Error(`before the click, ${sel} is already ${present ? "there" : "gone"}`);
      const c: { down?: number; shown?: number } = {};
      w.__click = c;
      window.addEventListener(on, (e) => (c.down = e.timeStamp), {
        capture: true,
        once: true,
      });
      const obs = new MutationObserver(() => {
        if (c.down === undefined || c.shown !== undefined || !done()) return;
        obs.disconnect();
        c.shown = 0;
        requestAnimationFrame(() => (c.shown = performance.now()));
      });
      w.__clickObs = obs;
      obs.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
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
        const c = await page.evaluate(
          () =>
            (
              window as unknown as {
                __click?: { down?: number; shown?: number };
              }
            ).__click,
        );
        seen = JSON.stringify(c);
        if (!c?.down || !c.shown) return false;
        ms = c.shown - c.down;
        return true;
      },
      {
        timeout: 10_000,
        intervals: [5],
        message: `the click (${what}) made its visible change`,
      },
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

test("the editor, the daemon and the edit loop stay within the speed budgets", async ({ browser, page }) => {
  // Up to `rounds` rounds of every metric.
  test.setTimeout(420_000 * rules.rounds);
  await page.setViewportSize({ width: 1440, height: 900 });
  const results: Result[] = [];
  /**
   * Measure the budget `key`: rounds of `sample`, each one's p95 (or `stat`: devToCanvas has too few samples for a
   * p95 and takes their median); the median of the rounds is judged.
   */
  /**
   * `by` is the value a long-task row's entries stand for when its round is attributed (`attributed`): an entry's whole
   * duration, or for a row that reads `motionTasksStop` (`longTaskV2`, #1431) the time the page owned in it.
   */
  const metric = async (key: string, sample: () => Promise<number[]>, stat: (values: number[]) => number = p95, by?: (e: LongTaskEntry) => number) => {
    const b = config.budgets[key]!;
    results.push(
      await measureMetric(
        {
          key,
          label: b.label,
          budget: b.p95,
          slack: b.slack,
          enforce: b.enforce,
          unit: b.unit,
        },
        async () => {
          longTaskRecords.length = 0;
          const values = await sample();
          const value = stat(values);
          // A long-task row's round over 50 ms: which entry it read, and the script that ran in it (#416).
          const a = attributed(longTaskRecords, value, by);
          longTaskRecords.length = 0;
          const line = a && (by ? `owned ${value} ms; ${attributionLine(a)}` : attributionLine(a));
          return {
            value,
            samples: values.length,
            ...(a ? { detail: { line: line!, data: a } } : {}),
          };
        },
      ),
    );
  };

  // SY-6's rows on the editor (#416; master doc › E14-System › SY-6, E03-Canvas › Done when): the hover outline (ms and
  // frames), any click to a visible change and the longest task during hover and drag. On this file's `inspa` and demo
  // (one `/` screen), opened in a tab of its own. The camera is at 75% (⌘0 then ⌘−: the frame's top-left at 40, 60), the frame live and loaded, its box tree in the
  // overlay layer. Reported only until main's perf runs give them a baseline.
  await test.step("new editor: hover, click, long tasks during hover and drag, composer suggestions", async () => {
    const tab = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await tab.goto(new URL("/", baseUrl).toString());
      await expect(tab.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
      const iframe = tab.locator("iframe.ed-app");
      await expect(iframe).toHaveAttribute("data-loaded", "", {
        timeout: 60_000,
      });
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
        // V3-08: the tools are the capsule's first segment (once #883's island 8 px left of it): step beside the whole capsule.
        const comp = await tab.getByTestId("composer").boundingBox();
        const tools = await tab.getByTestId("composer-tools-island").boundingBox();
        const c =
          comp && tools
            ? {
                x: Math.min(tools.x, comp.x),
                y: comp.y,
                width: comp.x + comp.width - Math.min(tools.x, comp.x),
                height: comp.height,
              }
            : comp;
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

      // Hover: moves between New invoice and Export, counted across rounds (WARMUP + SAMPLES is odd, so a per-round `i`
      // would start round 2 on the target round 1 ended on: that move goes nowhere and no hover is measured).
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

      // Any click → visible change: the zoom menu open and closed from the zoom % (V3-05 moved the minimap's button into
      // that menu; the button's pressed fill changes on the click), the frame selected by its header, the selection
      // cleared on empty canvas, in turn (pointerdown → the frame that paints it, armVisibleClick).
      const menuOn = '[data-testid="editor-zoom-pct"][aria-expanded="true"]';
      const selectedFrame = '[data-testid="editor-frame"][data-selected]';
      const header = tab.getByTestId("editor-frame-header").first();
      const startsOn = (await tab.locator(menuOn).count()) > 0;
      const toggle = {
        sel: menuOn,
        where: () => centre(tab.getByTestId("editor-zoom-pct")),
      };
      const clicks = [
        { ...toggle, present: !startsOn },
        { ...toggle, present: startsOn },
        {
          sel: selectedFrame,
          present: true,
          where: async () => ({
            x: (await header.boundingBox())!.x + 10,
            y: (await centre(header)).y,
          }),
        },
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
      await expect(tab.locator(menuOn)).toHaveCount(startsOn ? 1 : 0);

      // Long tasks during hover and drag: the editor page's observer (as `longTask40x8`), checked first to see an 80 ms
      // task in the page and in the live frame, so a 0 is a real "none over 50 ms". In turn: a hover across the live
      // app, a marquee drag from empty canvas into the frame, and a middle-button drag pan there and back.
      // It reads the time the page owns in a task or frame (`motionTasksStop`, as T-MO-08 does since #1135), not a long
      // animation frame's whole duration (#1431): the rounds over 50 ms on CI that were attributed were frames of
      // 123-193 ms with 0 ms of script, ~1 ms of render and a blocking duration of 0, so no task over 50 ms ran in either document (a task in
      // the live frame shows here as a `longtask` of its own and a blocking duration over 0, which the 80 ms check
      // below sees); the rest of such a frame is the main thread idle while the frame waited for its rendering
      // opportunity (the runner's compositor or vsync running late), which a main-thread heartbeat confirmed locally.
      // A `longtask` still counts whole, and a frame's scripts and render (forced layout included) still count.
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
          await motionTasksStop(tab),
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
            out.push(await motionTasksStop(tab));
          }
          return out.slice(-SAMPLES);
        },
        longestOf,
        (e) => e.owned ?? owned(e),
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

  // Direct edit written, direct edit visible and first agent sign (#1414; master doc › ARCH-Target, Budgets: "direct
  // edit written to the file ≤ 300 ms", "direct edit visible (optimistic) ≤ 100 ms", "first sign an agent is working
  // ≤ 1 s"; E14-System › SY-6 "agent shows its plan or first step: 1 s"), rebuilt on the editor after #885 removed the
  // classic editor's rows. In a fresh tab on this file's `inspa`.
  // `written`: the Inspector's Props menu for the Export button's `variant` (IN-5, a direct edit through
  // `/api/prop-edit`), flipped between primary and secondary: from the select's `change` event (its time on the wall
  // clock Node reads, not timeOrigin + timeStamp, #1599) to the first read of InvoicesPage.tsx, polled from Node every
  // 2 ms, that holds the new call site. `agentSign`: a prompt sent from the composer on a selected StatusPill (fake agent): from Enter's keydown
  // to the frame that paints the run's card in the runs stack (packages/editor/src/runs, `run-card`), each run left to
  // land before the next; the median of a few prompts, as each one is a whole agent run. `editVisible` is described
  // where it is measured, below. All three are enforced since #1414's part 3 (perf-budgets.json gives the baseline).
  await test.step("direct edit written, direct edit visible and first agent sign", async () => {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await tab.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
      await tab.goto(new URL("/", baseUrl).toString());
      await expect(tab.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
      const iframe = tab.locator("iframe.ed-app").first();
      await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
      const live = tab.frameLocator("iframe.ed-app").first();
      await expect(live.getByRole("button", { name: "Export" }).first()).toBeVisible({ timeout: 60_000 });
      await expect(tab.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
      /** Hover then click an element of the live frame, once the overlay names it `name`. */
      const pickInApp = async (l: Locator, name: string) => {
        const f = await iframe.evaluate((el: HTMLIFrameElement) => {
          const r = el.getBoundingClientRect();
          return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
        });
        const r = await l.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        });
        const p = { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
        await tab.mouse.move(p.x, p.y);
        await expect(tab.getByTestId("editor-hover")).toHaveAttribute("data-name", name);
        await tab.mouse.down();
        await tab.mouse.up();
      };

      const file = join(app, "src/billing/InvoicesPage.tsx");
      const callSite = (v: string) => `<Button variant="${v}">Export</Button>`;
      expect(readFileSync(file, "utf8")).toContain(callSite("secondary"));
      await pickInApp(live.locator(".btn--secondary").first(), "Button");
      const menu = tab.getByTestId("editor-props").locator('[data-prop="variant"]').getByRole("combobox", { name: "variant" });
      await expect(menu).toHaveValue("secondary", { timeout: 15_000 });
      let current = "secondary";
      let lostFlips = 0;
      /** Page clock (timeOrigin + now) minus wall clock, ms, per flip: what timing `written` on the page's clock would add. */
      const skews: number[] = [];
      let propsReadAt = Date.now();
      const onProps = (r: { url(): string }) => {
        if (r.url().includes("/api/props?")) propsReadAt = Date.now();
      };
      tab.on("request", onProps);
      tab.on("response", onProps);
      /** One direct edit: the menu flipped, then ms from its change event to the file holding the new value. */
      const writeOnce = async () => {
        const next = current === "secondary" ? "primary" : "secondary";
        // A flip made while the Inspector replaces its row (its re-read after the last write's hot reload) is lost:
        // no write is sent. Such a flip is made again, and timed from the change that was sent.
        let wrote: ReturnType<typeof tab.waitForResponse> | undefined;
        for (let attempt = 0; !wrote; attempt++) {
          await tab.evaluate(() => {
            const w = window as unknown as { __written?: number; __skew?: number };
            delete w.__written;
            // On Node's clock (#1599): the end is Node's Date.now(), and the page's timeOrigin + timeStamp can sit a fixed
            // few hundred ms off the wall clock (Chromium anchors it to the monotonic clock once; the VM's wall clock moves
            // after). So the event time is the wall clock now minus how long ago the event was; the skew is reported.
            window.addEventListener(
              "change",
              (e) => {
                const now = performance.now();
                const wall = Date.now();
                w.__written = wall - (now - e.timeStamp);
                w.__skew = performance.timeOrigin + now - wall;
              },
              { capture: true, once: true },
            );
          });
          const sent = tab.waitForRequest((r) => r.url().includes("/api/prop-edit"), { timeout: 2_000 });
          const res = tab.waitForResponse((r) => r.url().includes("/api/prop-edit"), { timeout: 15_000 });
          res.catch(() => undefined);
          await menu.selectOption(next);
          if (
            await sent.then(
              () => true,
              () => false,
            )
          )
            wrote = res;
          else if (attempt >= 3) throw new Error(`the Inspector sent no write for variant ${next} in ${attempt + 1} tries`);
          else lostFlips++;
        }
        const want = callSite(next);
        const deadline = Date.now() + 10_000;
        let at = 0;
        while (!at) {
          if (readFileSync(file, "utf8").includes(want)) at = Date.now();
          else if (Date.now() > deadline) {
            const res = await wrote.catch(() => undefined);
            throw new Error(`the direct edit to ${next} was not written to InvoicesPage.tsx (prop-edit: ${res?.status()} ${await res?.text()})`);
          } else await new Promise((r) => setTimeout(r, 2));
        }
        const { start, skew } = await tab.evaluate(() => {
          const w = window as unknown as { __written?: number; __skew?: number };
          return { start: w.__written, skew: w.__skew };
        });
        expect(start, "the select's change event was seen").toBeDefined();
        if (skew !== undefined) skews.push(skew);
        const res = await wrote;
        expect(res.ok(), `prop-edit to ${next}: ${await res.text()}`).toBe(true);
        current = next;
        // Settled before the next flip: the live frame shows the new variant (the app hot-reloaded the write) and the
        // Inspector reads it back (the next write's `expect` must be the file's value).
        await expect(live.locator(`.btn--${next}`, { hasText: "Export" })).toHaveCount(1, { timeout: 15_000 });
        await expect(menu).toHaveValue(next, { timeout: 15_000 });
        // After a write the Inspector reads the call site again (`/api/props`), and again once the hot reload has
        // re-resolved the selection; a flip while its row is being replaced is lost. Wait until those reads are done.
        await expect.poll(() => Date.now() - propsReadAt, { timeout: 15_000, intervals: [50] }).toBeGreaterThan(400);
        await expect(menu).toHaveValue(next, { timeout: 15_000 });
        return at - start!;
      };
      await metric("written", async () => {
        const out: number[] = [];
        for (let i = 0; i < WARMUP + SAMPLES; i++) out.push(await writeOnce());
        return out.slice(-SAMPLES);
      });
      if (current !== "secondary") await writeOnce();
      if (skews.length)
        console.log(
          `written: the page's clock (timeOrigin + now) read ${Math.round(Math.min(...skews))} to ${Math.round(Math.max(...skews))} ms off the wall clock (taken out)`,
        );
      if (lostFlips) console.log(`written: ${lostFlips} flips of the Inspector's menu sent no write and were made again`);
      expect(readFileSync(file, "utf8")).toContain(callSite("secondary"));

      // `editVisible` (#1414; ARCH-Target "direct edit visible (optimistic) ≤ 100 ms"; `clickV2` is click to selection,
      // not an edit landing in the frame): the Design tab's spacing X field on a selected StatusPill, stepped with ↑ and
      // ↓ in turn (V3-07: a step previews at once, `inspa:style-preview` to the frame; nothing is written until ↵). From
      // the key's keydown in the editor (epoch time) to the animation frame after the live frame's pill has the new
      // computed padding (the frame that paints it, as `armVisibleClick` ends), also in epoch time. Esc after the last
      // step drops the preview, so the file is never touched.
      await tab.keyboard.press("Escape");
      const pill = live.locator(".invoice-table .pill--overdue").first();
      await pickInApp(pill, "StatusPill");
      await expect(tab.getByTestId("editor-inspector")).toHaveAttribute("data-state", "open", { timeout: 15_000 });
      const spacingHead = tab.getByTestId("editor-design-spacing-head");
      await expect(spacingHead).toBeVisible({ timeout: 15_000 });
      if ((await spacingHead.getAttribute("aria-expanded")) !== "true") await spacingHead.click();
      await expect(spacingHead).toHaveAttribute("aria-expanded", "true");
      const padX = tab.getByTestId("editor-field-pad-x").locator("input");
      await padX.focus();
      const appFrame = (await (await iframe.elementHandle())!.contentFrame())!;
      const pillSel = ".invoice-table .pill--overdue";
      const pillSource = () => ["src/components/StatusPill.tsx", "src/components/StatusPill.css"].map((f) => readFileSync(join(app, f), "utf8")).join("\n");
      const sourceBefore = pillSource();
      let up = true;
      const visibleOnce = async () => {
        await expect(padX).toBeFocused();
        const before = await appFrame.evaluate((sel) => {
          const w = window as unknown as { __edit?: { shown?: number }; __editObs?: MutationObserver };
          w.__editObs?.disconnect();
          const el = document.querySelector(sel)!;
          const from = getComputedStyle(el).paddingLeft;
          const c: { shown?: number } = {};
          w.__edit = c;
          const obs = new MutationObserver(() => {
            if (c.shown !== undefined || getComputedStyle(el).paddingLeft === from) return;
            obs.disconnect();
            c.shown = 0;
            requestAnimationFrame(() => (c.shown = performance.timeOrigin + performance.now()));
          });
          w.__editObs = obs;
          obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
          return from;
        }, pillSel);
        await tab.evaluate(() => {
          const w = window as unknown as { __editDown?: number };
          delete w.__editDown;
          window.addEventListener("keydown", (e) => (w.__editDown = performance.timeOrigin + e.timeStamp), { capture: true, once: true });
        });
        await tab.keyboard.press(up ? "ArrowUp" : "ArrowDown");
        up = !up;
        let shown = 0;
        await expect
          .poll(async () => (shown = await appFrame.evaluate(() => (window as unknown as { __edit?: { shown?: number } }).__edit?.shown ?? 0)), {
            timeout: 10_000,
            intervals: [5],
            message: `the step from padding ${before} showed in the live frame`,
          })
          .toBeGreaterThan(0);
        const down = await tab.evaluate(() => (window as unknown as { __editDown?: number }).__editDown);
        expect(down, "the step's keydown was seen").toBeDefined();
        // Let the Inspector take the frame's fresh computed style before the next step.
        await tab.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 30))));
        return shown - down!;
      };
      await metric("editVisible", async () => {
        const out: number[] = [];
        for (let i = 0; i < WARMUP + SAMPLES; i++) out.push(await visibleOnce());
        return out.slice(-SAMPLES);
      });
      // Esc mid-edit reverts the field and drops the preview: the pill is back as it was and its file never changed.
      await tab.keyboard.press("Escape");
      await expect.poll(pillSource).toBe(sourceBefore);

      await tab.keyboard.press("Escape");
      await pickInApp(live.locator(".pill").first(), "StatusPill");
      const stack = tab.getByTestId("runs-stack");
      const input = tab.getByTestId("composer-input");
      let prompts = 0;
      const failedBefore = Number((await stack.getAttribute("data-failed")) ?? 0);
      const signOnce = async () => {
        const landed = Number((await stack.getAttribute("data-landed")) ?? 0);
        await input.click();
        await expect(input).toBeFocused();
        await tab.keyboard.type(`Softer pill ${++prompts}`);
        // The cards already there are marked, so the sign armed is this run's new card.
        await tab.evaluate(() => {
          document.querySelectorAll('[data-testid="run-card"]').forEach((el) => el.setAttribute("data-perf-seen", ""));
        });
        const edit = tab.waitForRequest((q) => q.url().endsWith("/api/edit") && q.method() === "POST");
        await armVisibleClick(tab, '[data-testid="run-card"]:not([data-perf-seen])', true, "keydown");
        await tab.keyboard.press("Enter");
        const ms = await visibleClickMs(tab, `prompt ${prompts} → its run card`);
        const body = (await edit).postDataJSON() as { selection: { component?: string } };
        expect(body.selection.component, "the prompt is anchored on the selected StatusPill").toBe("StatusPill");
        await expect(stack).toHaveAttribute("data-landed", String(landed + 1), { timeout: 60_000 });
        return ms;
      };
      await metric(
        "agentSign",
        async () => {
          const out: number[] = [];
          for (let i = 0; i < DEV_WARMUP + DEV_STARTS; i++) out.push(await signOnce());
          return out.slice(-DEV_STARTS);
        },
        median,
      );
      await expect(stack).toHaveAttribute("data-failed", String(failedBefore));
    } finally {
      await tab.close();
    }
  });

  // Edit overhead (#1372): what Inspa adds around the agent. Fake-agent edits through the real edit API
  // (the page stays open, so the app hot-reloads each one); each session step's `timing` says when the edit
  // was queued, when the agent started and finished and when the step was recorded. Last, because it edits a file.
  // Every round makes the same edits (#1599). An edit whose value is one of the demo's spacing tokens (src/tokens.css:
  // 4, 8, 12, 16, 24, 32, 48 px) takes longer to record than one that is not (about +130 ms on a quiet machine, up to
  // +1 s on a loaded one; #1969). Rounds that counted 1 px, 2 px... upwards held six token values among round 1's
  // samples, one in round 2 and none in round 3, so round 1 alone read 780 to 1300 ms while the others read about 250,
  // and the median judged different work in each round. `editOverhead` now repeats the same off-token values every round; the token path is
  // its own row, `editOverheadToken`, reported only until main's perf runs give it a baseline.
  await test.step("edit overhead around the agent", async () => {
    const file = "src/billing/InvoiceTable.tsx";
    const line =
      readFileSync(join(app, file), "utf8")
        .split(/\r?\n/)
        .findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
    expect(line).toBeGreaterThan(0);
    const tokenPx = new Set([...readFileSync(join(app, "src/tokens.css"), "utf8").matchAll(/--space-[\w-]+:\s*(\d+)px/g)].map((m) => Number(m[1])));
    expect(tokenPx.size, "the demo's spacing tokens").toBeGreaterThan(1);
    /** One round's values: distinct, so every edit changes the file, and the last differs from the next round's first. */
    const offToken: number[] = [];
    for (let v = 1; offToken.length < WARMUP + SAMPLES; v++) if (!tokenPx.has(v)) offToken.push(v);
    const onToken = [...tokenPx].sort((a, b) => a - b);
    const headers = { origin: new URL(baseUrl).origin };
    let edits = 0;
    /** One fake-agent edit setting the cell's padding to `px`: its overhead, and its split for the log. */
    const editOnce = async (px: number, t0: number) => {
      edits++;
      const res = await page.request.post(new URL("/api/edit", baseUrl).toString(), {
        headers,
        data: {
          selection: {
            src: `${file}:${line}:11`,
            component: "InvoiceTable",
          },
          prompt: `- padding: ${px}px`,
        },
      });
      expect(res.status(), await res.text()).toBe(200);
      const { session } = (await (await page.request.get(new URL("/api/session", baseUrl).toString())).json()) as {
        session: {
          steps: Array<{
            prompt?: string;
            timing?: {
              agentStartedMs: number;
              agentFinishedMs: number;
              doneMs: number;
            };
          }>;
        };
      };
      const step = session.steps.at(-1)!;
      expect(step.prompt, "the last step is this edit's (it changed the file)").toBe(`- padding: ${px}px`);
      const t = step.timing!;
      return {
        value: t.doneMs - (t.agentFinishedMs - t.agentStartedMs),
        split: `${px}px ${Math.round(t.agentStartedMs)}+${Math.round(t.doneMs - t.agentFinishedMs)}@${((Date.now() - t0) / 1000).toFixed(1)}`,
      };
    };
    /** A round of `n` edits through `values`; logs every edit, warm-ups first, then returns the last `keep`. */
    const round = async (key: string, values: (i: number) => number, n: number, keep: number) => {
      const out: number[] = [];
      const split: string[] = [];
      const t0 = Date.now();
      for (let i = 0; i < n; i++) {
        const e = await editOnce(values(i), t0);
        out.push(e.value);
        split.push(e.split);
      }
      // Where in a round the slow edits fall, and on which side of the agent's run: value, queued → agent started +
      // agent finished → step recorded, @ seconds into the round.
      console.log(`${key} round, edits ${edits - n + 1} to ${edits}: ${out.map((v) => Math.round(v)).join(" ")}`);
      console.log(`${key} round split: ${split.join(" ")}`);
      return out.slice(-keep);
    };
    await metric("editOverhead", () => round("editOverhead", (i) => offToken[i]!, WARMUP + SAMPLES, SAMPLES));
    // Consecutive values differ (the tokens cycle), so each edit changes the file.
    await metric("editOverheadToken", () => round("editOverheadToken", (i) => onToken[i % onToken.length]!, WARMUP + TOKEN_SAMPLES, TOKEN_SAMPLES));
  });

  // First frame after opening Ledgerly within 1.5 s (#416, master doc › E14-System › SY-6; E03-Canvas › SH-6 and Done
  // when): the new editor opened on the demo by this file's `inspa`, whose app is already running, in a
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
          const tab = await browser.newPage({
            viewport: { width: 1440, height: 900 },
          });
          try {
            await tab.addInitScript(firstFrameProbe, SKELETON_MS);
            await tab.goto(new URL("/", baseUrl).toString());
            await tab.waitForFunction(() => (window as unknown as { __ff: { shown?: number } }).__ff.shown !== undefined, null, {
              timeout: 60_000,
            });
            const f = await tab.evaluate(
              () =>
                (
                  window as unknown as {
                    __ff: {
                      live: number;
                      tick?: number;
                      skeleton?: number;
                      snapshot?: boolean;
                      loaded: number;
                      shown: number;
                    };
                  }
                ).__ff,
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

  // The first frame on a COLD start (#1454; SY-6, SH-6), next to the warm row above: each open is a new user's first
  // one, on a fresh copy of the demo with no Vite cache, no saved canvas and a fresh `inspa` (e2e/perf-cold-start.ts
  // says what is read and why). The warm row's opens never hit that path, so audit #1417 saw 6+ s of white boxes
  // (#1419) while it passed. `firstFrameCold` is navigation start to the frame that paints the first loaded tile or
  // app of the canvas the open settles on; `whiteBoxCold` is the longest stretch with frames on the canvas and none
  // showing content or a skeleton (SH-6: a skeleton by 300 ms). Both are the median of COLD_OPENS opens (each a whole
  // start, so no warm-up), read from the same opens, and reported only until #1419 lands and ten main runs fit
  // (perf-budgets.json). A cold open costs a whole start, so they run only where INSPA_PERF_COLD is set: main-e2e's
  // perf job, not a pull request's.
  if (process.env.INSPA_PERF_COLD) {
    await test.step("first frame after opening Ledgerly on a cold start (new editor)", async () => {
      const coldRound = async () => {
        const shown: number[] = [];
        const white: number[] = [];
        for (let i = 0; i < COLD_OPENS; i++) {
          const o = await coldOpen(browser);
          console.log(coldLine(i + 1, o));
          shown.push(o.shown);
          white.push(o.whiteBox);
        }
        return { shown, white };
      };
      // `whiteBoxCold` takes the white boxes of `firstFrameCold`'s rounds, in order; a round more than those opens again.
      const whiteRounds: number[][] = [];
      await metric(
        "firstFrameCold",
        async () => {
          const r = await coldRound();
          whiteRounds.push(r.white);
          return r.shown;
        },
        median,
      );
      await metric("whiteBoxCold", async () => whiteRounds.shift() ?? (await coldRound()).white, median);
    });
  }

  // Pan and zoom with 40 frames, 8 live, at 60 fps, and no task over 50 ms during a camera move (#416, master doc ›
  // E14-System › SY-6; E03-Canvas › Done when, both bullets of its first column): the new editor, whose
  // level of detail (SH-3) keeps at most 8 frames live, on its own `inspa` and copy of the demo seeded with the same 40
  // screens (e2e/canvas-screens.mjs). Snapshot tiles from the fake source (`?snapshots=fake`), standing in for the engine's (#314),
  // so frames off the budget draw a picture as SH-3 has them. The camera is put at about 70%, where 16 frames are in
  // reach and 8 are live, and every live frame has loaded before anything is timed. `frame40x8` is the p95 of the rAF
  // intervals of a pan there and back and a zoom out and in; `longTask40x8` is the longest task of 40 of
  // those gestures in turn, each watched by a `longtask` observer in the editor's page (`longTasksStart`), which also
  // sees the live frames' tasks: checked first, so a 0 is a real "none over 50 ms". `frame40x8` is enforced since
  // main's perf runs gave it a baseline (#416, part 5); `longTask40x8` is not until they give it one.
  await test.step("canvas pan/zoom with 40 frames, 8 live (new editor)", async () => {
    const dir = makeDemoCopy(".e2e-perf-40x8-");
    let child: ChildProcess | undefined;
    const tab = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      seedWorkspace(dir, canvasWorkspace(MANY_SCREENS));
      const started = await startInspa(dir);
      child = started.child;
      await tab.goto(new URL("/?snapshots=fake", started.url).toString());
      await expect(tab.getByTestId("editor-frame")).toHaveCount(MANY_SCREENS, {
        timeout: 30_000,
      });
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
  // in-repo stand-in for Cloud's editor-presence room: the number is inspa's side (editor A's canvas → inspa's relay →
  // the room → the relay → editor B, painted), not Cloud's network. The clock starts at the pointermove on A's canvas
  // and stops at the first animation frame in B's page where A's cursor (`editor-peer-cursor`, PeerCursors.tsx) has
  // left the point it was on. The editor sends a pointer only from bare canvas (one over a live frame goes to the app's
  // document, and leaving the canvas sends none), so both points are checked to be bare canvas. Both tabs have reduced
  // motion, so the cursor lands in one frame: the spring's easing is not in the number (the budget is arrival). Moves
  // are spaced past the editor's 50 ms pointer throttle, so each one is sent at once.
  await test.step("teammate cursor, end to end through the presence relay", async () => {
    const room = await startFakePresenceRoom();
    const dir = makeDemoCopy(".e2e-perf-room-");
    seedWorkspace(dir);
    let child: ChildProcess | undefined;
    try {
      const started = await startInspa(dir, room.env);
      child = started.child;
      const tabs: Page[] = [];
      for (let i = 0; i < 2; i++) {
        const tab = await browser.newPage({
          viewport: { width: 1440, height: 900 },
          reducedMotion: "reduce",
        });
        tabs.push(tab);
        await tab.goto(new URL("/", started.url).toString());
        await expect(tab.getByTestId("editor")).toBeVisible({
          timeout: 30_000,
        });
        await expect(tab.locator("iframe.ed-app").first()).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
      }
      const [a, b] = tabs as [Page, Page];
      try {
        await expect.poll(() => room.members(), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
        // Two points on bare canvas in A, at least 150 px apart: the camera zoomed out (⌘0 then ⌘− four times) so the
        // frame leaves canvas free beside it, then the first such pair on a 40 px grid over the canvas's middle (islands and panels sit along its
        // edges, and some only show once there is activity), each checked as the click rows' `emptyCanvas` checks its
        // point (the canvas under it, no frame, island or control).
        await a.keyboard.press("Control+0");
        await expect(a.getByTestId("editor-zoom-pct")).toHaveText("100%");
        for (let i = 0; i < 4; i++) {
          const before = await a.getByTestId("editor-zoom-pct").textContent();
          await a.keyboard.press("Control+-");
          await expect(a.getByTestId("editor-zoom-pct")).not.toHaveText(before ?? "");
        }
        // The scan is polled (#1021): the zoom label changes before the camera and the frame's box have settled, and an
        // island or panel can sit over the middle for a moment, so one scan could find nothing (run 46498651199). A pair
        // counts only once it is still bare two animation frames later, i.e. the layout under it has settled.
        let points: Array<{ x: number; y: number }> = [];
        await expect
          .poll(
            async () => {
              points = await a.evaluate(async () => {
                const isBare = (x: number, y: number) => {
                  const el = document.elementFromPoint(x, y);
                  return (
                    !!el?.closest('[data-testid="editor-canvas"]') &&
                    !el.closest(".ed-frame") &&
                    !el.closest('button, input, textarea, [role="toolbar"], [data-testid="composer"]')
                  );
                };
                const canvas = document.querySelector('[data-testid="editor-canvas"]')!.getBoundingClientRect();
                const bare: Array<{ x: number; y: number }> = [];
                for (let y = canvas.top + 160; y < canvas.bottom - 160; y += 40) {
                  for (let x = canvas.left + 320; x < canvas.right - 320; x += 40) {
                    if (isBare(x, y)) bare.push({ x, y });
                  }
                }
                const first = bare[0];
                const second = first && bare.find((p) => Math.hypot(p.x - first.x, p.y - first.y) >= 150);
                if (!first || !second) return [];
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                return isBare(first.x, first.y) && isBare(second.x, second.y) ? [first, second] : [];
              });
              return points.length;
            },
            { message: "two points on bare canvas in editor A", timeout: 15_000, intervals: [100, 250, 500] },
          )
          .toBe(2);
        // A's cursor shows up in B once A is watched and has moved (re-moved until it does).
        let moves = 0;
        const cursorB = b.getByTestId("editor-peer-cursor");
        await expect(async () => {
          const p = points[moves++ % 2]!;
          await a.mouse.move(p.x, p.y);
          await expect(cursorB).toHaveCount(1, { timeout: 1_000 });
        }).toPass({ timeout: 20_000 });
        await a.waitForTimeout(300);
        // A's page: the epoch time of every pointermove. B's page: the epoch time of every animation frame where the
        // cursor's box moved.
        await a.evaluate(() => {
          const w = window as unknown as { __tcMoves: number[] };
          w.__tcMoves = [];
          addEventListener("pointermove", (e) => w.__tcMoves.push(performance.timeOrigin + e.timeStamp), { capture: true, passive: true });
        });
        await b.evaluate(() => {
          const w = window as unknown as { __tcSeen: number[] };
          w.__tcSeen = [];
          let last = "";
          const tick = () => {
            const el = document.querySelector('[data-testid="editor-peer-cursor"]');
            const r = el?.getBoundingClientRect();
            const at = r ? `${Math.round(r.left)},${Math.round(r.top)}` : "";
            if (at && last && at !== last) w.__tcSeen.push(performance.timeOrigin + performance.now());
            if (at) last = at;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        const read = (p: Page, key: string) => p.evaluate((k) => (window as unknown as Record<string, number[]>)[k] ?? [], key);
        await metric("teammateCursor", async () => {
          const out: number[] = [];
          for (let i = 0; i < WARMUP + SAMPLES; i++) {
            const sentBefore = (await read(a, "__tcMoves")).length;
            const seenBefore = (await read(b, "__tcSeen")).length;
            const p = points[moves++ % 2]!;
            await a.mouse.move(p.x, p.y);
            await expect
              .poll(async () => (await read(b, "__tcSeen")).length, {
                timeout: 5_000,
                intervals: [5],
              })
              .toBeGreaterThan(seenBefore);
            const sent = (await read(a, "__tcMoves"))[sentBefore]!;
            const seen = (await read(b, "__tcSeen"))[seenBefore]!;
            if (i >= WARMUP) out.push(seen - sent);
            // Past the editor's pointer throttle, so the next move is sent as it happens.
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

  // Every budget in the file was measured: a metric that is in the file and not in the run is a hole. The cold rows run
  // only where INSPA_PERF_COLD is set (main-e2e), so a PR-tier run doesn't expect them (#1490).
  const cold = new Set(["firstFrameCold", "whiteBoxCold"]);
  const expected = Object.keys(config.budgets).filter((k) => process.env.INSPA_PERF_COLD || !cold.has(k));
  expect(results.map((r) => r.key).sort()).toEqual(expected.sort());
  await conclude("perf budgets (#742):", results, test.info());
});

/** T-MO-08's budget (master doc › V3-01 Motion › Tests): no main-thread task over 50 ms. */
const MOTION_LONG_TASK_MS = 50;
/**
 * One T-MO-08 reading (#1131), judged by the rules every speed budget in this file follows (#1601, e2e/perf-fitness.ts):
 * `round` is measured in rounds, the median of them is held to 50 ms (plus the runner tolerance, as `longTask` is),
 * and an over-budget median fails only when the machine was fit to measure on (busy: "perf not measured", a skip).
 * Before, each T-MO-08 test read once and failed on any frame over 50 ms, busy machine or not. Each round over 50 ms
 * names the entry it read and the scripts that ran in it, after the table (#416).
 * A round reads the time the page owns (`motionTasksStop`, #1135): a long animation frame's scripts and render, not the
 * rest of its duration. On CI that rest was 130-490 ms frames with 0 ms of script and ~1 ms of render, read on PRs
 * that cannot touch the editor (#1135, 11 Dec 02:26), while a frame the page spends in its own work, as #1178's
 * History mount (91 ms of script), still reads over 50. A `longtask` still counts whole, as the board names it.
 */
const motionLongTask = (name: string, round: () => Promise<number>): Promise<Result> =>
  measureMetric(
    {
      key: `T-MO-08 ${name}`,
      label: `T-MO-08, ${name}: longest main-thread task the page owns (longtask; long-animation-frame script + render; 0 = none over 50 ms)`,
      budget: MOTION_LONG_TASK_MS,
    },
    async () => {
      longTaskRecords.length = 0;
      const value = await round();
      const a = attributed(longTaskRecords, value, (e) => e.owned ?? owned(e));
      longTaskRecords.length = 0;
      return { value, samples: 1, ...(a ? { detail: { line: `owned ${value} ms; ${attributionLine(a)}`, data: a } } : {}) };
    },
  );

// T-MO-08 (master doc › V3-01 Motion › Tests): no long task over 50 ms while opening and closing each surface on the
// liquid recipes five times, motion on. The surfaces on liquid so far: the rail panel, the inspector, the run stack
// and the composer card (#1089); a menu, History and the selection ring's glide across 20 elements join this test as
// each moves onto liquid. Each surface is opened once before the watch, so the first render of its body (not motion)
// stays out of the reading. The inspector opens from a click on a bare point of the frame's header. The earlier
// draft's 120 s timeout was that click, not motion: opening the inspector flies the camera so this canvas's one frame
// ("/", 1280 wide) clears it, which leaves the frame's left edge at x 12, under the rail's column (x 12 to 52). A
// locator click on the header then waits forever ("<div class=v-railcol> intercepts pointer events", retried until
// the test timeout), and a fixed offset (24 px) lands on the State chip instead.
test("T-MO-08: opening and closing each liquid surface five times runs no main-thread task over 50 ms", async ({ browser }) => {
  // Up to `rounds` rounds of each reading (#1131).
  test.setTimeout(120_000 * rules.rounds);
  const context = await browser.newContext({
    reducedMotion: "no-preference",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  try {
    await page.goto(new URL("/", await motionBaseUrl()).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({
      timeout: 30_000,
    });
    const side = page.getByTestId("editor-side");
    const panel = page.getByTestId("editor-panel");
    const insp = page.getByTestId("editor-inspector");
    const tray = page.getByTestId("runs-controls");
    const card = page.getByTestId("composer-box");
    const surfaces: Array<{
      name: string;
      open: () => Promise<void>;
      close: () => Promise<void>;
    }> = [
      {
        name: "rail panel",
        open: async () => {
          await page.getByTestId("rail-screens").click();
          await expect(side).toHaveAttribute("data-state", "open");
        },
        close: async () => {
          await page.getByTestId("rail-screens").click();
          await expect(side).toHaveAttribute("data-state", "closed");
          await expect(panel).toHaveCount(0);
        },
      },
      {
        name: "inspector",
        open: async () => {
          // The first point along the header that is the header itself (not a chip, not under the rail).
          const at = await page
            .getByTestId("editor-frame-header")
            .first()
            .evaluate((h) => {
              const r = h.getBoundingClientRect();
              const y = r.top + r.height / 2;
              for (let x = r.left + 2; x < r.right; x += 2) {
                const hit = document.elementFromPoint(x, y);
                if (hit && h.contains(hit) && !hit.closest("button")) return { x, y };
              }
              return null;
            });
          expect(at, "a bare point on the frame's header").not.toBeNull();
          await page.mouse.click(at!.x, at!.y);
          await expect(insp).toHaveAttribute("data-state", "open");
        },
        close: async () => {
          await page.keyboard.press("Escape");
          // V3-07 (T-INS-06): the sheet leaves on the fade and is then removed, not kept closed.
          await expect(insp).toHaveCount(0);
        },
      },
      {
        // V3-09: ⌘J expands the run stack; its controls row rises on liquid.enter (glide), and ⌘J folds it again.
        name: "run stack",
        open: async () => {
          await page.keyboard.press("ControlOrMeta+j");
          await expect(tray).toHaveAttribute("data-state", "open");
        },
        close: async () => {
          await page.keyboard.press("ControlOrMeta+j");
          await expect(tray).toHaveCount(0);
        },
      },
      {
        name: "composer card",
        open: async () => {
          await page.getByTestId("composer-input").focus();
          await expect(card).toHaveAttribute("data-state", "open");
        },
        close: async () => {
          await page.keyboard.press("Escape");
          await expect(card).toHaveAttribute("data-state", "closed");
        },
      },
    ];
    // The first-run welcome toast leaves 5 s after mount: let it go first so its exit doesn't land in the first round.
    await expect(page.getByTestId("editor-toasts")).toHaveCount(0, { timeout: 15_000 });
    for (const s of surfaces) {
      await s.open();
      await s.close();
    }
    const results: Result[] = [];
    for (const s of surfaces) {
      results.push(
        await motionLongTask(`${s.name} opened and closed five times`, async () => {
          await longTasksStart(page);
          for (let i = 0; i < 5; i++) {
            await s.open();
            await s.close();
          }
          return motionTasksStop(page);
        }),
      );
    }
    await conclude("T-MO-08, liquid surfaces (#1089):", results, test.info());
  } finally {
    await context.close();
  }
});

// T-MO-08, the ring's half (#1089 P0 part 2b-iv-B): no long task over 50 ms while the selection ring glides across 20
// elements (liquid.glide on snap). The walk is the overlay's keyboard (Tab, ⇧↵), 80 ms apart, so glides retarget
// mid-flight as they do when a person walks quickly; one click on the frame picks the first element.
test("T-MO-08: the selection ring gliding across 20 elements runs no main-thread task over 50 ms", async ({ browser }) => {
  // Up to `rounds` rounds of each reading (#1131).
  test.setTimeout(120_000 * rules.rounds);
  const context = await browser.newContext({
    reducedMotion: "no-preference",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  try {
    await page.goto(new URL("/", await motionBaseUrl()).toString());
    const pill = page.frameLocator("iframe.ed-app").first().locator(".pill").first();
    await expect(pill).toBeVisible({ timeout: 30_000 });
    const ring = page.locator('[data-glide="sel-ring"]');
    const result = await motionLongTask("the selection ring gliding across 20 elements", async () => {
      // Each round walks from the same pill (#1131): a round that went on from where the last one ended walked off the
      // frame's elements by the third round, and the ring stayed put.
      const b = (await pill.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await expect(page.getByTestId("editor-hover")).toBeVisible({ timeout: 30_000 });
      await page.mouse.down();
      await page.mouse.up();
      await expect(ring).toHaveCount(1);
      await page.waitForTimeout(700);
      const places = new Set<string>([await ring.evaluate((el) => el.style.transform)]);
      await longTasksStart(page);
      for (let i = 0; i < 20; i++) {
        // Up to the parent now and then, so the walk never runs out of siblings.
        await page.keyboard.press(i % 5 === 0 ? "Shift+Enter" : "Tab");
        await page.waitForTimeout(80);
        places.add(await ring.evaluate((el) => el.style.transform));
      }
      await page.waitForTimeout(500);
      const worst = await motionTasksStop(page);
      console.log(`T-MO-08 longest owned task while the ring glides (ms): ${worst}; places seen: ${places.size}`);
      expect(places.size, "the ring moved between elements").toBeGreaterThanOrEqual(10);
      await expect(ring).toHaveCount(1);
      return worst;
    });
    await conclude("T-MO-08, the selection ring (#1089):", [result], test.info());
  } finally {
    await context.close();
  }
});

// T-MO-08, the rest of the surfaces (#1089 P0 last bits): the frame menu, History and a sheet (Keyboard shortcuts) on
// the liquid recipes, opened and closed five times with motion on, run no main-thread task over 50 ms. As in the test
// above, each surface is opened and closed once before the watch. Each round is read on its own, so the log tells a
// slow first open (a body rendered for the first time) from a slow every-open (a body too heavy to mount in a frame).
test("T-MO-08: opening and closing the frame menu, History and a sheet five times runs no main-thread task over 50 ms", async ({ browser }) => {
  // Up to `rounds` rounds of each reading (#1131).
  test.setTimeout(120_000 * rules.rounds);
  const context = await browser.newContext({
    reducedMotion: "no-preference",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  try {
    await page.goto(new URL("/", await motionBaseUrl()).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({
      timeout: 30_000,
    });
    // Waits in the page for the surface to reach `state` (null: gone from the DOM) with one MutationObserver, so the
    // watch reads the editor's own work: a Playwright expect polls with an injected script many times a second, and
    // under load those protocol tasks alone stretch frames past 50 ms (seen in a Chrome trace on this test).
    const reach = (testId: string, state: string | null) =>
      page.evaluate(
        ([id, want]) =>
          new Promise<void>((resolve, reject) => {
            const at = () => {
              const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
              return want === null ? !el : el?.dataset.state === want;
            };
            if (at()) return resolve();
            const done = (ok: boolean) => {
              obs.disconnect();
              clearTimeout(timer);
              if (ok) resolve();
              else reject(new Error(`${id} did not reach ${want ?? "gone"}`));
            };
            const obs = new MutationObserver(() => at() && done(true));
            obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
            const timer = setTimeout(() => done(at()), 10_000);
          }),
        [testId, state] as const,
      );
    // A bare point of the frame's header for the right-click, found once (a locator click's checks are protocol work too),
    // after the canvas has settled: the first fit is redone when the chrome's top inset arrives (V3-02 safe-area fit).
    let header = { x: 0, y: 0, width: 0, height: 0 };
    const surfaces: Array<{
      name: string;
      open: () => Promise<void>;
      close: () => Promise<void>;
    }> = [
      {
        name: "frame menu",
        open: async () => {
          await page.mouse.click(header.x + 24, header.y + 10, { button: "right" });
          await reach("editor-frame-menu", "open");
        },
        close: async () => {
          await page.keyboard.press("Escape");
          await reach("editor-frame-menu", null);
        },
      },
      {
        name: "History",
        open: async () => {
          await page.keyboard.press("Shift+H");
          await reach("editor-inspector", "open");
        },
        close: async () => {
          await page.keyboard.press("Escape");
          await reach("editor-inspector", null);
        },
      },
      {
        name: "shortcuts sheet",
        open: async () => {
          await page.keyboard.press("?");
          await reach("editor-shortcuts-sheet", "open");
        },
        close: async () => {
          await page.keyboard.press("Escape");
          await reach("editor-shortcuts-sheet", null);
        },
      },
    ];
    // Keys go to the canvas, not a field: one click on bare canvas first.
    await page.mouse.click(720, 860);
    // The first-run welcome toast (C01) leaves 5 s after the editor mounts: let it go first, so its exit is not read as
    // the first surface's.
    await expect(page.getByTestId("editor-toasts")).toHaveCount(0, { timeout: 15_000 });
    header = (await page.getByTestId("editor-frame-header").first().boundingBox())!;
    // The first-run welcome toast leaves 5 s after mount: let it go first so its exit doesn't land in the first round.
    await expect(page.getByTestId("editor-toasts")).toHaveCount(0, { timeout: 15_000 });
    for (const s of surfaces) {
      await s.open();
      await s.close();
    }
    const results: Result[] = [];
    for (const s of surfaces) {
      results.push(
        await motionLongTask(`${s.name} opened and closed five times`, async () => {
          const ms: number[] = [];
          for (let i = 0; i < 5; i++) {
            // The header is read again before each round, outside the measured window: History opening the inspector
            // over a screen that no longer fits beside it refits the camera, which never zooms back in when it closes
            // (MO-CV-3), so a point read once goes stale (#1884: with the pages bar in the islands' row the first fit
            // is larger and History's refit moves the screen).
            header = (await page.getByTestId("editor-frame-header").first().boundingBox())!;
            await longTasksStart(page);
            await s.open();
            await s.close();
            ms.push(await motionTasksStop(page));
          }
          console.log(`T-MO-08 longest owned task per open and close, ${s.name} (ms): ${JSON.stringify(ms)}`);
          // What ran in each task over 50 ms (the script, for a long-animation-frame), so a failure names its cause.
          for (const r of longTaskRecords) console.log(`T-MO-08 long task: ${JSON.stringify(r)}`);
          return Math.max(...ms);
        }),
      );
    }
    await conclude("T-MO-08, frame menu, History and a sheet (#1089):", results, test.info());
  } finally {
    await context.close();
  }
});

// T-MO-08 on a long History (#1178): the case the test above no longer reads (its demo copy starts with an empty
// History, #1131). A person with an afternoon's session has ~130 turns, and History must still open and close without a
// main-thread task over 50 ms. It runs on its own demo copy and daemon, filled to exactly HISTORY_TURNS through the
// edit API (#1135, #1447): on the shared daemon it read whatever the budgets test left there, and once that test's
// editor-2 rows landed (#1414) that was 174 turns, which turned perf red on unrelated PRs. The count is checked exactly,
// so the load this test judges can't grow under it again.
const HISTORY_TURNS = 130;
test("T-MO-08: opening and closing History on a long History (130 turns) five times runs no main-thread task over 50 ms", async ({ browser }) => {
  test.setTimeout(240_000 + 120_000 * rules.rounds);
  const historyApp = makeDemoCopy(".e2e-perf-history-");
  seedWorkspace(historyApp);
  let historyInspa: ChildProcess | undefined;
  const context = await browser.newContext({
    reducedMotion: "no-preference",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  try {
    const started = await startInspa(historyApp);
    historyInspa = started.child;
    const historyUrl = started.url;
    const api = (path: string) => new URL(path, historyUrl).toString();
    const headers = { origin: new URL(historyUrl).origin };
    const file = "src/billing/InvoiceTable.tsx";
    // Each edit rewrites the tag's attributes (`data-inspa-edit`, `style`), so find the Customer header by its text.
    const line =
      readFileSync(join(historyApp, file), "utf8")
        .split(/\r?\n/)
        .findIndex((l) => /<th\b[^>]*>Customer<\/th>/.test(l)) + 1;
    expect(line, `the Customer header in ${file}`).toBeGreaterThan(0);
    const stepsNow = async () =>
      ((await (await page.request.get(api("/api/session"))).json()) as { session: { steps: unknown[] } | null }).session?.steps.length ?? 0;
    // Step 0 is the session's start, not a turn.
    for (let have = Math.max(0, (await stepsNow()) - 1), i = 0; have < HISTORY_TURNS; have++, i++) {
      const res = await page.request.post(api("/api/edit"), {
        headers,
        data: { selection: { src: `${file}:${line}:11`, component: "InvoiceTable" }, prompt: `- gap: ${i + 1}px` },
      });
      expect(res.status(), await res.text()).toBe(200);
    }
    await page.goto(api("/"));
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("editor-toasts")).toHaveCount(0, { timeout: 15_000 });
    // Keys go to the canvas, not a field: one click on bare canvas left of the frame, below the rail.
    await page.mouse.click(150, 820);
    await expect(page.getByTestId("composer-input")).not.toBeFocused();
    // Waits in the page (one MutationObserver, no protocol polling: see the test above) for the slot to reach `state`.
    const reach = (want: string | null) =>
      page.evaluate(
        (w) =>
          new Promise<void>((resolve, reject) => {
            const at = () => {
              const el = document.querySelector<HTMLElement>('[data-testid="editor-inspector"]');
              return w === null ? !el : el?.dataset.state === w;
            };
            if (at()) return resolve();
            const done = (ok: boolean) => {
              obs.disconnect();
              clearTimeout(timer);
              if (ok) resolve();
              else reject(new Error(`History did not reach ${w ?? "gone"}`));
            };
            const obs = new MutationObserver(() => at() && done(true));
            obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
            const timer = setTimeout(() => done(at()), 10_000);
          }),
        want,
      );
    // Every turn is listed once the open has settled (the list may finish mounting after the first frame).
    await page.keyboard.press("Shift+H");
    await reach("open");
    await expect(page.getByTestId("history-turns-count")).toContainText(/\d+ turns/);
    const count = Number((await page.getByTestId("history-turns-count").innerText()).match(/\d+/)![0]);
    expect(count, "History holds exactly the long session this test built").toBe(HISTORY_TURNS);
    await page.waitForFunction((n) => document.querySelectorAll('[data-testid="history-entry"]').length >= n, count, { timeout: 10_000 });
    await page.keyboard.press("Escape");
    await reach(null);
    const result = await motionLongTask(`History with ${count} turns opened and closed five times`, async () => {
      const ms: number[] = [];
      for (let i = 0; i < 5; i++) {
        await longTasksStart(page);
        await page.keyboard.press("Shift+H");
        await reach("open");
        // Read through the whole mount, not only the open's first frame: the later turns land in the same watch.
        await page.waitForFunction((n) => document.querySelectorAll('[data-testid="history-entry"]').length >= n, count, { polling: 100 });
        await page.keyboard.press("Escape");
        await reach(null);
        ms.push(await motionTasksStop(page));
      }
      console.log(`T-MO-08 longest owned task per open and close, History with ${count} turns (ms): ${JSON.stringify(ms)}`);
      for (const r of longTaskRecords) console.log(`T-MO-08 long task: ${JSON.stringify(r)}`);
      return Math.max(...ms);
    });
    await conclude("T-MO-08, a long History (#1178):", [result], test.info());
  } finally {
    await context.close();
    if (historyInspa) await killTree(historyInspa);
    await removeDir(historyApp);
    expect(existsSync(historyApp), `demo copy ${historyApp} should be removed`).toBeFalsy();
  }
});
