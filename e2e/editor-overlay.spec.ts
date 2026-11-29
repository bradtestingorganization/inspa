// Playwright project `editor-overlay` (derived from this file, see e2e/projects.mjs): the new editor's overlay layer
// (#487, master doc › E06 Overlay) on examples/ledgerly's Invoices, behind `?editor=2`:
//   1. OV-1: hovering a StatusPill draws a 1 px dashed outline in the editor's own layer whose rect matches the
//      element's on-screen rect within 1 px, at 50% and at 150% zoom.
//   2. OV-3 / OV-4: a click selects it and the chip reads "◇ StatusPill"; ⇧-click adds a second, "2 · StatusPill".
//   3. SY-6: moving the pointer across 20 elements runs no main-thread task over 50 ms.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-overlay-");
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
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const iframe = page.locator("iframe.ed-app");
  await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const frame = page.frameLocator("iframe.ed-app");
  await expect(frame.locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  // The overlay layer has the frame's box tree.
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/**
 * Sets the camera to `zoom` with the frame's top-left at (40, 60), through ⌘0 / ⌘= / ⌘− (the canvas's own keys).
 * It reads the navigator's percentage back after each step instead of knowing the step sizes (E03 SH-2 steps through
 * presets), so `zoom` must be one of the stops ⌘= / ⌘− land on (50%, 75%, 150%, ...).
 */
async function zoomTo(page: Page, zoom: number) {
  const pct = page.getByTestId("editor-zoom-pct");
  const read = async () => Number.parseInt((await pct.innerText()).replace("%", ""), 10);
  const target = Math.round(zoom * 100);
  await page.keyboard.press("Control+0");
  await expect(pct).toHaveText("100%");
  const key = target > 100 ? "Control+=" : "Control+-";
  for (let i = 0; i < 12; i++) {
    const now = await read();
    if (now === target || (target > 100 ? now > target : now < target)) break;
    await page.keyboard.press(key);
    await expect(pct).not.toHaveText(`${now}%`);
  }
  await expect(pct, `${target}% is not a ⌘= / ⌘− stop`).toHaveText(`${target}%`);
}

/** The on-screen rect of the `n`th `.pill` inside the frame: the iframe's client rect plus the element's, times the zoom. */
async function pillRect(page: Page, n: number) {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(".pill")
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

async function rectOf(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
}

function near(a: { x: number; y: number; width: number; height: number }, b: typeof a) {
  expect(Math.abs(a.x - b.x), `x ${a.x} vs ${b.x}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.y - b.y), `y ${a.y} vs ${b.y}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.width - b.width), `width ${a.width} vs ${b.width}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.height - b.height), `height ${a.height} vs ${b.height}`).toBeLessThanOrEqual(1);
}

test("OV-1: hovering a StatusPill outlines it at its on-screen rect, at 50% and 150% zoom", async ({ page }) => {
  await open(page);
  for (const zoom of [0.5, 1.5]) {
    await zoomTo(page, zoom);
    // Bring the pill to the middle of the window (the wheel pans).
    const at = await pillRect(page, 0);
    await page.mouse.move(720, 450);
    await page.mouse.wheel(at.x - 720, at.y - 450);
    await expect.poll(async () => Math.abs((await pillRect(page, 0)).x - 720)).toBeLessThan(2);
    const pill = await pillRect(page, 0);
    await page.mouse.move(pill.x + pill.width / 2, pill.y + pill.height / 2);
    await expect(page.getByTestId("editor-hover")).toBeVisible();
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
    near(await rectOf(page, "editor-hover"), pill);
    // A 1 px dashed line on screen whatever the zoom.
    const border = await page.getByTestId("editor-hover").evaluate((el) => getComputedStyle(el).borderTopWidth + " " + getComputedStyle(el).borderTopStyle);
    expect(border).toBe("1px dashed");
  }
});

test("OV-3 / OV-4: a click selects a StatusPill (◇ StatusPill), ⇧-click adds a second (2 · StatusPill)", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  const a = await pillRect(page, 0);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  // The inspector opens with the selection, and the camera eases the pill clear of it when it was under it (#545, E02
  // Geometry, 220 ms): once the camera has settled, the box is on the pill.
  await expect
    .poll(async () => {
      const x = (await pillRect(page, 0)).x;
      await page.waitForTimeout(100);
      return Math.abs((await pillRect(page, 0)).x - x);
    })
    .toBeLessThan(0.5);
  near(await rectOf(page, "editor-sel"), await pillRect(page, 0));
  // The element's frame is selected with it.
  await expect(page.getByTestId("editor-frame")).toHaveAttribute("data-selected", "");
  const b = await pillRect(page, 1);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("editor-selchip")).toHaveText("2 · StatusPill");
  await expect(page.getByTestId("editor-sel")).toHaveCount(2);
  // Each box of a multi-selection is drawn without handles.
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
  // Escape clears the selection, the frame's and the elements'.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
});

test("SY-6: hovering across 20 elements runs no main-thread task over 50 ms", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask" });
  });
  const f = await page.locator("iframe.ed-app").boundingBox();
  if (!f) throw new Error("no frame");
  for (let i = 0; i < 20; i++) {
    await page.mouse.move(f.x + 40 + i * ((f.width - 80) / 19), f.y + 120 + (i % 5) * ((f.height - 200) / 4), { steps: 3 });
  }
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(
    long.filter((d) => d > 50),
    `long tasks ${long.join(", ")}`,
  ).toEqual([]);
});
