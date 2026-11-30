// Playwright project `editor-camera` (derived from this file, see e2e/projects.mjs): the new editor's canvas ground and
// camera (#405; master doc › E03 Canvas, SH-1 and SH-2; E14 System, SY-1, SY-2 and SY-6) on examples/ledgerly, behind
// `?editor=2`:
//   1. ⌘+ / ⌘− walk the presets 4, 10, 25, 50, 75, 100, 150, 200 and 400% (the zoom readout), and stop at the ends;
//      the grid is 20 px from 50%, 40 px from 25% to 50% and gone below 25%.
//   2. ⇧1 fits every frame, ⇧2 the selected one (nothing selected: nothing), ⌘0 goes to 100%. A WebKit pinch
//      (gesture events, synthetic here) zooms about the pointer.
//   3. F flies to the selected frame and lands on it; a wheel mid-flight stops it where it is; F does nothing while a
//      text field has focus; with reduced motion F jumps. The navigator's + and a press on the minimap mid-flight are
//      input too: the flight stops at once and never overwrites the camera they set.
//   4. The empty canvas: a click clears the selection, a drag marquee-selects the frames it touches, a double-click
//      adds nothing, a right-click opens the canvas menu (only Fit all works yet).
//   5. Past the soft bounds the camera eases back once the wheel is still.
//   6. The camera is this person's: it survives a reload, and the shared canvas document has no camera in it.
//   7. The ground follows Settings › Appearance: Light (neutral) or Dark (#596).
//   8. The frame-timing check (SY-6): no main-thread task over 50 ms during a pan and zoom over the demo's frames.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Three screens in a row and a flow through them.
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2880, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-camera-");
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

/** Opens the new editor at 1440 × 900 and waits for its three frames. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText(/^\d+%$/);
}

const pct = (page: Page) => page.getByTestId("editor-zoom-pct");
const canvas = (page: Page) => page.getByTestId("editor-canvas");
const frame = (page: Page, name: string) => page.getByRole("group", { name: new RegExp(`^${name}, `) });
/** An empty spot of the canvas: under the frames, which sit in a row through the middle once fitted. */
const emptyAt = { x: 720, y: 820 };
/** The canvas writes the camera to the DOM on the next animation frame: wait for it before reading a frame's box. */
const drawn = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

test("⌘+ / ⌘− walk the presets and stop at the ends; the grid thins out as the camera zooms away", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+0");
  await expect(pct(page)).toHaveText("100%");
  await expect(canvas(page)).toHaveAttribute("data-grid", "20");
  for (const want of ["150%", "200%", "400%", "400%"]) {
    await page.keyboard.press("Control+=");
    await expect(pct(page)).toHaveText(want);
  }
  const seen: string[] = [];
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press("Control+-");
    const want = ["200%", "150%", "100%", "75%", "50%", "25%", "10%", "4%", "4%"][i]!;
    await expect(pct(page)).toHaveText(want);
    seen.push(want);
    // The readout renders with React; the grid is written by the camera's subscription on the next animation frame,
    // so the grid is read with retrying assertions (under load the two can be a frame apart).
    const size = () => canvas(page).evaluate((el) => getComputedStyle(el).backgroundSize);
    const image = () => canvas(page).evaluate((el) => getComputedStyle(el).backgroundImage);
    const z = Number.parseInt(want, 10) / 100;
    if (z >= 0.5) {
      await expect(canvas(page), want).toHaveAttribute("data-grid", "20");
      await expect.poll(size, { message: want }).toBe(`${20 * z}px ${20 * z}px`);
    } else if (z >= 0.25) {
      await expect(canvas(page), want).toHaveAttribute("data-grid", "40");
      await expect.poll(size, { message: want }).toBe(`${40 * z}px ${40 * z}px`);
    } else {
      await expect(canvas(page), want).toHaveAttribute("data-grid", "none");
      await expect.poll(image, { message: want }).toBe("none");
    }
  }
  expect(seen).toHaveLength(9);
});

