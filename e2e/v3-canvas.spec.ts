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
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

const screen = (
  id: string,
  route: string,
  label: string,
  x: number,
  y: number,
) => ({ id, route, label, viewport: "desktop", x, y, w: 1280, h: 800 });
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
  expect(
    src.includes(at),
    "App.tsx still has the line the throw goes before",
  ).toBe(true);
  writeFileSync(
    file,
    src.replace(
      at,
      `  if (path === "/settings") throw new TypeError(${JSON.stringify(THROWS)});\n${at}`,
    ),
  );
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(
    app && existsSync(app),
    `demo copy ${app} should be removed`,
  ).toBeFalsy();
});

type Box = { x: number; y: number; width: number; height: number };

async function open(page: Page, query = "") {
  await page.setViewportSize({ width: 1440, height: 900 });
  // CS-1 (#1526): CS_THROTTLE=4 runs these under a 4x CPU throttle, the busy runner T-CV-08 must stand (#1374).
  const rate = Number(process.env.CS_THROTTLE ?? 1);
  if (rate > 1) {
    // Every step takes about `rate` times as long: the test gets three times its time.
    test.slow();
    await (
      await page.context().newCDPSession(page)
    ).send("Emulation.setCPUThrottlingRate", { rate });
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
  await expect(page.getByTestId("editor-frame")).toHaveCount(4, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute(
    "data-placed",
    "",
    { timeout: 15_000 },
  );
}

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const header = (page: Page, id: string) =>
  frame(page, id).getByTestId("editor-frame-header");

async function boxOf(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
}

const meets = (a: Box, b: Box) =>
  a.x < b.x + b.width - 0.5 &&
  a.x + a.width > b.x + 0.5 &&
  a.y < b.y + b.height - 0.5 &&
  a.y + a.height > b.y + 0.5;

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
  test("T-CV-05: first open and ⇧1 keep every frame inside the safe area, clear of the side island and the inspector", async ({
    page,
  }) => {
    await open(page, "?debug=safe");
    await cameraStill(page);
    // First open: nothing is open beside the rail; every frame (and its header lane) is inside the safe area.
    let safe = await safeRect(page);
    for (const id of ["s1", "s2", "s3", "s4"]) {
      const f = await boxOf(frame(page, id));
      const h = await boxOf(header(page, id));
      expect(f.x, `${id} left`).toBeGreaterThanOrEqual(safe.x - 1);
      expect(f.x + f.width, `${id} right`).toBeLessThanOrEqual(
        safe.x + safe.width + 1,
      );
      expect(h.y, `${id} header top`).toBeGreaterThanOrEqual(safe.y - 1);
      expect(f.y + f.height, `${id} bottom`).toBeLessThanOrEqual(
        safe.y + safe.height + 1,
      );
    }

    // The inspector (a selection) and the Screens panel open, then ⇧1: every frame between the rail's right edge and
    // the inspector's left edge, and none under either.
    await selectFrame(page, "s1");
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute(
      "data-state",
      "open",
    );
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-side")).toHaveAttribute(
      "data-state",
      "open",
    );
    await page.getByTestId("editor-canvas").focus();
    await page.keyboard.press("Shift+Digit1");
    await cameraStill(page);
    const rail = await boxOf(page.getByTestId("editor-side"));
    const insp = await boxOf(page.getByTestId("editor-inspector"));
    safe = await safeRect(page);
    expect(safe.x).toBeCloseTo(rail.x + rail.width + 24, 0);
    expect(safe.x + safe.width).toBeCloseTo(insp.x - 24, 0);
    for (const id of ["s1", "s2", "s3", "s4"]) {
      const f = await boxOf(frame(page, id));
      expect(f.x, `${id} clear of the side island`).toBeGreaterThanOrEqual(
        rail.x + rail.width,
      );
      expect(f.x + f.width, `${id} clear of the inspector`).toBeLessThanOrEqual(
        insp.x,
      );
      expect(f.x).toBeGreaterThanOrEqual(safe.x - 1);
      expect(f.x + f.width).toBeLessThanOrEqual(safe.x + safe.width + 1);
    }
  });

  test("MO-CV-3: opening the Screens panel pans the camera by the change in the safe area's centre", async ({
    page,
  }) => {
    await open(page, "?debug=safe");
    await cameraStill(page);
    const before = await boxOf(frame(page, "s1"));
    const safe0 = await safeRect(page);
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-side")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    const safe1 = await safeRect(page);
    const after = await boxOf(frame(page, "s1"));
    const shift = safe1.x + safe1.width / 2 - (safe0.x + safe0.width / 2);
    expect(shift).toBeGreaterThan(50);
    expect(after.x - before.x).toBeCloseTo(shift, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
    // The inspector opening while Screens stays open keeps every frame clear of both (#1157), and closing it (Esc)
    // keeps the camera (V3-07 MO-INS-2).
    await selectFrame(page, "s1");
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    const insp = await boxOf(page.getByTestId("editor-inspector"));
    const side = await boxOf(page.getByTestId("editor-side"));
    for (const id of ["s1", "s2", "s3", "s4"]) {
      const f = await boxOf(frame(page, id));
      expect(f.x, `${id} clear of the side island`).toBeGreaterThanOrEqual(
        side.x + side.width,
      );
      expect(f.x + f.width, `${id} clear of the inspector`).toBeLessThanOrEqual(
        insp.x,
      );
    }
    const opened = await boxOf(frame(page, "s1"));
    await page.keyboard.press("Escape");
    // Closing, or gone once its exit fade ends.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document
              .querySelector('[data-testid="editor-inspector"]')
              ?.getAttribute("data-state") ?? "gone",
        ),
      )
      .not.toBe("open");
    await cameraStill(page);
    expect(
      (await boxOf(frame(page, "s1"))).x,
      "the camera stays where the inspector's open left it",
    ).toBeCloseTo(opened.x, 0);
    // Closing it pans back.
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);
    await cameraStill(page);
    expect((await boxOf(frame(page, "s1"))).x).toBeCloseTo(before.x, 0);
  });

  test("T-CV-05 / MO-CV-3: selecting a frame opens the inspector, and no other frame ends under it, without ⇧1 (#1157)", async ({
    page,
  }) => {
    // The audit's repro: first open's fit, then a click on a left-hand frame's header opens the inspector over the
    // right-hand frames. The selected frame is clear already, so MO-INS-1 doesn't move; the canvas makes the room.
    const dir = process.env.INSPA_POLISH_DIR;
    await open(page, "?debug=safe");
    await cameraStill(page);
    if (dir)
      await page.screenshot({ path: join(dir, "cv-1157-1-first-open.png") });
    await selectFrame(page, "s1");
    const insp = page.getByTestId("editor-inspector");
    await expect(insp).toHaveAttribute("data-state", "open");
    await cameraStill(page);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-2-inspector-open.png"),
      });
    const i = await boxOf(insp);
    const rail = await boxOf(page.getByTestId("editor-side"));
    for (const id of ["s1", "s2", "s3", "s4"]) {
      const f = await boxOf(frame(page, id));
      expect(f.x + f.width, `${id} clear of the inspector`).toBeLessThanOrEqual(
        i.x,
      );
      expect(f.x, `${id} clear of the side island`).toBeGreaterThanOrEqual(
        rail.x + rail.width,
      );
    }
    // Deselecting keeps the camera (V3-07 MO-INS-2).
    const s1 = await boxOf(frame(page, "s1"));
    await page.keyboard.press("Escape");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document
              .querySelector('[data-testid="editor-inspector"]')
              ?.getAttribute("data-state") ?? "gone",
        ),
      )
      .not.toBe("open");
    await cameraStill(page);
    if (dir)
      await page.screenshot({ path: join(dir, "cv-1157-3-deselected.png") });
    const back = await boxOf(frame(page, "s1"));
    expect(back.x).toBeCloseTo(s1.x, 0);
    expect(back.width).toBeCloseTo(s1.width, 0);
  });

  test("T-CV-05 / MO-CV-3: the audit's order, the inspector open on a frame and then the Screens panel: no frame under either, without ⇧1 (#1157)", async ({
    page,
  }) => {
    // #1157's steps 2 and 3 as the audit ran them: first open's fit, a click on a frame's header (the inspector opens),
    // then the Screens rail icon. The frames are checked right after the panel opens, never after a fit.
    const dir = process.env.INSPA_POLISH_DIR;
    await open(page, "?debug=safe");
    await cameraStill(page);
    await selectFrame(page, "s1");
    const insp = page.getByTestId("editor-inspector");
    await expect(insp).toHaveAttribute("data-state", "open");
    await cameraStill(page);
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-side")).toHaveAttribute(
      "data-state",
      "open",
    );
    await expect(insp).toHaveAttribute("data-state", "open");
    await cameraStill(page);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-4-inspector-then-screens.png"),
      });
    const i = await boxOf(insp);
    const side = await boxOf(page.getByTestId("editor-side"));
    for (const id of ["s1", "s2", "s3", "s4"]) {
      const f = await boxOf(frame(page, id));
      expect(f.x, `${id} clear of the Screens panel`).toBeGreaterThanOrEqual(
        side.x + side.width,
      );
      expect(f.x + f.width, `${id} clear of the inspector`).toBeLessThanOrEqual(
        i.x,
      );
    }
  });

  test("T-CV-05 / MO-CV-3: a selection above the Screens panel's rows, though over it on x: the frame below still ends clear of it (#1157 part 4)", async ({
    page,
  }) => {
    // Dashboard selected and panned up past the panel's top (64 px), with Customers whole below it: the rail's MO-LS-4
    // has nothing to shift (Dashboard isn't under the panel), so the canvas makes the room for Customers.
    const dir = process.env.INSPA_POLISH_DIR;
    await open(page, "?debug=safe");
    await cameraStill(page);
    await selectFrame(page, "s1");
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    // Zoom in to about 50 % over Dashboard (a ⌘-wheel), so the gap between the rows is wide enough to park in.
    const z0 = await boxOf(frame(page, "s1"));
    await page.mouse.move(z0.x + z0.width / 2, z0.y + z0.height / 2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -40);
    await page.keyboard.up("Control");
    await cameraStill(page);
    // Pan so Dashboard (its header lane included) ends at y 40, above the panel, and Customers sits at x 120.
    const s1 = await boxOf(frame(page, "s1"));
    const s3 = await boxOf(frame(page, "s3"));
    await page.mouse.wheel(s3.x - 120, s1.y + s1.height - 40);
    await cameraStill(page);
    const safe = await safeRect(page);
    const top = await boxOf(frame(page, "s1"));
    const below = await boxOf(frame(page, "s3"));
    expect(
      top.y + top.height,
      "Dashboard ends above the panel's rows",
    ).toBeLessThan(63);
    expect(
      below.y - 28,
      "Customers is whole: its header lane in the safe area",
    ).toBeGreaterThanOrEqual(safe.y - 1);
    expect(below.y + below.height).toBeLessThanOrEqual(
      safe.y + safe.height + 1,
    );
    expect(below.x).toBeGreaterThanOrEqual(safe.x - 1);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-4-selection-above-before.png"),
      });
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-side")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-5-selection-above-panel-open.png"),
      });
    const side = await boxOf(page.getByTestId("editor-side"));
    const insp = await boxOf(page.getByTestId("editor-inspector"));
    const after = await boxOf(frame(page, "s3"));
    expect(
      after.x,
      "Customers clear of the Screens panel",
    ).toBeGreaterThanOrEqual(side.x + side.width);
    expect(
      after.x + after.width,
      "Customers clear of the inspector",
    ).toBeLessThanOrEqual(insp.x);
    expect(after.y, "a pan along x only").toBeCloseTo(below.y, 0);
    await expect(frame(page, "s1")).toHaveAttribute("data-selected", "");
  });

  test("T-CV-05 / MO-LS-4: two frames selected, the second under where the Screens panel opens: the panel moves it clear (#1157 part 5)", async ({
    page,
  }) => {
    // Invoices then Customers selected (Invoices is the first, view.selected), Customers parked at x 120 where the panel
    // will open. The canvas yields to the chrome for a covered selection, so the rail's MO-LS-4 has to shift for
    // Customers too, not only for the first selected frame.
    const dir = process.env.INSPA_POLISH_DIR;
    await open(page, "?debug=safe");
    await cameraStill(page);
    await selectFrame(page, "s2");
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    await header(page, "s3").click({
      position: { x: 24, y: 10 },
      modifiers: ["Shift"],
    });
    await expect(frame(page, "s3")).toHaveAttribute("data-selected", "");
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
    await cameraStill(page);
    // Pan so Customers' left edge sits at x 120 (under where the panel opens) and Invoices stays right of it.
    const s3 = await boxOf(frame(page, "s3"));
    await page.mouse.move(700, 450);
    await page.mouse.wheel(s3.x - 120, 0);
    await cameraStill(page);
    const before = await boxOf(frame(page, "s3"));
    const first = await boxOf(frame(page, "s2"));
    expect(before.x, "Customers parked where the panel opens").toBeCloseTo(
      120,
      0,
    );
    expect(
      first.x,
      "Invoices, the first selected frame, is right of the panel's edge",
    ).toBeGreaterThan(305 + 24);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-6-two-selected-before.png"),
      });
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-side")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-7-two-selected-panel-open.png"),
      });
    const side = await boxOf(page.getByTestId("editor-side"));
    const after = await boxOf(frame(page, "s3"));
    expect(
      after.x,
      "Customers clear of the Screens panel",
    ).toBeGreaterThanOrEqual(side.x + side.width);
    expect(after.y, "a pan along x only").toBeCloseTo(before.y, 0);
    await expect(frame(page, "s3")).toHaveAttribute("data-selected", "");
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  });

  test("T-CV-05 / MO-INS-1: a marquee picks two frames, the second under where the inspector opens: the inspector moves it clear (#1157 part 5)", async ({
    page,
  }) => {
    // Dashboard and Invoices marquee-picked with Invoices' right edge where the inspector will open: Dashboard (the first,
    // view.selected) is clear of it, so MO-INS-1 has to measure Invoices too, as the canvas yields for it.
    const dir = process.env.INSPA_POLISH_DIR;
    await open(page, "?debug=safe");
    await cameraStill(page);
    // Zoom out over the middle (a ⌘-wheel) so the top row is narrow enough to clear the inspector with room to spare.
    await page.mouse.move(720, 450);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 120);
    await page.keyboard.up("Control");
    await cameraStill(page);
    // Pan so Invoices' right edge sits at x 1250, under where the inspector (left edge 1132) opens.
    const s2 = await boxOf(frame(page, "s2"));
    await page.mouse.wheel(s2.x + s2.width - 1250, 0);
    await cameraStill(page);
    const s1 = await boxOf(frame(page, "s1"));
    const inv = await boxOf(frame(page, "s2"));
    expect(inv.x + inv.width).toBeCloseTo(1250, 0);
    expect(s1.x, "room left of Dashboard for the shift").toBeGreaterThan(
      68 + (1250 - 1132) + 24,
    );
    // A quick marquee from the empty canvas above-left of Dashboard to just past Invoices' bottom-right corner: its
    // first move already touches both, so the inspector opens over the two. (A slow one that picks Dashboard first opens
    // the inspector over Dashboard alone, mid-gesture; nothing makes room after its release yet, see #1157.)
    await page.mouse.move(s1.x - 20, s1.y - 60);
    await page.mouse.down();
    await page.mouse.move(inv.x + inv.width - 20, inv.y + inv.height + 8);
    await page.mouse.up();
    await expect(frame(page, "s1")).toHaveAttribute("data-selected", "");
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
    await expect(frame(page, "s3")).not.toHaveAttribute("data-selected", "");
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    if (dir)
      await page.screenshot({
        path: join(dir, "cv-1157-8-marquee-inspector-open.png"),
      });
    const insp = await boxOf(page.getByTestId("editor-inspector"));
    const after = await boxOf(frame(page, "s2"));
    expect(
      after.x + after.width,
      "Invoices clear of the inspector",
    ).toBeLessThanOrEqual(insp.x);
    expect(after.y, "a pan along x only").toBeCloseTo(inv.y, 0);
    expect(
      (await boxOf(frame(page, "s1"))).x,
      "Dashboard not pushed under the rail",
    ).toBeGreaterThanOrEqual(68 - 1);
  });

  test("T-CV-05 / MO-CV-3: with nothing selected, opening the Screens panel leaves no frame under it, without ⇧1 (#1157)", async ({
    page,
  }) => {
    await open(page, "?debug=safe");
    // A narrow window, so the fitted frames fill the safe area's width: a pan alone can't clear the panel.
    await page.setViewportSize({ width: 900, height: 900 });
    await page.getByTestId("editor-canvas").focus();
    await page.keyboard.press("Shift+Digit1");
    await cameraStill(page);
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-side")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    const side = await boxOf(page.getByTestId("editor-side"));
    const safe = await safeRect(page);
    for (const id of ["s1", "s2", "s3", "s4"]) {
      const f = await boxOf(frame(page, id));
      expect(f.x, `${id} clear of the panel`).toBeGreaterThanOrEqual(
        side.x + side.width,
      );
      expect(f.x, `${id} inside the safe area`).toBeGreaterThanOrEqual(
        safe.x - 1,
      );
      expect(f.x + f.width, `${id} inside the safe area`).toBeLessThanOrEqual(
        safe.x + safe.width + 1,
      );
    }
    // Closing it goes back to the fit it left.
    const s1 = await boxOf(frame(page, "s1"));
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);
    await cameraStill(page);
    expect((await boxOf(frame(page, "s1"))).width).toBeGreaterThan(s1.width);
  });

  test("T-CV-06: no island, selection bar or chip covers a frame's header lane", async ({
    page,
  }) => {
    await open(page);
    await cameraStill(page);
    const check = async (when: string) => {
      const chrome = await chromeBoxes(page);
      for (const sel of [
        '[data-testid="editor-selbar"]',
        '[data-testid="editor-selbar-tag"]',
      ]) {
        for (const l of await page.locator(sel).all())
          if (await l.isVisible())
            chrome.push({ name: sel, box: await boxOf(l) });
      }
      for (const id of ["s1", "s2", "s3", "s4"]) {
        const h = await boxOf(header(page, id));
        for (const c of chrome)
          expect(
            meets(h, c.box),
            `${when}: ${id}'s header under ${c.name}`,
          ).toBe(false);
        // And the header is what is on top at its centre.
        const hit = await page.evaluate(
          ({ x, y, id }) =>
            !!document
              .elementFromPoint(x, y)
              ?.closest(
                `[data-frame="${id}"] [data-testid="editor-frame-header"]`,
              ),
          { x: h.x + Math.min(h.width / 2, 40), y: h.y + h.height / 2, id },
        );
        expect(hit, `${when}: ${id}'s header is on top at its centre`).toBe(
          true,
        );
      }
    };
    await check("at rest");
    // A frame selected (inspector open). The first frame: MO-INS-1 clears a selected right-hand frame of the inspector
    // by panning, which at fit-all pushes its left-hand neighbour under the side island (a refit-on-open would not;
    // a founder call on #1089).
    await selectFrame(page, "s1");
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute(
      "data-state",
      "open",
    );
    await cameraStill(page);
    await check("a frame selected");
    // An element at the very top edge of a frame: the app's sidebar logo on Dashboard. It is part of the app's shell,
    // so a plain press selects the screen (SR-4, #1139); ⌘-click reaches it, chip "… · on every screen".
    const app = page.frameLocator('[data-frame="s1"] iframe.ed-app');
    const brand = (await app.locator(".sidebar__brand").boundingBox())!;
    await page.mouse.move(brand.x + 4, brand.y + 4);
    await page.keyboard.down("ControlOrMeta");
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("ControlOrMeta");
    await expect(page.getByTestId("editor-sel")).toBeVisible();
    await expect(page.getByTestId("editor-selbar-tag")).toContainText(
      "on every screen",
    );
    await cameraStill(page);
    await check("an element at a frame's top edge selected");
  });

  test("T-CV-07: header chips are hidden at rest, quiet on hover and islands on selection", async ({
    page,
  }) => {
    await open(page);
    await cameraStill(page);
    const chips = (id: string) =>
      header(page, id).locator(
        '[data-testid="editor-frame-state"], [data-testid="editor-frame-size"], [data-testid="editor-frame-theme"]',
      );
    // At rest (nothing hovered or selected): none of the chips shows.
    await page.mouse.move(5, 450);
    for (const id of ["s1", "s2"]) {
      const all = await chips(id).all();
      expect(all.length, `${id} has its chips mounted`).toBeGreaterThan(0);
      for (const c of all) await expect(c).toBeHidden();
    }
    // Hover a frame: its chips show, quiet.
    await frame(page, "s2").hover({ position: { x: 200, y: 200 } });
    for (const c of await chips("s2").all()) {
      await expect(c).toBeVisible();
      await expect(c).toHaveAttribute("data-tone", "quiet");
    }
    for (const c of await chips("s1").all()) await expect(c).toBeHidden();
    // Select it: they are islands.
    await selectFrame(page, "s2");
    for (const c of await chips("s2").all()) {
      await expect(c).toBeVisible();
      await expect(c).toHaveAttribute("data-tone", "island");
    }
    await expect(
      header(page, "s2").getByTestId("editor-frame-menu-chip"),
    ).toHaveAttribute("data-tone", "island");
  });

  test("T-CV-10: a screen that throws says Error in its header; Ask to fix puts the error in the composer", async ({
    page,
  }) => {
    await open(page);
    // Settings live (at the fit all four are snapshots under 40%): ⇧2 to it.
    await selectFrame(page, "s4");
    await page.keyboard.press("Shift+Digit2");
    const status = header(page, "s4").getByTestId("editor-frame-status");
    await expect(status).toHaveText("Error", { timeout: 30_000 });
    // Status always comes with a word, never only a colour; the other screens say nothing.
    await expect(
      header(page, "s1").getByTestId("editor-frame-status"),
    ).toHaveCount(0);
    await frame(page, "s4").getByRole("button", { name: "Ask to fix" }).click();
    await expect(
      page
        .getByTestId("composer")
        .locator("textarea, [contenteditable=true]")
        .first(),
    ).toContainText(THROWS);
  });

  test("the canvas is a region named for its screens, and the frames are a list", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByTestId("editor-canvas")).toHaveAttribute(
      "aria-label",
      "Canvas, 4 screens",
    );
    const list = page.getByRole("list", { name: "Screens" });
    await expect(list.getByRole("listitem")).toHaveCount(4);
    await expect(frame(page, "s2")).toHaveAttribute("role", "listitem");
    await expect(frame(page, "s2")).toHaveAttribute(
      "aria-label",
      /^Invoices, \/invoices/,
    );
  });
});

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-CV-08: ⇧1 runs the camera spring on the world layer; ⇧2 100 ms later retargets with no jump", async ({
    page,
  }) => {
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
        new Promise<
          {
            t: number;
            x: number;
            y: number;
            anims: string[];
            flying: boolean;
          }[]
        >((resolve) => {
          const out: {
            t: number;
            x: number;
            y: number;
            anims: string[];
            flying: boolean;
          }[] = [];
          const key = (code: string, key: string) =>
            document.dispatchEvent(
              new KeyboardEvent("keydown", {
                key,
                code,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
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
                for (const p of Object.keys(k))
                  if (
                    ![
                      "offset",
                      "easing",
                      "composite",
                      "computedOffset",
                    ].includes(p)
                  )
                    anims.push(p);
            }
            out.push({
              t: now,
              x: r.x + r.width / 2,
              y: r.y + r.height / 2,
              anims,
              flying: world.dataset.state === "moving",
            });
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
    for (const s of samples)
      for (const p of s.anims) expect(["transform"]).toContain(p);
    // No jump: per 16.7 ms of time, Invoices' centre moves at most 40 px. A dropped frame on a busy machine is a longer
    // gap, not a jump; the camera is stepped in one rAF callback and drawn in the next (Canvas.tsx useCameraWriter),
    // so a sample can show the step of a frame up to two frames before it: the time is the longest of those gaps.
    const gap = (i: number) => (i >= 1 ? samples[i]!.t - samples[i - 1]!.t : 0);
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!;
      const b = samples[i]!;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const per = (d * 16.7) / Math.max(16.7, gap(i), gap(i - 1), gap(i - 2));
      expect(
        per,
        `sample ${i} at ${Math.round(b.t)} ms moved ${d.toFixed(1)} px in ${(b.t - a.t).toFixed(1)} ms`,
      ).toBeLessThanOrEqual(40);
    }
  });

  test("T-CV-08: ⇧2 lands on the selection fitted in the safe area", async ({
    page,
  }) => {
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
      new MutationObserver(() => states.push(w.dataset.state ?? "")).observe(
        w,
        { attributes: true, attributeFilter: ["data-state"] },
      );
    });
    await page.keyboard.press("Shift+Digit2");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __worldStates: string[] }).__worldStates,
        ),
      )
      .toContain("moving");
    await expect(page.locator("[data-world]")).toHaveAttribute(
      "data-state",
      "still",
    );
    await cameraStill(page);
    const safe = await safeRect(page);
    const f = await boxOf(frame(page, "s2"));
    expect(f.x + f.width / 2).toBeCloseTo(safe.x + safe.width / 2, 0);
    expect(f.x).toBeGreaterThanOrEqual(safe.x - 1);
    expect(f.x + f.width).toBeLessThanOrEqual(safe.x + safe.width + 1);
  });

  test("T-CV-09: on first open the frames rise in flow order, each after its first paint, 40 ms apart", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Record when each frame is painted and when it starts to open, from before the editor's first render.
    await page.addInitScript(() => {
      const log: { id: string; what: string; t: number; delay?: number }[] = [];
      (window as unknown as { __arrival: typeof log }).__arrival = log;
      new MutationObserver((muts) => {
        for (const m of muts) {
          const el = m.target as HTMLElement;
          if (
            m.type !== "attributes" ||
            !el.dataset?.frame ||
            el.dataset.testid !== "editor-frame"
          )
            continue;
          if (
            m.attributeName === "data-painted" &&
            el.hasAttribute("data-painted")
          )
            log.push({
              id: el.dataset.frame,
              what: "painted",
              t: performance.now(),
            });
          if (m.attributeName === "data-state") {
            const anim = el
              .getAnimations()
              .find((a) => (a as CSSAnimation).animationName);
            log.push({
              id: el.dataset.frame,
              what: el.dataset.state ?? "",
              t: performance.now(),
              delay: Number(anim?.effect?.getTiming().delay ?? 0),
            });
          }
        }
      }).observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-painted", "data-state"],
      });
    });
    await page.goto(baseUrl);
    await expect(page.getByTestId("editor-frame")).toHaveCount(4, {
      timeout: 30_000,
    });
    for (const id of ["s1", "s2", "s3", "s4"])
      await expect(frame(page, id)).toHaveAttribute("data-state", "open", {
        timeout: 15_000,
      });
    const log = await page.evaluate(
      () =>
        (
          window as unknown as {
            __arrival: {
              id: string;
              what: string;
              t: number;
              delay?: number;
            }[];
          }
        ).__arrival,
    );
    const first = (id: string, what: string) =>
      log.find((e) => e.id === id && e.what === what);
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
      expect(
        starts[i]! - starts[i - 1]!,
        `frame ${i} starts 40 ms after frame ${i - 1}`,
      ).toBeGreaterThanOrEqual(30);
      expect(starts[i]! - starts[i - 1]!).toBeLessThanOrEqual(50);
    }
    const opened = order.map((id) => first(id, "open")!.t);
    for (let i = 1; i < opened.length; i++)
      expect(opened[i]!).toBeGreaterThanOrEqual(opened[i - 1]!);
  });
});

