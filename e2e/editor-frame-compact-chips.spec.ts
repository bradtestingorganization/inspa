// Playwright project `editor-frame-compact-chips` (derived from this file, see e2e/projects.mjs): at low zoom a frame's
// header keeps every chip inside its own frame, and the size and theme it gave up stay one click away in ⋯ (#1412,
// AU-4; master doc › E04 FR-2, FR-5, FR-6, FR-11, V3-02 › Header chips) on examples/ledgerly, behind ?editor=2,
// INSPA_AGENT=fake:
//   1. at 24%, light and dark, a phone-width frame (390 px, 94 px on screen) beside desktop frames: its state chip is
//      its badge ("1/5"), and no chip box of the phone or the compact desktop header crosses its frame's right edge
//      or the next frame's header (boxes measured, selected: the islands are the widest the chips get);
//   2. in compact mode ⋯ lists Size and Theme with their values; picking Size › Phone resizes the frame, and Theme ›
//      Dark forces the frame's app dark; a right-click on the phone's header lists them too; fitted, ⋯ has neither.
// INSPA_SHOTS=<dir> saves light and dark screenshots for the polish pass and records a video of each test.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// A phone frame, then two desktop frames, 80 px apart (E04 FR-7's gap), so a header that runs past its frame's right
// edge lands on the neighbour's header at low zoom.
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "p1", route: "/invoices", label: "Invoices", viewport: "phone", x: 0, y: 0, w: 390, h: 844 },
    { id: "d1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 470, y: 0, w: 1280, h: 800 },
    { id: "d2", route: "/customers", label: "Customers", viewport: "desktop", x: 1830, y: 0, w: 1280, h: 800 },
  ],
};

test.use({ video: process.env.INSPA_SHOTS ? "on" : "off" });
// Each test opens the editor more than once (light, then dark) and waits on the app's states: more than the default 30 s
// under a loaded runner.
test.describe.configure({ timeout: 90_000 });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-compact-chips-");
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
const menu = (page: Page) => page.getByTestId("editor-frame-menu");

async function open(page: Page, scheme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  // With Move, a picked page has a checkbox in the place of its chips.
  await page.keyboard.press("e");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // The app has declared its fixture states (inspa:ready).
  await expect(stateChip(page, "d1")).toHaveAttribute("aria-label", /of [1-9]/, { timeout: 30_000 });
}

async function selectFrame(page: Page, id: string) {
  await header(page, id).locator("b").click();
  await expect(frame(page, id)).toHaveAttribute("data-selected", "");
}

const zoomOf = async (page: Page) => Number(((await page.getByTestId("editor-zoom-pct").textContent()) ?? "").replace("%", "")) / 100;

/** Wheel-zooms (Ctrl) about the viewport centre until the zoom is in [lo, hi] (as editor-frame-chip-words.spec.ts does). */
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

async function at24(page: Page) {
  expect(await zoomInto(page, 0.235, 0.245)).toBeCloseTo(0.24, 1);
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
}

async function shot(page: Page, name: string) {
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, name) });
}

/** Every visible chip of `id`'s header stays over its frame and clear of `nextId`'s header lane. */
async function chipsStayHome(page: Page, id: string, nextId: string) {
  const own = (await frame(page, id).locator(".ed-frame").boundingBox())!;
  const next = (await header(page, nextId).boundingBox())!;
  const chips = await header(page, id).locator(".v-chip").all();
  let seen = 0;
  for (const chip of chips) {
    if (!(await chip.isVisible())) continue;
    seen++;
    const b = (await chip.boundingBox())!;
    const name = (await chip.getAttribute("data-testid")) ?? (await chip.getAttribute("aria-label"));
    expect(b.x + b.width, `${id}: ${name} stays over its frame`).toBeLessThanOrEqual(own.x + own.width + 0.5);
    const overlaps = b.x < next.x + next.width && b.x + b.width > next.x && b.y < next.y + next.height && b.y + b.height > next.y;
    expect(overlaps, `${id}: ${name} overlaps ${nextId}'s header`).toBe(false);
  }
  expect(seen, `${id} shows at least one chip`).toBeGreaterThan(0);
  // The name too: it truncates inside the frame rather than pushing the chips out.
  const name = (await header(page, id).locator("b").boundingBox())!;
  expect(name.x + name.width).toBeLessThanOrEqual(own.x + own.width + 0.5);
}