test("⇧1 fits all, ⇧2 zooms to the selection (nothing selected: nothing), ⌘0 is 100%", async ({ page }) => {
  await open(page);
  const fitted = await pct(page).textContent();
  await page.keyboard.press("Control+0");
  await expect(pct(page)).toHaveText("100%");
  await page.keyboard.press("Shift+!");
  await expect(pct(page)).toHaveText(fitted!);

  // Nothing selected: ⇧2 does nothing.
  await page.keyboard.press("Shift+@");
  await page.waitForTimeout(100);
  await expect(pct(page)).toHaveText(fitted!);

  // Invoices selected: ⇧2 fills the window with it, centred.
  const invoices = frame(page, "Invoices");
  await invoices.click();
  await expect(invoices).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Shift+@");
  await expect(pct(page)).not.toHaveText(fitted!);
  await drawn(page);
  const f = await box(invoices);
  expect(Math.abs(f.x + f.width / 2 - 720)).toBeLessThan(2);
  expect(f.width).toBeGreaterThan(1000);
  await page.keyboard.press("Control+0");
  await expect(pct(page)).toHaveText("100%");
});

test("a WebKit pinch (gesture events) zooms about the pointer, direct; a ⌘-wheel during it does not zoom twice", async ({ page }) => {
  // Chromium can't make a real trackpad GestureEvent, but it dispatches synthetic ones: this checks the canvas
  // listens (the unit test in canvasCamera.test.ts covers the ratios, the clamps and the anchor fallbacks).
  await open(page);
  await page.keyboard.press("Control+0");
  await expect(pct(page)).toHaveText("100%");
  await drawn(page);
  const invoices = frame(page, "Invoices");
  const before = await box(invoices);
  const at = { x: 600, y: 400 };
  const gesture = (type: string, scale: number) =>
    page.evaluate(
      ({ type, scale, at }) => {
        const target = document.elementFromPoint(at.x, at.y)!;
        const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: at.x, clientY: at.y });
        target.dispatchEvent(e);
        return e.defaultPrevented;
      },
      { type, scale, at },
    );
  expect(await gesture("gesturestart", 1)).toBe(true);
  expect(await gesture("gesturechange", 1.5)).toBe(true);
  expect(await gesture("gesturechange", 2)).toBe(true);
  await expect(pct(page)).toHaveText("200%");
  // A ⌘-wheel while the pinch is on (a WebKit that sent both) leaves the zoom to the gesture events.
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await page.waitForTimeout(50);
  await expect(pct(page)).toHaveText("200%");
  await drawn(page);
  const after = await box(invoices);
  // The point under the pointer stayed under it: its offset from the frame's corner doubled.
  expect(Math.abs((at.x - before.x) * 2 - (at.x - after.x))).toBeLessThan(1.5);
  expect(Math.abs((at.y - before.y) * 2 - (at.y - after.y))).toBeLessThan(1.5);
  expect(await gesture("gestureend", 2)).toBe(true);
  // Once the pinch is over, ⌘-wheel zooms again.
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await expect(pct(page)).not.toHaveText("200%");
});