// T-CV-11 here: rest, hover, selected and error, light and dark. Loading, empty and draft are not covered yet (#1089).
test.describe("T-CV-11: the design stages, light and dark", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: rest, hover, selected and error; axe on the canvas`, async ({
      page,
    }) => {
      // Four pictures, an error that may take 30 s to show and axe, on a loaded runner: more than the default 30 s
      // harness timeout (locally under load the run ended inside axe, #1688). Not a budget: no step waits longer.
      test.setTimeout(90_000);
      // The frames' snapshot tiles (GET /api/canvas/shot, hostSnapshots.ts) are not under test here: they are masked
      // like the apps. But whether a frame has one depends on the clock and on the tests before: for the first
      // BOOT_MS only a shot this server already kept is asked for, then every frame asks for one. So the bodies were
      // white blocks or masked tiles depending on how long the open took and on which tests ran first on this worker,
      // and the pictures differed by whole frame bodies (CI: 1, 2 and 3 bodies, 0.13 / 0.25 / 0.37 of the page,
      // #1688). Every shot answers "none" (the frame's tile hides itself and shows its block), as it does in the boot
      // window the baselines were taken in, so each picture is the same whatever the timing.
      await page.route("**/api/canvas/shot**", (route) =>
        route.fulfill({ status: 404, body: "" }),
      );
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      // At the fit (under 40%) every frame is a snapshot tile. The daemon's tiles depend on timing: for its first 5 s
      // the canvas only asks for a tile the daemon already kept (hostSnapshots.ts BOOT_MS), so a frame was white or a
      // tile depending on whether an earlier test's page had lived long enough to get one shot (#1498: 37% of the
      // picture differed). The fake source gives every frame its tile at once; the test waits until each has loaded.
      await open(page, "?snapshots=fake");
      const tiles = page.locator("[data-frame] img.ed-snap");
      await expect(tiles).toHaveCount(4);
      await expect
        .poll(() =>
          tiles.evaluateAll((els) =>
            els.every(
              (e) =>
                (e as HTMLImageElement).complete &&
                (e as HTMLImageElement).naturalWidth > 0,
            ),
          ),
        )
        .toBe(true);
      await cameraStill(page);
      // The apps inside the frames change as they load and their data moves, and the islands are other boards' (the
      // session name, the history count); the canvas is what is under test. Settings' crash is found only while it runs
      // live, so it is in the error picture (zoomed to it, live) and masked in the others.
      const apps = page.locator(
        '[data-frame]:not([data-frame="s4"]) :is(iframe.ed-app, .ed-snap)',
      );
      const settings = [
        frame(page, "s4").getByTestId("editor-frame-body"),
        header(page, "s4").getByTestId("editor-frame-status"),
      ];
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
      await expect(
        header(page, "s4").getByTestId("editor-frame-status"),
      ).toHaveText("Error", { timeout: 30_000 });
      await cameraStill(page);
      await shot("error", true);
      const axe = await new AxeBuilder({ page })
        .include('[data-testid="editor-canvas"]')
        .exclude("iframe")
        .analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    });
  }
});
