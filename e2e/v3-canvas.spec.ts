// V3-02 Canvas and frames (master doc › Canvas screens › V3-02), the e2e half: T-CV-05 to T-CV-11 on the ledgerly demo
// with the fake agent. The unit half is T-CV-01/02 (camera.test.ts), T-CV-03 (frames/header.test.ts) and T-CV-04
// (lod.test.ts); T-CV-12 is perf.spec.ts's camera budget.
//
// - T-CV-05: fit (⇧1) and first open aim at the safe area: no frame under the side island or the inspector.
// - T-CV-06: no overlay or island covers a frame's header lane.
// - T-CV-07: header chips are hidden at rest, quiet on hover, islands on selection (data-tone).
// - T-CV-08: ⇧1 and ⇧2 run the camera spring on the world layer (data-motion="camera"), retargeting without a jump.
// - T-CV-09: first open: frames rise in flow order, each after its first paint, 40 ms apart.
// - T-CV-10: a screen that throws says Error in its header; Ask to fix puts the error in the composer.
// - T-CV-11: the design stages, light and dark, and axe on the canvas region.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const screen = (id: string, route: string, label: string, x: number, y: number) => ({ id, route, label, viewport: "desktop", x, y, w: 1280, h: 800 });
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    screen("s1", "/dashboard", "Dashboard", 0, 0),
    screen("s2", "/invoices", "Invoices", 1440, 0),
    screen("s3", "/customers", "Customers", 0, 1000),
    // T-CV-10: Settings throws as it renders (written into the demo copy below).
    screen("s4", "/settings", "Settings", 1440, 1000),
  ],
};
const THROWS = "Settings is not ready";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-canvas-");
  seedWorkspace(app, WORKSPACE);
  // The Settings route throws as it renders; the other three are the demo as it is.
  const file = join(app, "src/App.tsx");
  const src = readFileSync(file, "utf8");
  const at = "  const pageState = parsePageState(window.location.search);";
  expect(src.includes(at), "App.tsx still has the line the throw goes before").toBe(true);
  writeFileSync(file, src.replace(at, `  if (path === "/settings") throw new TypeError(${JSON.stringify(THROWS)});\n${at}`));
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Box = { x: number; y: number; width: number; height: number };