test.describe("with motion", () => {
  // The config turns motion off for every spec (#744); this one is about the motion.
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("F flies to the selected frame and lands on it; a wheel mid-flight stops it where it is", async ({ page }) => {
    await open(page);
    const fitted = await pct(page).textContent();
    const customers = frame(page, "Customers");
    await customers.click();
    // Where ⇧2 puts it is where F lands.
    await page.keyboard.press("Shift+@");
    const target = await pct(page).textContent();
    await drawn(page);
    const landed = await box(customers);
    await page.keyboard.press("Shift+!");
    await expect(pct(page)).toHaveText(fitted!);

    // The flight: under way (every frame's zoom readout recorded), then over, on the frame.
    await page.evaluate(() => {
      const w = window as unknown as { __flight: { flying: boolean; pct: string; t: number }[] };
      w.__flight = [];
      const el = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]')!;
      const readout = document.querySelector('[data-testid="editor-zoom-pct"]')!;
      const t0 = performance.now();
      const look = () => {
        w.__flight.push({ flying: el.hasAttribute("data-flying"), pct: readout.textContent ?? "", t: Math.round(performance.now() - t0) });
        if (w.__flight.length < 90) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.keyboard.press("f");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __flight: unknown[] }).__flight.length), { timeout: 5_000 }).toBe(90);
    const samples = await page.evaluate(() => (window as unknown as { __flight: { flying: boolean; pct: string; t: number }[] }).__flight);
    const flyingFor = samples.filter((s) => s.flying);
    expect(flyingFor.length, JSON.stringify(samples)).toBeGreaterThan(5);
    // In between: the readout passed through zooms that are neither where it started nor where it lands.
    expect(new Set(flyingFor.map((s) => s.pct)).size).toBeGreaterThan(2);
    await expect(canvas(page)).not.toHaveAttribute("data-flying", "", { timeout: 2_000 });
    await expect(pct(page)).toHaveText(target!);
    await drawn(page);
    const end = await box(customers);
    expect(Math.abs(end.x - landed.x)).toBeLessThan(1.5);
    expect(Math.abs(end.width - landed.width)).toBeLessThan(1.5);

    // Again from the fitted camera, stopped by a wheel (a pan) right after it starts: it stays where it was stopped.
    // The wheel follows F with no wait in between, and the probe's flyingBefore guard, not a timer, proves it landed
    // mid-flight. A fixed wait plus a round trip under load outlasted a short flight (1 run in 3 locally, #322), and
    // the zoom readout eases into the target's percentage before the flight ends, so "not the target" did not prove
    // a stop either. Under load the wheel can still miss a flight: then the attempt is made again, at most 3 times.
    let probe: ClickProbe | undefined;
    for (let attempt = 0; attempt < 3 && !probe?.flyingBefore; attempt++) {
      await page.keyboard.press("Shift+!");
      await expect(pct(page)).toHaveText(fitted!);
      await page.mouse.move(emptyAt.x, emptyAt.y);
      await armClickProbe(page, '[data-testid="editor-canvas"]', "wheel");
      await page.keyboard.press("f");
      await page.mouse.wheel(0, 10);
      await expect.poll(async () => (await readClickProbe(page)).flyingAfter).not.toBeNull();
      probe = await readClickProbe(page);
      await expect(canvas(page)).not.toHaveAttribute("data-flying", "", { timeout: 2_000 });
    }
    expect(probe!.flyingBefore, "the wheel landed mid-flight").toBe(true);
    expect(probe!.flyingAfter, "the wheel stopped the flight at once").toBe(false);
    // Where it stopped is where it stays: the readout of the moment the wheel came, 700 ms later.
    await expect(pct(page)).toHaveText(probe!.pctBefore);
    await page.waitForTimeout(700);
    await expect(pct(page)).toHaveText(probe!.pctBefore);
  });

  test("the navigator's + mid-flight stops the flight there, and the flight never overwrites its zoom", async ({ page }) => {
    await open(page);
    const fitted = await pct(page).textContent();
    const customers = frame(page, "Customers");
    await customers.click();
    await page.keyboard.press("Shift+@");
    const target = await pct(page).textContent();
    await page.keyboard.press("Shift+!");
    await expect(pct(page)).toHaveText(fitted!);

    // Around the click: whether the flight was under way just before the navigator's handler ran (capture phase,
    // before React's), the readout it stepped from, and whether the flight was still on just after (bubble phase).
    // A flight lasts 280 to 520 ms. Under load a locator click's actionability checks (and every other round trip)
    // can outlast it, so the pointer waits over + before F, and the press is a bare down and up: nothing in between.
    // The probe's flyingBefore guard, not a wait, proves the click landed mid-flight.
    const plus = await box(page.getByTestId("editor-zoom-in"));
    await page.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2);
    await armClickProbe(page, '[data-testid="editor-zoom-in"]');
    await page.keyboard.press("f");
    await page.mouse.down();
    await page.mouse.up();
    const probe = await readClickProbe(page);
    expect(probe.flyingBefore, "the click landed mid-flight").toBe(true);
    expect(probe.flyingAfter, "the click stopped the flight at once").toBe(false);

    // The navigator's step from the mid-flight zoom: the next preset above the readout it stepped from.
    const expected = `${Math.round(nextPreset(Number.parseInt(probe.pctBefore, 10) / 100) * 100)}%`;
    expect(expected, "the navigator's step is not where F lands, so the test tells them apart").not.toBe(target);
    await expect(pct(page)).toHaveText(expected);
    await page.waitForTimeout(900);
    await expect(canvas(page)).not.toHaveAttribute("data-flying", "");
    await expect(pct(page)).toHaveText(expected);
  });

  test("a press on the minimap mid-flight stops the flight, and the camera stays where the map put it", async ({ page }) => {
    await open(page);
    // M first: a key is input, so pressed after F it would stop the flight itself.
    await page.keyboard.press("m");
    await expect(page.getByTestId("editor-minimap")).toBeVisible();
    await frame(page, "Customers").click();
    // Centre the map press on Dashboard's place on the map (the first frame): F flies to Customers, the far end.
    const spot = await box(page.getByTestId("editor-minimap-frame").first());
    // The view box draws over the map's frames and moves every frame: press the spot itself, not a locator. As with
    // the navigator's +, the pointer waits over the spot before F and the press is a bare down: no round trip between
    // F and the press, which under load could outlast the flight. The probe's flyingBefore guard proves it was mid-flight.
    await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await armClickProbe(page, '[data-testid="editor-minimap-map"]', "pointerdown");
    await page.keyboard.press("f");
    await page.mouse.down();
    await page.mouse.up();
    const probe = await readClickProbe(page);
    expect(probe.flyingBefore, "the press landed mid-flight").toBe(true);
    expect(probe.flyingAfter, "the press stopped the flight at once").toBe(false);

    await page.waitForTimeout(900);
    await expect(canvas(page)).not.toHaveAttribute("data-flying", "");
    // The map keeps the zoom and centres the window on the spot pressed: Dashboard, not the flight's Customers.
    await expect(pct(page)).toHaveText(probe.pctBefore);
    await drawn(page);
    const c = await box(canvas(page));
    const d = await box(frame(page, "Dashboard"));
    expect(Math.abs(d.x + d.width / 2 - (c.x + c.width / 2))).toBeLessThan(24);
    expect(Math.abs(d.y + d.height / 2 - (c.y + c.height / 2))).toBeLessThan(24);
  });
});

