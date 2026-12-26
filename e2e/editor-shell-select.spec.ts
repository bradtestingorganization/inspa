// SR-4 Shell-aware click selection (master doc › Canvas screens › PM-Specs-SR; research screen-routing.md §3.4, T4),
// on examples/ledgerly with the fake agent and two screens (Dashboard, Invoices), so the shell (what every route draws:
// the app's root, <main>, the Sidebar) is known from the frames' own sources:
//   1. The first e2e for a press on a frame's body: a click on the blank area of Invoices (its <main>, outside the
//      page) selects the Invoices screen: no element ring, the composer's target is "Invoices".
//   2. A click on a table row still selects an element of the page (InvoiceTable), not the screen, even when it lands
//      as the pointer comes into the frame, before the frame's boxes from its loading state are fresh (#1476).
//   3. A plain click on the Sidebar selects the screen too; ⌘-click selects the Sidebar, and its tab reads
//      "Sidebar · on every screen".
// Screenshots of each chip state go to the test's output folder (the polish pass).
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
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-shell-select-");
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

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"] iframe.ed-app`);

async function open(page: Page) {
  test.setTimeout(120_000);
  // Wide enough that every page fits beside the panels at 40% or more, so all are live (lod.ts LIVE_FROM).
  await page.setViewportSize({ width: 2200, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem("inspa.editor.welcomed", "1");
    localStorage.removeItem("inspa:last-selection");
  });
  await page.goto(baseUrl);
  for (const id of ["s1", "s2"]) await expect(frame(page, id)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator('[data-frame="s2"] iframe.ed-app').locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  // Both frames reported their page's sources: the shell is known (App.tsx, the Sidebar, ...).
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-shell", /[1-9]/, { timeout: 30_000 });
  // Both frames fit the window (about 50%); let the camera settle.
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await page.waitForTimeout(400);
  await page.keyboard.press("e");
}

/**
 * A screen point on `selector`'s element in the Invoices frame where the element itself (none of its children) is
 * the topmost thing: its blank area.
 */
async function blankOf(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const f = await frame(page, "s2").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const p = await page
    .frameLocator('[data-frame="s2"] iframe.ed-app')
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      const bottom = Math.min(b.bottom, window.innerHeight);
      // Clear of the frame's edges, where a selected frame's resize edges sit.
      for (let y = bottom - 60; y > b.top; y -= 8)
        for (let x = b.left + 24; x < b.right; x += 24) if (el.ownerDocument.elementFromPoint(x, y) === el) return { x, y };
      throw new Error(`no blank point on ${el.tagName}`);
    });
  return { x: f.x + p.x * f.k, y: f.y + p.y * f.k };
}

async function inApp(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const f = await frame(page, "s2").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator('[data-frame="s2"] iframe.ed-app')
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + Math.min(40, b.width / 4), y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

/** The inspector may ease the camera after a selection: wait until the Invoices frame stops moving. */
async function settle(page: Page) {
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await expect
    .poll(async () => {
      const a = (await frame(page, "s2").boundingBox())!;
      await page.waitForTimeout(120);
      const b = (await frame(page, "s2").boundingBox())!;
      return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width);
    })
    .toBeLessThan(0.5);
}

async function clickAt(page: Page, p: { x: number; y: number }, meta = false) {
  await page.mouse.move(p.x, p.y);
  if (meta) await page.keyboard.down("ControlOrMeta");
  await page.mouse.down();
  await page.mouse.up();
  if (meta) await page.keyboard.up("ControlOrMeta");
}

test("a click on the blank area of Invoices selects the screen, not the app's <main>", async ({ page }, info) => {
  await open(page);
  await clickAt(page, await blankOf(page, "main.app__main"));
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(page.locator('.ed-fr[data-frame="s2"]')).toHaveAttribute("data-selected", "");
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
  await page.screenshot({ path: info.outputPath("1-blank-selects-screen.png") });
  // The same point with ⌘ held reaches <main> itself, so the plain press landed on it and chose the screen.
  await settle(page);
  await clickAt(page, await blankOf(page, "main.app__main"), true);
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("Main area · on every screen");
});

test("a click in a table cell selects what is under it, not the screen", async ({ page }, info) => {
  await open(page);
  await clickAt(page, await inApp(page, "tbody tr td"));
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  // The cell as the page shows it now (a plain element's chip names its screen): the press lands right as the pointer comes into the frame, while its
  // boxes (still from the page's loading state) are being asked again, and is pressed again on the answer (#1476).
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
  await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "div");
  await expect(page.getByTestId("editor-selbar-tag")).not.toContainText("on every screen");
  await page.screenshot({ path: info.outputPath("2-cell-selected.png") });
  // After a screen selection on the same page, a click still picks the cell.
  await settle(page);
  await clickAt(page, await blankOf(page, "main.app__main"));
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
  await settle(page);
  await clickAt(page, await inApp(page, "tbody tr td"));
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
  await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "div");
});

test("the Sidebar: a plain click selects the screen; ⌘-click selects it, 'on every screen'", async ({ page }, info) => {
  await open(page);
  const side = await blankOf(page, "aside.sidebar");
  await clickAt(page, side);
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
  await settle(page);
  const again = await blankOf(page, "aside.sidebar");
  // Hovering the Sidebar plainly outlines nothing (the press would select the screen); with ⌘ held it does.
  await page.mouse.move(again.x + 1, again.y);
  await expect(page.getByTestId("editor-hover")).toBeHidden();
  await clickAt(page, again, true);
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("Sidebar · on every screen");
  await expect(page.getByTestId("composer-target")).not.toHaveText("Invoices");
  await page.screenshot({ path: info.outputPath("3-cmd-click-sidebar.png") });
});

test("a link in the Sidebar is picked by a plain click, marked 'on every screen'", async ({ page }) => {
  await open(page);
  await clickAt(page, await inApp(page, "aside.sidebar a"));
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-selbar-tag")).toContainText("on every screen");
});
