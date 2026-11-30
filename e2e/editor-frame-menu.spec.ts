// Playwright project `editor-frame-menu` (derived from this file, see e2e/projects.mjs): the frame menu (#560 FR-11;
// master doc › E04 Frames) on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. hovering a header shows ⋯; right-clicking the header opens the same menu; Esc closes it and focus returns to ⋯;
//   2. Copy URL puts the frame's URL on the clipboard;
//   3. Reload reloads only that frame.
// Not here yet (#560 is landing in parts): the fidelity dial and ⇧F (FR-18) are not built, and the Explore filter in
// the Screens panel is not written; the Explore badge and Make it real have their own specs (editor-explore-frame,
// editor-make-it-real).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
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
  expect(
    app && existsSync(app),
    `demo copy ${app} should be removed`,
  ).toBeFalsy();
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const header = (page: Page, id: string) =>
  frame(page, id).getByTestId("editor-frame-header");
const more = (page: Page, id: string) =>
  frame(page, id).getByTestId("editor-frame-menu-chip");
const menu = (page: Page) => page.getByTestId("editor-frame-menu");
const items = (page: Page) =>
  menu(page)
    .locator('[role="menuitem"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-item")));

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute(
    "data-flying",
    "",
  );
}

/** Marks the app's window inside frame `id`, so a reload (a fresh window) shows as the mark being gone. */
async function mark(page: Page, id: string) {
  const f = await frame(page, id).locator("iframe").elementHandle();
  const win = await f!.contentFrame();
  await expect
    .poll(() => win!.evaluate(() => document.readyState), { timeout: 30_000 })
    .toBe("complete");
  await win!.evaluate(
    () => ((window as unknown as { __mark: number }).__mark = 1),
  );
}
async function marked(page: Page, id: string) {
  const f = await frame(page, id).locator("iframe").elementHandle();
  const win = await f!.contentFrame();
  try {
    return await win!.evaluate(
      () => (window as unknown as { __mark?: number }).__mark === 1,
    );
  } catch {
    return false; // mid-navigation
  }
}

test("hovering a header shows ⋯; right-click opens the same menu; Esc closes it and focus goes back to ⋯", async ({
  page,
}) => {
  await open(page);
  // ⋯ is there but invisible until the header is hovered.
  await page.mouse.move(5, 895);
  await expect(more(page, "s2")).toHaveCSS("opacity", "0");
  await header(page, "s2").hover();
  await expect(more(page, "s2")).toHaveCSS("opacity", "1");

  await more(page, "s2").click();
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAttribute("aria-label", "Invoices menu");
  const fromChip = await items(page);
  expect(fromChip).toEqual(
    expect.arrayContaining(["copyUrl", "reload", "remove"]),
  );
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page, "s2")).toBeFocused();

  // Right-click on the header opens the same menu, at the pointer.
  const h = await header(page, "s2").boundingBox();
  await header(page, "s2").click({
    button: "right",
    position: { x: 8, y: h!.height / 2 },
  });
  await expect(menu(page)).toBeVisible();
  expect(await items(page)).toEqual(fromChip);
  const m = await menu(page).boundingBox();
  expect(Math.abs(m!.x - (h!.x + 8))).toBeLessThan(24);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page, "s2")).toBeFocused();
});

test("Copy URL puts the frame's URL on the clipboard", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  const src = await frame(page, "s2").locator("iframe").getAttribute("src");
  expect(src).toContain("/invoices");
  await header(page, "s2").hover();
  await more(page, "s2").click();
  await menu(page).locator('[data-item="copyUrl"]').click();
  await expect(menu(page)).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(src);
});

test("Reload reloads only that frame", async ({ page }) => {
  await open(page);
  await mark(page, "s1");
  await mark(page, "s2");
  expect(await marked(page, "s1")).toBe(true);
  expect(await marked(page, "s2")).toBe(true);
  await header(page, "s2").hover();
  await more(page, "s2").click();
  await menu(page).locator('[data-item="reload"]').click();
  await expect(menu(page)).toHaveCount(0);
  // Invoices is a fresh window (the mark is gone, and the app is back); Dashboard kept its window.
  await expect.poll(() => marked(page, "s2"), { timeout: 30_000 }).toBe(false);
  await expect(
    frame(page, "s2")
      .frameLocator("iframe")
      .getByRole("heading", { name: "Invoices" })
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  expect(await marked(page, "s1")).toBe(true);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2);
});