/** The presets ⌘+ and the navigator's + step through (camera.ts ZOOM_PRESETS): the next one above `zoom`. */
function nextPreset(zoom: number): number {
  return [0.04, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4].find((p) => p > zoom * (1 + 1e-3)) ?? 4;
}

interface ClickProbe {
  flyingBefore: boolean | null;
  flyingAfter: boolean | null;
  pctBefore: string;
}

/**
 * Records, on the first `type` event on `selector`, whether the canvas was flying and what the readout said before any
 * handler ran (capture on window), and whether it was flying after they all ran (bubble on window).
 */
async function armClickProbe(page: Page, selector: string, type: "click" | "pointerdown" | "wheel" = "click") {
  await page.evaluate(
    ({ selector, type }) => {
      const w = window as unknown as { __probe: ClickProbe };
      w.__probe = { flyingBefore: null, flyingAfter: null, pctBefore: "" };
      const flying = () => document.querySelector('[data-testid="editor-canvas"]')!.hasAttribute("data-flying");
      const on = (e: Event) => e.target instanceof Element && !!e.target.closest(selector);
      const before = (e: Event) => {
        if (!on(e) || w.__probe.flyingBefore !== null) return;
        w.__probe.flyingBefore = flying();
        w.__probe.pctBefore = document.querySelector('[data-testid="editor-zoom-pct"]')!.textContent ?? "";
      };
      const after = (e: Event) => {
        if (!on(e) || w.__probe.flyingAfter !== null) return;
        w.__probe.flyingAfter = flying();
      };
      window.addEventListener(type, before, true);
      window.addEventListener(type, after);
    },
    { selector, type },
  );
}

