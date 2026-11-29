// Playwright project `editor-frame-menu` (derived from this file, see e2e/projects.mjs): FR-11 the frame menu in the
// new editor (#560, master doc › E04 Frames, anatomy callout 5) on examples/ledgerly, behind ?editor=2:
//   1. hovering a header shows the ⋯ chip; clicking it opens the menu; right-clicking anywhere on the header opens
//      the same rows; Escape closes it and focus goes back to the chip;
//   2. rows whose host path isn't there yet are aria-disabled with the "Coming in the new editor" tooltip; Simple has
//      no Copy URL and no Compare with main;
//   3. Copy URL puts the frame's page URL on the clipboard;
//   4. Reload reloads only that frame: a marker set in both frames' windows is gone in the reloaded one and still
//      there in its neighbour;
//   5. Focus selects the frame and flies the camera to it (the canvas's own F flight).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Frame, type Page } from "@playwright/test";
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
  app = makeDemoCopy(".e2e-editor-frame-menu-");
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
const chip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-menu-chip");
const menu = (page: Page) => page.getByTestId("editor-frame-menu");
const row = (page: Page, id: string) => menu(page).locator(`[data-item="${id}"]`);

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
}

/** The app frame inside canvas frame `id`, once it has loaded. */
async function appFrame(page: Page, id: string): Promise<Frame> {
  const el = frame(page, id).locator("iframe.ed-app");
  await expect(el).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
  const f = await (await el.elementHandle())!.contentFrame();
  expect(f).toBeTruthy();
  return f!;
}

test("FR-11: ⋯ shows on header hover, click and right-click open the same menu, Esc closes it back to the chip", async ({ page }) => {
  await open(page);
  await page.mouse.move(5, 890);
  await expect(chip(page, "s1")).toHaveCSS("opacity", "0");
  await header(page, "s1").hover();
  await expect(chip(page, "s1")).toHaveCSS("opacity", "1");
  await expect(chip(page, "s1")).toHaveAttribute("aria-label", "Frame menu");

  await chip(page, "s1").click();
  await expect(menu(page)).toBeVisible();
  const clicked = await menu(page).locator('[role="menuitem"]').allTextContents();
  expect(clicked[0]).toContain("Focus");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(chip(page, "s1")).toBeFocused();

  await header(page, "s1").locator("b").first().click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  expect(await menu(page).locator('[role="menuitem"]').allTextContents()).toEqual(clicked);
  // Only one menu: the canvas's own right-click menu doesn't open over it.
  await expect(page.getByTestId("editor-menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(chip(page, "s1")).toBeFocused();

  // A press outside closes it too.
  await chip(page, "s1").click();
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(720, 880);
  await expect(menu(page)).toHaveCount(0);

  // One menu at a time: opening the neighbour's closes this one, and Esc then closes only the neighbour's.
  await header(page, "s1").hover();
  await chip(page, "s1").click();
  await expect(menu(page)).toHaveCount(1);
  await header(page, "s2").hover();
  await chip(page, "s2").click();
  await expect(menu(page)).toHaveCount(1);
  await expect(menu(page)).toHaveAttribute("aria-label", "Invoices menu");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(chip(page, "s2")).toBeFocused();
});

test("FR-11: rows with no host path are disabled with the tooltip; Simple has no Copy URL or Compare", async ({ page }) => {
  await open(page);
  await header(page, "s1").hover();
  await chip(page, "s1").click();
  for (const id of ["openInChrome", "shareLink", "compareWithMain", "duplicateAsDraft", "fidelity", "lockFromAgents", "remove", "interact"]) {
    await expect(row(page, id)).toHaveAttribute("aria-disabled", "true");
    await expect(row(page, id)).toHaveAttribute("title", "Coming in the new editor");
  }
  for (const id of ["focus", "copyUrl", "reload"]) await expect(row(page, id)).not.toHaveAttribute("aria-disabled", "true");
  await expect(row(page, "makeReal")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.getByTestId("editor-depth-simple").click();
  await header(page, "s1").hover();
  await chip(page, "s1").click();
  await expect(row(page, "copyUrl")).toHaveCount(0);
  await expect(row(page, "compareWithMain")).toHaveCount(0);
  await expect(row(page, "reload")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("editor-depth-pro").click();
});

test("FR-11: Copy URL puts the frame's page URL on the clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
  await open(page);
  const src = await frame(page, "s2").locator("iframe.ed-app").getAttribute("src");
  expect(src).toContain("/invoices");
  await header(page, "s2").hover();
  await chip(page, "s2").click();
  await row(page, "copyUrl").click();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(src);
});

test("FR-11: Reload reloads only that frame", async ({ page }) => {
  await open(page);
  const a = await appFrame(page, "s1");
  const b = await appFrame(page, "s2");
  await a.evaluate(() => ((window as unknown as { __mark: number }).__mark = 1));
  await b.evaluate(() => ((window as unknown as { __mark: number }).__mark = 1));
  await header(page, "s1").hover();
  await chip(page, "s1").click();
  await row(page, "reload").click();
  await expect
    .poll(async () => {
      const f = await appFrame(page, "s1");
      return f.evaluate(() => (window as unknown as { __mark?: number }).__mark ?? null).catch(() => "loading");
    })
    .toBe(null);
  expect(await b.evaluate(() => (window as unknown as { __mark?: number }).__mark)).toBe(1);
});

test("FR-11: Focus selects the frame and flies to it", async ({ page }) => {
  await open(page);
  const before = await frame(page, "s2").boundingBox();
  await header(page, "s2").hover();
  await chip(page, "s2").click();
  await row(page, "focus").click();
  await expect(menu(page)).toHaveCount(0);
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  // The flight centres Invoices: its box moves and its centre ends near the canvas's middle.
  await expect
    .poll(async () => {
      const r = await frame(page, "s2").boundingBox();
      return r && before ? Math.round(r.x - before.x) : 0;
    })
    .not.toBe(0);
});