test("AC2: at 24% a phone-width frame's state chip is its badge, and no chip crosses its frame's edge or the next header, light and dark", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await open(page, scheme);
    await at24(page);

    await selectFrame(page, "p1");
    await expect(header(page, "p1")).toHaveAttribute("data-mode", "-badge");
    const badge = stateChip(page, "p1");
    await expect(badge).toHaveClass(/ed-statechip--badge/);
    await expect(badge).toHaveText(/^\d+\/\d+$/);
    // Same name as the full chip: the words are in its label and its tooltip.
    await expect(badge).toHaveAttribute("aria-label", /^State: .+ · \d+ of \d+$/);
    await expect(badge).toHaveAttribute("data-tone", "island");
    await chipsStayHome(page, "p1", "d1");
    await shot(page, `compact-24-phone-${scheme}.png`);

    // The desktop frame beside it is compact (307 px): state chip and ⋯ only, inside its own edge.
    await selectFrame(page, "d1");
    await expect(header(page, "d1")).toHaveAttribute("data-mode", /compact$/);
    await expect(frame(page, "d1").getByTestId("editor-frame-size")).toHaveCount(0);
    await chipsStayHome(page, "d1", "d2");
    // The phone's header, now hovered rather than selected, still stays home.
    await header(page, "p1").hover();
    await chipsStayHome(page, "p1", "d1");
    await shot(page, `compact-24-desktop-${scheme}.png`);

    // The badge still opens the state menu.
    await badge.click();
    await expect(page.getByTestId("editor-frame-state-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-frame-state-menu")).toHaveCount(0);
  }
});

test("AC1: in compact mode ⋯ lists Size and Theme, and picking one changes the frame; fitted, it lists neither", async ({ page }) => {
  await open(page);
  // Fitted to the frame, every chip shows: ⋯ has no Size or Theme.
  await selectFrame(page, "d1");
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await expect(header(page, "d1")).toHaveAttribute("data-mode", /all$/);
  await frame(page, "d1").getByTestId("editor-frame-menu-chip").click();
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator('[data-item="size"], [data-item="theme"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);

  await at24(page);
  await selectFrame(page, "d1");
  await expect(header(page, "d1")).toHaveAttribute("data-mode", /compact$/);
  await frame(page, "d1").getByTestId("editor-frame-menu-chip").click();
  await expect(menu(page)).toBeVisible();
  const size = menu(page).locator('[data-item="size"]');
  const theme = menu(page).locator('[data-item="theme"]');
  await expect(size).toContainText("Size");
  await expect(size).toContainText("Desktop · 1280");
  await expect(size).toHaveAttribute("aria-haspopup", "menu");
  await expect(theme).toContainText("Theme");
  await expect(theme).toContainText(/Light|Dark|System/);
  // They lead the menu, before Focus.
  const ids = await menu(page)
    .locator("[data-item]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-item")));
  expect(ids.slice(0, 3)).toEqual(["size", "theme", "focus"]);
  await shot(page, "compact-menu-light.png");

  // Size › Phone resizes the frame (its on-screen width follows: 390 × 0.24 ≈ 94 px).
  const before = (await frame(page, "d1").locator(".ed-frame").boundingBox())!;
  await size.click();
  const sizeMenu = page.getByTestId("editor-frame-size-menu");
  await expect(sizeMenu).toBeVisible();
  await expect(menu(page)).toHaveCount(0, { timeout: 2_000 });
  await expect(sizeMenu.locator('[aria-checked="true"]')).toHaveCount(1);
  await shot(page, "compact-size-menu-light.png");
  await sizeMenu.locator('[data-item="preset:Phone"]').click();
  await expect(sizeMenu).toHaveCount(0);
  await expect.poll(async () => (await frame(page, "d1").locator(".ed-frame").boundingBox())!.width).toBeLessThan(before.width / 2);
  // Now phone-width, the header shows the badge, and ⋯'s Size says Phone (via a right-click: no ⋯ chip at this width).
  await expect(header(page, "d1")).toHaveAttribute("data-mode", "-badge");
  await header(page, "d1").locator("b").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator('[data-item="size"]')).toContainText("Phone");

  // The app's ground: the first painted background from <html> down, as luma (0–255).
  const ground = () =>
    frame(page, "d1")
      .frameLocator("iframe")
      .locator("html")
      .evaluate((root) => {
        for (const el of [root, document.body, document.body.firstElementChild]) {
          if (!el) continue;
          const m = getComputedStyle(el)
            .backgroundColor.match(/[\d.]+/g)
            ?.map(Number);
          if (m && (m.length < 4 || m[3]! > 0)) return 0.2126 * m[0]! + 0.7152 * m[1]! + 0.0722 * m[2]!;
        }
        return 255;
      });
  // Light (System, in a light scheme) before the pick.
  expect(await ground()).toBeGreaterThan(150);
  // Theme › Dark forces the frame's app dark (the overlay's inspa:force-theme), and the row says so after.
  await menu(page).locator('[data-item="theme"]').click();
  const themeMenu = page.getByTestId("editor-frame-theme-menu");
  await expect(themeMenu).toBeVisible();
  await themeMenu.locator('[data-item="dark"]').click();
  await expect(themeMenu).toHaveCount(0);
  await expect.poll(ground, { timeout: 15_000 }).toBeLessThan(100);
  await header(page, "d1").locator("b").click({ button: "right" });
  await expect(menu(page).locator('[data-item="theme"]')).toContainText("Dark");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
});