async function readClickProbe(page: Page): Promise<ClickProbe> {
  return page.evaluate(() => (window as unknown as { __probe: ClickProbe }).__probe);
}

test("F does nothing while a text field has focus, or with nothing selected", async ({ page }) => {
  await open(page);
  const fitted = await pct(page).textContent();
  await page.keyboard.press("f");
  await page.waitForTimeout(150);
  await expect(canvas(page)).not.toHaveAttribute("data-flying", "");
  await expect(pct(page)).toHaveText(fitted!);

  await frame(page, "Invoices").click();
  // The new editor has no text field of its own yet: a stand-in in its DOM, as the inspector's fields will be.
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.setAttribute("data-testid", "stand-in-field");
    input.style.cssText = "position:fixed;left:400px;top:12px;z-index:9";
    document.querySelector('[data-testid="editor"]')!.appendChild(input);
  });
  const field = page.getByTestId("stand-in-field");
  await field.focus();
  await page.keyboard.press("f");
  await expect(field).toHaveValue("f");
  await page.waitForTimeout(150);
  await expect(canvas(page)).not.toHaveAttribute("data-flying", "");
  await expect(pct(page)).toHaveText(fitted!);
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("F jumps: the camera is on the frame at once, with no flight", async ({ page }) => {
    await open(page);
    const invoices = frame(page, "Invoices");
    await invoices.click();
    await page.keyboard.press("Shift+@");
    const target = await pct(page).textContent();
    await page.keyboard.press("Shift+!");
    await expect(pct(page)).not.toHaveText(target!);
    // Watch every frame from F on: the zoom readout goes straight to the target, nothing in between.
    await page.evaluate(() => {
      const w = window as unknown as { __zooms: string[] };
      w.__zooms = [];
      const el = document.querySelector('[data-testid="editor-zoom-pct"]')!;
      let n = 0;
      const look = () => {
        w.__zooms.push(el.textContent ?? "");
        if (++n < 40) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.keyboard.press("f");
    await expect(pct(page)).toHaveText(target!);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __zooms: string[] }).__zooms.length)).toBe(40);
    const zooms = await page.evaluate(() => (window as unknown as { __zooms: string[] }).__zooms);
    expect(new Set(zooms).size, `zooms seen: ${[...new Set(zooms)].join(", ")}`).toBeLessThanOrEqual(2);
  });
});