async function open(page: Page, query = "") {
  await page.setViewportSize({ width: 1440, height: 900 });
  // CS-1 (#1526): CS_THROTTLE=4 runs these under a 4x CPU throttle, the busy runner T-CV-08 must stand (#1374).
  const rate = Number(process.env.CS_THROTTLE ?? 1);
  if (rate > 1) {
    // Every step takes about `rate` times as long: the test gets three times its time.
    test.slow();
    await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
  }
  // The first-run welcome toast would sit over the canvas's corner for 5 s.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
      // The first-edit hint (#1393) would sit over the canvas top: these pictures are of a project already used.
      localStorage.setItem("inspa.hint.first-edit.Ledgerly", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(new URL(`/${query}`, baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(4, { timeout: 30_000 });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
}

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const header = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-header");

async function boxOf(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
}

const meets = (a: Box, b: Box) => a.x < b.x + b.width - 0.5 && a.x + a.width > b.x + 0.5 && a.y < b.y + b.height - 0.5 && a.y + a.height > b.y + 0.5;

/** The safe area the canvas computed (rendered under ?debug=safe), in page px. */
async function safeRect(page: Page): Promise<Box> {
  return boxOf(page.getByTestId("editor-safe-area"));
}

/** Waits until the camera is still: the world layer's transform is the same for ten frames running. */
async function cameraStill(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const w = document.querySelector<HTMLElement>("[data-world]");
        let last = "";
        let same = 0;
        const t0 = performance.now();
        const tick = () => {
          const t = w?.style.transform ?? "";
          same = t === last ? same + 1 : 0;
          last = t;
          if (same >= 10 || performance.now() - t0 > 5000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/** Selects frame `id` from its header (which opens the inspector on it). */
async function selectFrame(page: Page, id: string) {
  await header(page, id).click({ position: { x: 24, y: 10 } });
  await expect(frame(page, id)).toHaveAttribute("data-selected", "");
}

async function chromeBoxes(page: Page): Promise<{ name: string; box: Box }[]> {
  const out: { name: string; box: Box }[] = [];
  for (const sel of [
    ".ed-isl",
    '[data-testid="editor-side"]',
    '[data-testid="composer"]',
    '[data-testid="editor-pages-bar"]',
    '[data-testid="editor-navigator"]',
  ]) {
    for (const l of await page.locator(sel).all()) {
      if (!(await l.isVisible())) continue;
      out.push({ name: sel, box: await boxOf(l) });
    }
  }
  // The inspector is not one of V3-02's islands (its safe-area row names "top islands, left island, inspector, composer
  // stack"): a frame under it after a fit is T-CV-05's, and making room on open is the inspector's own (MO-INS-1).
  return out;
}

test.describe("reduced motion", () => {
  test("T-CV-10: a screen that throws says Error in its header; Ask to fix puts the error in the composer", async ({ page }) => {
    await open(page);
    // Settings live (at the fit all four are snapshots under 40%): ⇧2 to it.
    await selectFrame(page, "s4");
    await page.keyboard.press("Shift+Digit2");
    const status = header(page, "s4").getByTestId("editor-frame-status");
    await expect(status).toHaveText("Error", { timeout: 30_000 });
    // Status always comes with a word, never only a colour; the other screens say nothing.
    await expect(header(page, "s1").getByTestId("editor-frame-status")).toHaveCount(0);
    await frame(page, "s4").getByRole("button", { name: "Ask to fix" }).click();
    await expect(page.getByTestId("composer").locator("textarea, [contenteditable=true]").first()).toContainText(THROWS);
  });

  test("the canvas is a region named for its screens, and the frames are a list", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("editor-canvas")).toHaveAttribute("aria-label", "Canvas, 4 screens");
    const list = page.getByRole("list", { name: "Screens" });
    await expect(list.getByRole("listitem")).toHaveCount(4);
    await expect(frame(page, "s2")).toHaveAttribute("role", "listitem");
    await expect(frame(page, "s2")).toHaveAttribute("aria-label", /^Invoices, \/invoices/);
  });
});

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-CV-08: ⇧1 runs the camera spring on the world layer; ⇧2 100 ms later retargets with no jump", async ({ page }) => {
    await open(page);
    await cameraStill(page);
    const world = page.locator("[data-testid=editor-canvas] [data-world]");
    await expect(world).toHaveAttribute("data-motion", "camera");
    // Select Invoices (for ⇧2), then pan away a little so ⇧1 has somewhere to go.
    await selectFrame(page, "s2");
    await cameraStill(page);
    await page.mouse.move(700, 500);
    await page.mouse.wheel(120, 80);
    await cameraStill(page);
    // One evaluate: press ⇧1, ⇧2 100 ms later, and sample Invoices' box and the world's animations on every frame.
    const samples = await page.evaluate(
      () =>
        new Promise<{ t: number; x: number; y: number; anims: string[]; flying: boolean }[]>((resolve) => {
          const out: { t: number; x: number; y: number; anims: string[]; flying: boolean }[] = [];
          const key = (code: string, key: string) =>
            document.dispatchEvent(new KeyboardEvent("keydown", { key, code, shiftKey: true, bubbles: true, cancelable: true }));
          const world = document.querySelector<HTMLElement>("[data-world]")!;
          const inv = document.querySelector<HTMLElement>('[data-frame="s2"]')!;
          const t0 = performance.now();
          key("Digit1", "!");
          let second = false;
          let still = 0;
          let lastT = "";
          const tick = () => {
            const now = performance.now() - t0;
            if (!second && now >= 100) {
              second = true;
              key("Digit2", "@");
            }
            const r = inv.getBoundingClientRect();
            const anims: string[] = [];
            for (const a of world.getAnimations()) {
              const eff = a.effect as KeyframeEffect | null;
              for (const k of eff?.getKeyframes() ?? [])
                for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) anims.push(p);
            }
            out.push({ t: now, x: r.x + r.width / 2, y: r.y + r.height / 2, anims, flying: world.dataset.state === "moving" });
            still = second && world.style.transform === lastT ? still + 1 : 0;
            lastT = world.style.transform;
            if (still >= 10 || now > 4000) return resolve(out);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(
      samples.some((s) => s.flying),
      "the world layer says it is moving while the spring runs",
    ).toBe(true);
    for (const s of samples) for (const p of s.anims) expect(["transform"]).toContain(p);
    // No jump: per 16.7 ms of time, Invoices' centre moves at most 40 px. A dropped frame on a busy machine is a longer
    // gap, not a jump; the camera is stepped in one rAF callback and drawn in the next (Canvas.tsx useCameraWriter),
    // so a sample can show the step of a frame up to two frames before it: the time is the longest of those gaps.
    const gap = (i: number) => (i >= 1 ? samples[i]!.t - samples[i - 1]!.t : 0);
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!;
      const b = samples[i]!;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const per = (d * 16.7) / Math.max(16.7, gap(i), gap(i - 1), gap(i - 2));
      expect(per, `sample ${i} at ${Math.round(b.t)} ms moved ${d.toFixed(1)} px in ${(b.t - a.t).toFixed(1)} ms`).toBeLessThanOrEqual(40);
    }
  });

  test("T-CV-08: ⇧2 lands on the selection fitted in the safe area", async ({ page }) => {
    await open(page, "?debug=safe");
    await cameraStill(page);
    await selectFrame(page, "s2");
    await cameraStill(page);
    // The world layer says "moving" while the spring runs, which can be well under a second; on a busy runner the
    // key lands seconds late and the spring's frames are hundreds of ms apart, so a poll of the attribute can miss it
    // entirely (#1147: 23 reads of "still"). Record each state the layer takes in the page, from before the key.
    await page.evaluate(() => {
      const w = document.querySelector<HTMLElement>("[data-world]")!;
      const states: string[] = [];
      (window as unknown as { __worldStates: string[] }).__worldStates = states;
      new MutationObserver(() => states.push(w.dataset.state ?? "")).observe(w, { attributes: true, attributeFilter: ["data-state"] });
    });
    await page.keyboard.press("Shift+Digit2");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __worldStates: string[] }).__worldStates)).toContain("moving");
    await expect(page.locator("[data-world]")).toHaveAttribute("data-state", "still");
    await cameraStill(page);
    const safe = await safeRect(page);
    const f = await boxOf(frame(page, "s2"));
    expect(f.x + f.width / 2).toBeCloseTo(safe.x + safe.width / 2, 0);
    expect(f.x).toBeGreaterThanOrEqual(safe.x - 1);
    expect(f.x + f.width).toBeLessThanOrEqual(safe.x + safe.width + 1);
  });

  test("T-CV-09: on first open the frames rise in flow order, each after its first paint, 40 ms apart", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Record when each frame is painted and when it starts to open, from before the editor's first render.
    await page.addInitScript(() => {
      const log: { id: string; what: string; t: number; delay?: number }[] = [];
      (window as unknown as { __arrival: typeof log }).__arrival = log;
      new MutationObserver((muts) => {
        for (const m of muts) {
          const el = m.target as HTMLElement;
          if (m.type !== "attributes" || !el.dataset?.frame || el.dataset.testid !== "editor-frame") continue;
          if (m.attributeName === "data-painted" && el.hasAttribute("data-painted")) log.push({ id: el.dataset.frame, what: "painted", t: performance.now() });
          if (m.attributeName === "data-state") {
            const anim = el.getAnimations().find((a) => (a as CSSAnimation).animationName);
            log.push({ id: el.dataset.frame, what: el.dataset.state ?? "", t: performance.now(), delay: Number(anim?.effect?.getTiming().delay ?? 0) });
          }
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-painted", "data-state"] });
    });
    await page.goto(baseUrl);
    await expect(page.getByTestId("editor-frame")).toHaveCount(4, { timeout: 30_000 });
    for (const id of ["s1", "s2", "s3", "s4"]) await expect(frame(page, id)).toHaveAttribute("data-state", "open", { timeout: 15_000 });
    const log = await page.evaluate(() => (window as unknown as { __arrival: { id: string; what: string; t: number; delay?: number }[] }).__arrival);
    const first = (id: string, what: string) => log.find((e) => e.id === id && e.what === what);
    const order = ["s1", "s2", "s3", "s4"];
    const opening = order.map((id) => first(id, "opening"));
    for (const [i, id] of order.entries()) {
      const p = first(id, "painted");
      const o = opening[i];
      expect(p, `${id} was painted`).toBeTruthy();
      expect(o, `${id} opened`).toBeTruthy();
      // Its rise starts after its first paint.
      expect(o!.t + (o!.delay ?? 0)).toBeGreaterThanOrEqual(p!.t);
    }
    // In flow order, 40 ms apart (±10).
    const starts = opening.map((o) => o!.t + (o!.delay ?? 0));
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i]! - starts[i - 1]!, `frame ${i} starts 40 ms after frame ${i - 1}`).toBeGreaterThanOrEqual(30);
      expect(starts[i]! - starts[i - 1]!).toBeLessThanOrEqual(50);
    }
    const opened = order.map((id) => first(id, "open")!.t);
    for (let i = 1; i < opened.length; i++) expect(opened[i]!).toBeGreaterThanOrEqual(opened[i - 1]!);
  });
});

