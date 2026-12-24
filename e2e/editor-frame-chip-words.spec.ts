// Playwright project `editor-frame-chip-words` (derived from this file, see e2e/projects.mjs): a frame's chips say
// what V3-02 and E04 say, under one name each, and never collide at low zoom (AU-4 #1193; master doc › PM-Specs-AU,
// V3-02 › Header chips) on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. the selected /invoices frame's chips read "<state> · i of n" ("Empty · 2 of 5") and "Desktop · 1280";
//   2. the inspector's State field uses the chip's words and has one row per state (no "Live app", no "Data: Data");
//   3. at 24% the selected frame's size and theme chips give way (the state chip, labels and ⋯ stay),
//      and no chip's box crosses its frame's right edge or the next frame's header (boxes measured).
// The crashed frame's one fix action (AC4) is in editor-frame-status.spec.ts and editor-frame-one-fix.spec.ts.
// INSPA_SHOTS=<dir> saves light and dark screenshots, fitted and at 24%, for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Two 1280 frames in a row, 80 px apart (E04 FR-7's gap between frames), so a header that runs past its frame's
// right edge lands on the neighbour's header at low zoom.
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 1360, y: 0, w: 1280, h: 800 },
  ],
};

// The polish pass records a video of each test when INSPA_SHOTS is set.
test.use({ video: process.env.INSPA_SHOTS ? "on" : "off" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-chip-words-");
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

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const header = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-header");
const stateChip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-state");
const sizeChip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-size");

async function open(page: Page, scheme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  // Fit both frames (about 45%: each 1280 frame is wider on screen than the 440 px every chip needs).
  await page.keyboard.press("Shift+!");
  // With Move, a picked page has a checkbox in the place of its chips.
  await page.keyboard.press("e");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // The app has declared its fixture states (inspa:ready).
  await expect(stateChip(page, "s1").locator(".c")).toHaveText(/of [1-9]/, { timeout: 30_000 });
}

async function selectFrame(page: Page, id: string) {
  await header(page, id).locator("b").click();
  await expect(frame(page, id)).toHaveAttribute("data-selected", "");
}

const zoomOf = async (page: Page) => Number(((await page.getByTestId("editor-zoom-pct").textContent()) ?? "").replace("%", "")) / 100;

/** Wheel-zooms (Ctrl) about the viewport centre until the zoom is in [lo, hi] (as editor-screen-names.spec.ts does). */
async function zoomInto(page: Page, lo: number, hi: number) {
  const target = (lo + hi) / 2;
  await page.mouse.move(720, 450);
  for (let i = 0; i < 40; i++) {
    const z = await zoomOf(page);
    if (z >= lo && z <= hi) return z;
    const dy = Math.max(-50, Math.min(50, Math.log(z / target) * 100));
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, dy);
    await page.keyboard.up("Control");
    await expect.poll(() => zoomOf(page)).not.toBe(z);
  }
  throw new Error(`could not reach a zoom in [${lo}, ${hi}]: at ${await zoomOf(page)}`);
}

async function shot(page: Page, name: string) {
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, name) });
}

test("AC1 and AC2: the selected frame's chips read the state and its place, and the device and width; the inspector says State in the same words", async ({
  page,
}) => {
  await open(page);
  await selectFrame(page, "s1");
  const c = stateChip(page, "s1");
  // The live app is the first state: "Normal · 1 of 5", never "Normal 5".
  await expect(c).toHaveAttribute("aria-label", "State: Normal · 1 of 5");
  await expect(c).toHaveText(/^Normal · 1 of 5$/);
  await expect(sizeChip(page, "s1")).toHaveAttribute("aria-label", "Size: Desktop · 1280");
  await expect(sizeChip(page, "s1")).toHaveText(/^Desktop · 1280$/);

  // Switch to Empty from the chip's menu: "Empty · 2 of 5".
  await c.click();
  await page.getByTestId("editor-frame-state-menu").locator('[data-item="empty"]').click();
  await expect(c).toHaveAttribute("aria-label", "State: Empty · 2 of 5", { timeout: 15_000 });
  await expect(c).toHaveText(/^Empty · 2 of 5$/);
  await expect(c).toHaveAttribute("data-tone", "island");
  await shot(page, "chips-100-light.png");

  // AC2: the inspector's State field lists the chip menu's rows in the chip's words, and shows the chip's state.
  const rows = page.getByTestId("editor-inspector-frame-rows");
  await expect(rows).toBeVisible({ timeout: 15_000 });
  const state = rows.getByRole("combobox", { name: "State" });
  await expect(state).toHaveValue("empty");
  const options = await state.locator("option").allTextContents();
  expect(options).toEqual(["Normal", "Empty", "Loading", "Error", "Request error"]);
  expect(options).not.toContain("Live app");
  // One name per control: no second "Normal" field repeating the state.
  await expect(rows.locator('[data-row="fixture"], [data-id="fixture"]')).toHaveCount(0);
  await expect(rows).not.toContainText("Live data");
  // The Size field starts with the size chip's device, then the whole size.
  const size = rows.getByRole("combobox", { name: "Size" });
  expect(await size.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent ?? "")).toBe("Desktop 1280 × 800");
  const selected = await state.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent ?? "");
  expect((await c.textContent())!.startsWith(selected)).toBe(true);

  // Back to the live app for the next test.
  await state.selectOption("");
  await expect(c).toHaveAttribute("aria-label", "State: Normal · 1 of 5", { timeout: 15_000 });
});

test("AC3: at 24% a selected frame's size and theme chips give way and no chip reaches the next frame's header", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await open(page, scheme);
    expect(await zoomInto(page, 0.235, 0.245)).toBeCloseTo(0.24, 1);
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await selectFrame(page, "s1");
    await expect(header(page, "s1")).toHaveAttribute("data-mode", /compact$/);
    await expect(stateChip(page, "s1")).toBeVisible();
    await expect(stateChip(page, "s1")).toHaveAttribute("data-tone", "island");
    // Size and theme give way first (the inspector still has them); the state chip and ⋯ stay.
    await expect(sizeChip(page, "s1")).toHaveCount(0);
    await expect(frame(page, "s1").getByTestId("editor-frame-theme")).toHaveCount(0);

    const own = (await frame(page, "s1").locator(".ed-frame").boundingBox())!;
    const next = (await header(page, "s2").boundingBox())!;
    const chips = await header(page, "s1").locator(".v-chip").all();
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      if (!(await chip.isVisible())) continue;
      const b = (await chip.boundingBox())!;
      // Inside its own frame's width, and clear of the neighbour's header lane.
      expect(b.x + b.width, `${await chip.getAttribute("data-testid")} stays over its frame`).toBeLessThanOrEqual(own.x + own.width + 0.5);
      const overlaps = b.x < next.x + next.width && b.x + b.width > next.x && b.y < next.y + next.height && b.y + b.height > next.y;
      expect(overlaps, `${await chip.getAttribute("data-testid")} overlaps the next header`).toBe(false);
    }
    await shot(page, `chips-24-${scheme}.png`);

    // Zoomed to the selected frame in this scheme, for the polish pass: every chip is back.
    await page.keyboard.press("Shift+@");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await expect(sizeChip(page, "s1")).toBeVisible();
    await shot(page, `chips-fit-${scheme}.png`);
  }
});