test("the empty canvas: a click clears, a drag marquee-selects, a double-click adds nothing, a right-click opens its menu", async ({ page }) => {
  await open(page);
  const fitted = await pct(page).textContent();
  const [dashboard, invoices, customers] = [frame(page, "Dashboard"), frame(page, "Invoices"), frame(page, "Customers")];

  // A drag from below the first two frames up over them selects both, and not the third.
  const d = await box(dashboard);
  const i = await box(invoices);
  await page.mouse.move(d.x + 10, d.y + d.height + 40);
  await page.mouse.down();
  await page.mouse.move(i.x + 20, i.y + i.height - 20, { steps: 6 });
  await expect(page.getByTestId("editor-marquee")).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId("editor-marquee")).toBeHidden();
  await expect(dashboard).toHaveAttribute("data-selected", "");
  await expect(invoices).toHaveAttribute("data-selected", "");
  await expect(customers).not.toHaveAttribute("data-selected", "");
  // The drag did not pan.
  expect((await box(dashboard)).x).toBeCloseTo(d.x, 0);

  // A click on the empty canvas clears the selection.
  await page.mouse.click(emptyAt.x, emptyAt.y);
  await expect(dashboard).not.toHaveAttribute("data-selected", "");
  await expect(invoices).not.toHaveAttribute("data-selected", "");

  // A double-click adds nothing and moves nothing.
  const before = await page.getByTestId("editor-world").evaluate((el) => el.childElementCount);
  await page.mouse.dblclick(emptyAt.x, emptyAt.y);
  await page.waitForTimeout(150);
  expect(await page.getByTestId("editor-world").evaluate((el) => el.childElementCount)).toBe(before);
  await expect(page.getByTestId("editor-frame")).toHaveCount(3);
  await expect(pct(page)).toHaveText(fitted!);

  // A right-click on the empty canvas opens the canvas menu (E12 SF-3) at the pointer. Items with no handler yet are
  // left out, never drawn disabled: Add a note, Arrange by flow, Show all connectors, Show hidden connectors (E05,
  // #742) and Fit all (the same list editor-surfaces.spec checks).
  await page.keyboard.press("Control+-");
  await expect(pct(page)).toHaveText("25%");
  await page.mouse.click(400, 650, { button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCount(1);
  const m = await box(menu);
  expect(Math.abs(m.x - 400)).toBeLessThan(2);
  expect(Math.abs(m.y - 650)).toBeLessThan(2);
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText(["Add a noteN", "Arrange by flow", "Show all connectors⇧C", "Show hidden connectors", "Fit all⇧1"]);
  await expect(menu.getByRole("menuitem", { name: /Fit all/ })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.mouse.click(400, 650, { button: "right" });
  await menu.getByRole("menuitem", { name: /Fit all/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(pct(page)).toHaveText(fitted!);

  // Opened left of the navigator (still room to its right), near the bottom, it flips up and draws over the
  // island's top edge.
  const zoom = await box(page.getByTestId("editor-navigator"));
  await page.mouse.click(Math.min(1440 - 248 - 8 - 4, zoom.x - 20), zoom.y + 12, { button: "right" });
  await expect(menu).toBeVisible();
  const flipped = await box(menu);
  expect(flipped.x + flipped.width).toBeLessThanOrEqual(1440);
  expect(flipped.y + flipped.height).toBeLessThanOrEqual(900);
  const overIsland = { x: Math.max(flipped.x, zoom.x) + 4, y: Math.max(flipped.y, zoom.y) + 4 };
  expect(overIsland.x < flipped.x + flipped.width && overIsland.y < flipped.y + flipped.height, "the menu covers the island's corner").toBe(true);
  const top = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-testid="editor-context-menu"]'), overIsland);
  expect(top, "the canvas menu is drawn above the navigator").toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test.describe("with motion", () => {
  // The config turns motion off for every spec (#744); this one is about the motion.
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("past the soft bounds the camera eases back once the wheel is still", async ({ page }) => {
    await open(page);
    // Far to the right of everything: the frames leave the window.
    await page.mouse.move(emptyAt.x, emptyAt.y);
    for (let n = 0; n < 12; n++) await page.mouse.wheel(1200, 0);
    const past = await box(frame(page, "Customers"));
    expect(past.x + past.width, "panned well past the content").toBeLessThan(-1000);
    // Eased back to the bound (the content box plus one window, camera.ts boundCamera): the content's right edge comes
    // back to the window's left edge, and no further.
    await expect.poll(async () => Math.abs((await box(frame(page, "Customers"))).x + past.width), { timeout: 3_000 }).toBeLessThan(1.5);
  });

  test("a key zoom that leaves the camera past the bounds eases it back too", async ({ page }) => {
    await open(page);
    // At 4% the bound is half a window of 4% wide (18,000 canvas px): pan to it, far right of the content.
    await page.keyboard.press("Control+0");
    for (let n = 0; n < 6; n++) await page.keyboard.press("Control+-");
    await expect(pct(page)).toHaveText("4%");
    await page.mouse.move(emptyAt.x, emptyAt.y);
    for (let n = 0; n < 12; n++) await page.mouse.wheel(1200, 0);
    await page.waitForTimeout(800);
    // ⌘0 about the window's centre: at 100% that centre is far past the bound, and the camera comes back to it.
    await page.keyboard.press("Control+0");
    await expect(pct(page)).toHaveText("100%");
    const customers = frame(page, "Customers");
    await expect.poll(async () => Math.abs((await box(customers)).x + (await box(customers)).width), { timeout: 3_000 }).toBeLessThan(1.5);
  });

  test("a navigator zoom that leaves the camera past the bounds eases it back too", async ({ page }) => {
    await open(page);
    // The same walk as the key zoom above, but the last zoom is the navigator's +, then its zoom menu's 100%.
    await page.keyboard.press("Control+0");
    for (let n = 0; n < 6; n++) await page.keyboard.press("Control+-");
    await expect(pct(page)).toHaveText("4%");
    await page.mouse.move(emptyAt.x, emptyAt.y);
    for (let n = 0; n < 12; n++) await page.mouse.wheel(1200, 0);
    await page.waitForTimeout(800);
    const customers = frame(page, "Customers");
    const edge = async () => (await box(customers)).x + (await box(customers)).width;
    // + to 10% about the window's centre: past the bound at 10%, so it eases back to the content's right edge.
    await page.getByTestId("editor-zoom-in").click();
    await expect(pct(page)).toHaveText("10%");
    await expect.poll(async () => Math.abs(await edge()), { timeout: 3_000 }).toBeLessThan(1.5);
    // Back out to 4% and away again, then the menu's 100%: the same ease back.
    await page.getByTestId("editor-zoom-out").click();
    await expect(pct(page)).toHaveText("4%");
    await page.mouse.move(emptyAt.x, emptyAt.y);
    for (let n = 0; n < 12; n++) await page.mouse.wheel(1200, 0);
    await page.waitForTimeout(800);
    await page.getByTestId("editor-zoom-pct").click();
    await page.getByTestId("editor-zoom-menu").getByRole("menuitemradio", { name: "100%" }).click();
    await expect(pct(page)).toHaveText("100%");
    await expect.poll(async () => Math.abs(await edge()), { timeout: 3_000 }).toBeLessThan(1.5);
  });
});

test("⌘+ and ⌘− step from the readout, the same as the navigator's − and +", async ({ page }) => {
  await open(page);
  // A zoom a hair under 100% that still reads 100%: a tiny ⌘-wheel from 100% (×e^-0.004, about 99.6%).
  await page.keyboard.press("Control+0");
  await page.mouse.move(emptyAt.x, emptyAt.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 0.4);
  await page.keyboard.up("Control");
  await page.waitForTimeout(50);
  await expect(pct(page)).toHaveText("100%");
  // ⌘+ changes the readout: on to 150%, never to exactly 100% (which would read 100% again).
  await page.keyboard.press("Control+=");
  await expect(pct(page)).toHaveText("150%");
});

test("the camera is this person's: it survives a reload, and the shared canvas document never holds it", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+0");
  await page.keyboard.press("Control+-");
  await expect(pct(page)).toHaveText("75%");
  await page.mouse.move(emptyAt.x, emptyAt.y);
  await page.mouse.wheel(300, 40);
  await expect.poll(async () => (await box(frame(page, "Invoices"))).x).toBeLessThan(1000);
  await page.waitForTimeout(400);
  const before = await box(frame(page, "Invoices"));

  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await expect(pct(page)).toHaveText("75%");
  await expect.poll(async () => (await box(frame(page, "Invoices"))).x).toBeCloseTo(before.x, 0);
  const after = await box(frame(page, "Invoices"));
  expect(Math.abs(after.y - before.y)).toBeLessThan(1);

  // Saved in this browser, per project...
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("inspa.editor.camera:")));
  expect(keys).toHaveLength(1);
  // ...and never in the canvas document, on disk or as the server serves it.
  const file = readFileSync(join(app, ".inspa", "workspace.json"), "utf8");
  expect(file).not.toMatch(/camera|zoom/i);
  const served = await page.evaluate(async () => (await fetch("/api/workspace")).text());
  expect(served).not.toMatch(/camera|zoom/i);
});

test.describe("the ground follows Settings › Appearance", () => {
  const cases = [
    // Two themes (#596, E14 SY-4): Light is the neutral set, canvas #e6e6e4 as drawn; the old tone migrates to it.
    { name: "Light", tone: null, theme: "light", bg: "rgb(230, 230, 228)" },
    { name: "Light (old neutral tone)", tone: "neutral", theme: "light", bg: "rgb(230, 230, 228)" },
    { name: "Dark", tone: null, theme: "dark", bg: "rgb(20, 19, 17)" },
  ] as const;
  for (const c of cases) {
    test(`${c.name}`, async ({ page }) => {
      await page.addInitScript(
        ({ tone, theme }) => {
          if (window.top !== window) return;
          try {
            if (tone) localStorage.setItem("inspa:canvas-tone", tone);
            localStorage.setItem("inspa:chrome-theme", theme);
          } catch {
            /* storage blocked */
          }
        },
        { tone: c.tone, theme: c.theme },
      );
      await open(page);
      const ground = await canvas(page).evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, image: s.backgroundImage, dot: s.getPropertyValue("--ed-dot").trim() };
      });
      expect(ground.bg).toBe(c.bg);
      // One flat colour and the dots: a radial dot, never a linear gradient, texture or picture.
      expect(ground.image).toMatch(/^radial-gradient\(/);
      expect(ground.image).not.toMatch(/url\(|linear-gradient/);
      // Dark draws its dots at 6% white, the light grounds at 9% ink.
      expect(ground.dot).toContain(c.theme === "dark" ? "6%" : "9%");
    });
  }
});

test("frame timing: no main-thread task over 50 ms during a pan and zoom over the demo's frames", async ({ page }) => {
  await open(page);
  // Fit is under 40%, where frames are snapshots or blocks (SH-3, #407): at 100% the demo's three frames are live.
  await page.keyboard.press("Control+0");
  // The live frames loaded and the page quiet first: the demo app's own start is not the camera's.
  await expect(page.locator("iframe.ed-app[data-loaded]")).toHaveCount(3, { timeout: 30_000 });
  // A live frame never takes the pointer: a wheel or a pinch over one reaches the canvas, not the app inside.
  const over = await page.evaluate(() => {
    const [x, y] = [innerWidth / 2, innerHeight / 2];
    const app = Array.from(document.querySelectorAll("iframe.ed-app[data-loaded]")).find((el) => {
      const r = el.getBoundingClientRect();
      return r.left <= x && x <= r.right && r.top <= y && y <= r.bottom;
    });
    const hit = document.elementFromPoint(x, y);
    return { overLiveFrame: !!app, hitIframe: hit?.tagName === "IFRAME", hitCanvas: !!hit?.closest('[data-testid="editor-canvas"]') };
  });
  expect(over).toEqual({ overLiveFrame: true, hitIframe: false, hitCanvas: true });
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("longtask")), "this browser reports long tasks").toBe(true);
  // Each long task with whose it is: "self" is the editor's own document, a "-descendant" one the app in a frame.
  await page.evaluate(() => {
    const w = window as unknown as { __long: string[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(`${Math.round(e.duration)} ms (${e.name})`);
    }).observe({ type: "longtask" });
  });
  await page.mouse.move(720, 450);
  for (let n = 0; n < 20; n++) await page.mouse.wheel(n < 10 ? 80 : -80, n % 2 ? 30 : -30);
  await page.keyboard.down("Control");
  for (let n = 0; n < 20; n++) await page.mouse.wheel(0, n < 10 ? -40 : 40);
  await page.keyboard.up("Control");
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+-");
  await page.waitForTimeout(400);
  const long = await page.evaluate(() => (window as unknown as { __long: string[] }).__long);
  expect(long, `long tasks (ms): ${long.join(", ")}`).toEqual([]);
});