// T-CV-11 here: rest, hover, selected and error, light and dark. Loading, empty and draft are not covered yet (#1089).
test.describe("T-CV-11: the design stages, light and dark", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: rest, hover, selected and error; axe on the canvas`, async ({ page }) => {
      // Four pictures, an error that may take 30 s to show and axe, on a loaded runner: more than the default 30 s
      // harness timeout (locally under load the run ended inside axe, #1688). Not a budget: no step waits longer.
      test.setTimeout(90_000);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      // At the fit (under 40%) every frame is a snapshot tile, which the daemon makes in its own time: the fake source
      // gives every frame its tile at once; the test waits until each has loaded.
      await open(page, "?snapshots=fake");
      const tiles = page.locator("[data-frame] img.ed-snap");
      await expect(tiles).toHaveCount(4);
      await expect
        .poll(() => tiles.evaluateAll((els) => els.every((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth > 0)))
        .toBe(true);
      await cameraStill(page);
      // The apps inside the frames change as they load and their data moves, and the islands are other boards' (the
      // session name, the history count); the canvas is what is under test. Settings' crash is found only while it runs
      // live, so it is in the error picture (zoomed to it, live) and masked in the others.
      const apps = page.locator('[data-frame]:not([data-frame="s4"]) :is(iframe.ed-app, .ed-snap)');
      const settings = [frame(page, "s4").getByTestId("editor-frame-body"), header(page, "s4").getByTestId("editor-frame-status")];
      const shot = (name: string, error = false) =>
        expect(page).toHaveScreenshot(`v3-canvas-${name}-${scheme}.png`, {
          mask: [apps, page.locator(".ed-isl"), ...(error ? [] : settings)],
          animations: "disabled",
          maxDiffPixelRatio: 0.01,
        });
      await page.mouse.move(5, 450);
      await shot("rest");
      await frame(page, "s2").hover({ position: { x: 200, y: 200 } });
      await shot("hover");
      await selectFrame(page, "s2");
      await cameraStill(page);
      await shot("selected");
      await selectFrame(page, "s4");
      await page.keyboard.press("Shift+Digit2");
      await expect(header(page, "s4").getByTestId("editor-frame-status")).toHaveText("Error", { timeout: 30_000 });
      await cameraStill(page);
      await shot("error", true);
      const axe = await new AxeBuilder({ page }).include('[data-testid="editor-canvas"]').exclude("iframe").analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    });
  }
});
