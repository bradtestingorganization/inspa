// V3-01 Motion (master doc › Canvas screens › V3-01 Motion), the e2e half of the motion law: T-MO-05 to T-MO-07.
// Every surface that enters or exits runs on the kit's `liquid` recipes, which own the DOM contract: data-state
// (opening | open | closing | closed) and data-motion (snap | glide | soft | camera | fade).
//
// liquid drives its springs on requestAnimationFrame with inline transform and opacity, not the Web Animations API, so
// while a surface opens `el.getAnimations()` holds only what CSS still runs on it. T-MO-05 asserts that whatever runs
// there touches only transform, opacity and clip-path and is timed on the element's data-motion token (a stray
// one-off keyframe or an ease-out transition fails it). The surfaces covered so far: the rail panel, the inspector and the run stack.
// The composer card, a menu and History follow in part 2b-ii (#1089).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-motion-");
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

async function open(page: Page) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
}

/** Selects frame s1 from its header, which opens the inspector on it. */
async function selectFrame(page: Page) {
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
}

type Sample = {
  state: string | null;
  motion: string | null;
  props: string[];
  easings: string[];
  durations: number[];
  transformKeyframe: boolean;
};

/**
 * Samples `selector` on every animation frame from now until it reaches data-state=open (or 3 s): its data-state and
 * data-motion, and every animation running on it or inside it (properties, easing, duration).
 */
function sampleOpening(page: Page, selector: string): Promise<Sample[]> {
  return page.evaluate(
    (sel) =>
      new Promise<Sample[]>((resolve) => {
        const out: Sample[] = [];
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector<HTMLElement>(sel);
          if (el) {
            const anims = el.getAnimations({ subtree: true });
            const props = new Set<string>();
            let transformKeyframe = false;
            for (const a of anims) {
              const eff = a.effect as KeyframeEffect | null;
              if (!eff) continue;
              if (a instanceof CSSTransition) props.add(a.transitionProperty);
              for (const k of eff.getKeyframes()) {
                for (const p of Object.keys(k)) {
                  if (["offset", "easing", "composite", "computedOffset"].includes(p)) continue;
                  props.add(p);
                  if (p === "transform" || p === "translate" || p === "scale") transformKeyframe = true;
                }
              }
            }
            out.push({
              state: el.dataset.state ?? null,
              motion: el.dataset.motion ?? null,
              props: [...props],
              easings: anims.map((a) => String((a.effect as KeyframeEffect | null)?.getTiming().easing ?? "")),
              durations: anims.map((a) => Number((a.effect as KeyframeEffect | null)?.getTiming().duration ?? 0)),
              transformKeyframe,
            });
            if (el.dataset.state === "open") return resolve(out);
          }
          if (performance.now() - t0 > 3000) return resolve(out);
          requestAnimationFrame(tick);
        };
        tick();
      }),
    selector,
  );
}

const COMPOSITOR = new Set(["transform", "opacity", "clip-path", "clipPath"]);

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-MO-05: the rail panel opens to data-state=open on glide, compositor-only", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-panel"]');
    await page.getByTestId("rail-screens").click();
    const samples = await sampling;
    expect(samples.length, "the panel was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    // The panel grows out of the rail: a surface that changes shape, so glide (V3-01 › The springs).
    for (const s of samples) expect(s.motion).toBe("glide");
    const props = new Set(samples.flatMap((s) => s.props));
    for (const p of props) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    // Any animation CSS still runs on it is timed on the glide spring, never an ease-out one-off.
    const easings = new Set(samples.flatMap((s) => s.easings));
    for (const e of easings) expect(e.startsWith("linear(")).toBe(true);
    await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-state", "open");
  });

  test("T-MO-05: the inspector opens to data-state=open on glide, compositor-only, and leaves on the fade", async ({ page }) => {
    await open(page);
    const insp = page.getByTestId("editor-inspector");
    await expect(insp).toBeHidden();
    const sampling = sampleOpening(page, '[data-testid="editor-inspector"]');
    await selectFrame(page);
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples.filter((x) => x.state)) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    for (const e of new Set(samples.flatMap((s) => s.easings))) expect(e.startsWith("linear(")).toBe(true);
    // Esc clears the selection: the inspector leaves on the fade and ends closed (hidden, still mounted).
    await page.keyboard.press("Escape");
    await expect(insp).toHaveAttribute("data-state", "closed");
    await expect(insp).toBeHidden();
  });

  test("T-MO-05: the run stack opens to data-state=open on glide, compositor-only", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="runs-tray"]');
    await page.getByTestId("runs-pill").click();
    const samples = await sampling;
    expect(samples.length, "the tray was sampled").toBeGreaterThan(0);
    expect(samples.at(-1)?.state).toBe("open");
    expect(
      samples.some((s) => s.state === "opening"),
      "it passes through opening",
    ).toBe(true);
    for (const s of samples) expect(s.motion).toBe("glide");
    for (const p of new Set(samples.flatMap((s) => s.props))) expect(COMPOSITOR.has(p), `animated property ${p}`).toBe(true);
    for (const e of new Set(samples.flatMap((s) => s.easings))) expect(e.startsWith("linear(")).toBe(true);
  });

  test("T-MO-06: closing the rail panel 100 ms after opening it never jumps, and it ends closed", async ({ page }) => {
    await open(page);
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-state", /opening|open/);
    // Six frames (about 100 ms) into the opening, close it, and sample the panel's x on every frame until it is gone.
    const xs = await page.evaluate(
      () =>
        new Promise<{ xs: number[]; last: string | null }>((resolve) => {
          const xs: number[] = [];
          let frames = 0;
          let last: string | null = null;
          let closed = false;
          const t0 = performance.now();
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="editor-panel"]');
            if (el) {
              xs.push(el.getBoundingClientRect().left);
              last = el.dataset.state ?? null;
            }
            frames += 1;
            if (frames === 6 && !closed) {
              closed = true;
              document.querySelector<HTMLElement>('[data-testid="rail-screens"]')?.click();
            }
            if ((closed && !el) || performance.now() - t0 > 3000) return resolve({ xs, last });
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(xs.xs.length).toBeGreaterThan(6);
    for (let i = 1; i < xs.xs.length; i++) {
      const jump = Math.abs((xs.xs[i] ?? 0) - (xs.xs[i - 1] ?? 0));
      expect(jump, `frame ${i}: x jumped ${jump} px`).toBeLessThanOrEqual(24);
    }
    // It ended closed: its last state was closing or closed, and it is unmounted.
    expect(["closing", "closed"]).toContain(xs.last);
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("T-MO-07: the rail panel still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-panel"]');
    await page.getByTestId("rail-screens").click();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
    // No slide: the panel's inline transform stays empty all the way.
    await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-state", "open");
    const transform = await page.getByTestId("editor-panel").evaluate((el) => getComputedStyle(el).transform);
    expect(transform).toBe("none");
  });

  test("T-MO-07: the inspector still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="editor-inspector"]');
    await selectFrame(page);
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples.filter((x) => x.state)) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
  });

  test("T-MO-07: the run stack still reaches open, with no transform and nothing over 120 ms", async ({ page }) => {
    await open(page);
    const sampling = sampleOpening(page, '[data-testid="runs-tray"]');
    await page.getByTestId("runs-pill").click();
    const samples = await sampling;
    expect(samples.at(-1)?.state).toBe("open");
    for (const s of samples) {
      expect(s.motion).toBe("fade");
      expect(s.transformKeyframe, "no transform keyframe under reduced motion").toBe(false);
      for (const d of s.durations) expect(d).toBeLessThanOrEqual(120);
    }
  });
});
