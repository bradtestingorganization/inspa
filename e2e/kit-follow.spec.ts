// Playwright project `kit-follow` (derived from this file, see e2e/projects.mjs): @inspa/kit/follow (#299, folded into #563) in real Chromium on its own requestAnimationFrame: ten cursor targets 100 ms apart → onFrame on every animation frame between them (at least 5 per gap), no step bigger than the spring allows, never past a target, asleep once settled; under reduced motion → one frame, straight to the target
//
// Master doc › Polish › POL-Motion: "Teammate cursors: drawn every frame, eased between network updates. Spring. Never
// teleport." The page is served from packages/kit itself through page.route (follow.js imports ./motion.js), so the
// module runs exactly as the package ships it, with no build step.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const kit = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "kit");
const ORIGIN = "http://kit.test";

const PAGE = `<!doctype html><meta charset="utf-8"><title>follow</title>
<div id="cursor" style="position:absolute;left:0;top:0;width:12px;height:12px;background:#2a6af0"></div>
<script type="module">
  import { createFollower } from "./follow.js";
  import { spring } from "./motion.js";
  const el = document.getElementById("cursor");
  const frames = [];
  const ticks = [];
  let watching = true;
  (function watch(t) { ticks.push(t); if (watching) requestAnimationFrame(watch); })(performance.now());
  const f = createFollower({
    spring: spring.cursor,
    onFrame: (v) => {
      frames.push({ t: performance.now(), x: v.x, y: v.y });
      el.style.transform = "translate(" + v.x + "px, " + v.y + "px)";
    },
  });
  window.__follow = { f, frames, ticks, stopWatching: () => { watching = false; } };
  window.__ready = true;
</script>`;

async function open(page: Page): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "" || path === "index.html") return route.fulfill({ contentType: "text/html", body: PAGE });
    if (/^[\w-]+\.js$/.test(path)) return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(kit, path), "utf8") });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true);
}

type Frame = { t: number; x: number; y: number };
type Run = { frames: Frame[]; sent: number[]; ticks: number[]; idleTicks: number; framesAfterIdle: number };

/** Ten targets 100 ms apart, 40 px further right and 10 px further down each time, then wait for it to settle. */
async function tenTargets(page: Page): Promise<Run> {
  return page.evaluate(async () => {
    type W = { __follow: { f: { set(t: object): void; get(): { x: number } }; frames: Frame[]; ticks: number[]; stopWatching(): void } };
    const { f, frames, ticks, stopWatching } = (window as unknown as W).__follow;
    const sent: number[] = [];
    for (let i = 1; i <= 10; i++) {
      sent.push(performance.now());
      f.set({ x: 40 * i, y: 10 * i });
      await new Promise((r) => setTimeout(r, 100));
    }
    const t0 = performance.now();
    while (f.get().x !== 400 && performance.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 50));
    // Settled: give it half a second more and count frames (it should ask for none).
    const before = frames.length;
    const tickBefore = ticks.length;
    await new Promise((r) => setTimeout(r, 500));
    stopWatching();
    return { frames: [...frames], sent, ticks: [...ticks], idleTicks: ticks.length - tickBefore, framesAfterIdle: frames.length - before };
  });
}

test.describe("@inspa/kit/follow in Chromium (#563)", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("ten targets 100 ms apart: a frame on every animation frame, no teleport, never past a target", async ({ page }) => {
    await open(page);
    const run = await tenTargets(page);
    const { frames, sent } = run;

    // Every gap between two network updates is drawn: at least 5 onFrame calls per 100 ms at 60 Hz, or as many as the
    // page's own rAF ticks when a loaded runner falls behind (the whole-span check below is the stricter one).
    for (let i = 0; i < sent.length - 1; i++) {
      const inGap = frames.filter((f) => f.t >= sent[i]! && f.t < sent[i + 1]!).length;
      const ticksInGap = run.ticks.filter((t) => t >= sent[i]! && t < sent[i + 1]!).length;
      expect(inGap, `onFrame calls between target ${i + 1} and ${i + 2}`).toBeGreaterThanOrEqual(Math.min(5, ticksInGap));
    }
    // ... and on every animation frame while it moves: as many onFrame calls as the page's own rAF ticks in that span.
    const first = frames[0]!.t;
    const last = frames.at(-1)!.t;
    const ticksInSpan = run.ticks.filter((t) => t >= first && t <= last).length;
    expect(frames.length).toBeGreaterThanOrEqual(ticksInSpan - 2);

    // It lands on the last target and goes to sleep: no onFrame while idle, though the page keeps animating.
    expect(frames.at(-1)!.x).toBe(400);
    expect(frames.at(-1)!.y).toBe(100);
    expect(run.idleTicks).toBeGreaterThan(10);
    expect(run.framesAfterIdle).toBe(0);

    // Never teleports: each frame's step is a small part of a 40 px update (a jump to the target would be 40 px or
    // more), and it never moves backwards or past the target.
    let maxStep = 0;
    for (let i = 1; i < frames.length; i++) {
      const dx = frames[i]!.x - frames[i - 1]!.x;
      maxStep = Math.max(maxStep, Math.hypot(dx, frames[i]!.y - frames[i - 1]!.y));
      expect(dx).toBeGreaterThanOrEqual(0);
    }
    for (const f of frames) expect(f.x).toBeLessThanOrEqual(400);
    expect(maxStep, "largest step between two frames, px").toBeLessThan(20);
    test.info().annotations.push({ type: "follow", description: `${frames.length} frames, largest step ${maxStep.toFixed(2)} px` });

    // The caller wrote the transform: the cursor element sits at the last target.
    const box = await page.locator("#cursor").boundingBox();
    expect(box?.x).toBeCloseTo(400, 0);
    expect(box?.y).toBeCloseTo(100, 0);
  });
});

test.describe("@inspa/kit/follow under reduced motion (#563)", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("set lands on the target in one frame", async ({ page }) => {
    await open(page);
    const frames = await page.evaluate(async () => {
      type W = { __follow: { f: { set(t: object): void }; frames: Frame[] } };
      const { f, frames } = (window as unknown as W).__follow;
      f.set({ x: 300, y: 80 });
      await new Promise((r) => setTimeout(r, 300));
      return frames;
    });
    expect(frames.map((f) => [f.x, f.y])).toEqual([[300, 80]]);
  });
});
