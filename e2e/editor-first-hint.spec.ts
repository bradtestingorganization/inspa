// Playwright project `editor-first-hint` (derived from this file, see e2e/projects.mjs): the first-edit hint (ON-5,
// #1393; master doc › PM-Specs-ON) on examples/ledgerly's Invoices, behind `?editor=2`, with the fake agent:
//   1. A project's first open shows one hint on the canvas, "Click anything in your app, then change it in the
//      inspector."; it doesn't stand in the way (a click on the app under its words still selects).
//   2. Click → edit the selection's text in place → the source file changed → the hint is gone; reopen: no hint.
//   3. Got it dismisses it for good.
//   4. An inspector edit (spacing X on a status pill) is a first landed edit too: the hint goes.
//   5. While the frames are pictures (zoomed out under 40%) the hint first says how to go into a screen; click the
//      screen and F goes in, and the same hint then says how to edit (audit #1727).
//   6. Zoomed out to pictures, a double-click on the screen focuses it and the camera flies in (E04 FR-1): the overlay
//      no longer hovers, selects or enters the picture's elements (#1770).
import { type ChildProcess, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
const HINT = "Click anything in your app, then change it in the inspector.";
const STEP_IN = "Double-click a screen, or click it and press F, to go in.";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-first-hint-");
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

const source = () => readFileSync(join(app, "src", "billing", "InvoicesPage.tsx"), "utf8");

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator("h1")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The middle of `selector`'s first match inside the frame, on screen. */
async function middle(page: Page, selector: string) {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + (r.x + r.width / 2) * f.k, y: f.y + (r.y + r.height / 2) * f.k };
}

test("first open shows the hint; click → edit in place → source changed → hint gone, and it never returns", async ({ page }) => {
  await open(page);
  const hint = page.getByTestId("editor-first-edit-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText(HINT);
  await page.screenshot({ path: test.info().outputPath("hint.png") });

  // Click the page title: it selects, then a double-click types over it in the live app.
  const before = source();
  expect(before).toContain('title="Invoices"');
  let m = await middle(page, "h1");
  await page.mouse.move(m.x, m.y);
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await page.waitForTimeout(400); // the inspector may ease the camera
  m = await middle(page, "h1");
  await page.mouse.dblclick(m.x, m.y);
  const app2 = page.frameLocator("iframe.ed-app");
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Bills");
  const typed = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/text-edit");
  await page.keyboard.press("Enter");
  expect((await typed).status()).toBe(200);
  await expect.poll(source, { timeout: 15_000 }).toContain('title="Bills"');
  // The first landed edit: the hint leaves.
  await expect(hint).toHaveCount(0, { timeout: 15_000 });

  // Reopen the project: no hint.
  await open(page);
  await page.waitForTimeout(500);
  await expect(page.getByTestId("editor-first-edit-hint")).toHaveCount(0);
});

test("Got it dismisses the hint for good", async ({ page }) => {
  await open(page);
  const hint = page.getByTestId("editor-first-edit-hint");
  await expect(hint).toBeVisible();
  await hint.getByRole("button", { name: "Dismiss hint" }).click();
  await expect(hint).toHaveCount(0);
  await open(page);
  await page.waitForTimeout(500);
  await expect(page.getByTestId("editor-first-edit-hint")).toHaveCount(0);
});

test("an inspector edit is a first landed edit too: click a pill → spacing X ↑ ↵ → source changed → hint gone", async ({ page }) => {
  // A fresh browser context: the hint shows again here (seen is per machine, in localStorage).
  await open(page);
  const hint = page.getByTestId("editor-first-edit-hint");
  await expect(hint).toBeVisible();
  // The app's source as git sees it (the first test's edit is already in it): the write lands in StatusPill's CSS or
  // at its call site.
  const changed = () => execFileSync("git", ["diff", "--", "src"], { cwd: app, encoding: "utf8" });
  const before = changed();

  // Click a status pill (hovered until the overlay names it StatusPill: its boxes may still be the loading screen's).
  await expect(async () => {
    const m = await middle(page, ".invoice-table .pill");
    await page.mouse.move(5, 450);
    await page.mouse.move(m.x, m.y);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-inspector")).toHaveAttribute("data-state", "open", { timeout: 15_000 });

  // The inspector's Design tab: spacing X one step up, written on ↵ (V3-07).
  const spacing = page.getByTestId("editor-design-spacing-head");
  await expect(spacing).toBeVisible({ timeout: 15_000 });
  if ((await spacing.getAttribute("aria-expanded")) !== "true") await spacing.click();
  const padX = page.getByTestId("editor-field-pad-x").locator("input");
  await padX.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect.poll(changed, { timeout: 20_000 }).not.toBe(before);
  await expect(hint).toHaveCount(0, { timeout: 15_000 });

  await open(page);
  await page.waitForTimeout(500);
  await expect(page.getByTestId("editor-first-edit-hint")).toHaveCount(0);
});

test("zoomed out to pictures, the hint first says how to go in; click the screen, F → it says how to edit", async ({ page }) => {
  await open(page);
  const hint = page.getByTestId("editor-first-edit-hint");
  await expect(hint).toHaveAttribute("data-step", "edit");
  // Zoom out (⌘−) until the frame is a picture: the snapshot or block tier, where a click on the app does nothing.
  const canvas = page.locator(".ed-canvas");
  // The camera keys are the canvas's only when no text field has the keys.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+Minus");
    await expect(canvas).toHaveAttribute("data-lod", /^(snapshot|block)$/, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await expect(hint).toHaveAttribute("data-step", "step-in");
  await expect(hint).toContainText(STEP_IN);
  await expect(hint).not.toContainText(HINT);
  await page.screenshot({ path: test.info().outputPath("hint-step-in.png") });

  // Click the screen, then F: the camera flies in, and the same hint (not a second one) now says how to edit.
  // Measured once the ⌘− glide has settled: the same box twice running.
  const frame = page.locator('[data-testid="editor-frame"][data-frame="s2"]');
  let box = await frame.boundingBox();
  await expect
    .poll(async () => {
      const prev = box;
      box = await frame.boundingBox();
      return !!prev && !!box && prev.x === box.x && prev.y === box.y && prev.width === box.width;
    })
    .toBe(true);
  if (!box) throw new Error("no frame on the canvas");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(frame).toHaveAttribute("data-selected", "");
  await page.keyboard.press("f");
  await expect(frame).toHaveAttribute("data-focused", "", { timeout: 10_000 });
  await expect(hint).toHaveAttribute("data-step", "edit", { timeout: 10_000 });
  await expect(hint).toContainText(HINT);
  await expect(page.getByTestId("editor-first-edit-hint")).toHaveCount(1);
  await expect(canvas).toHaveAttribute("data-lod", "live", { timeout: 10_000 });
  await page.screenshot({ path: test.info().outputPath("hint-edit.png") });

  // And the hint is right: in the screen, a click on the app selects what is under it.
  await expect(page.frameLocator("iframe.ed-app").locator("h1")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const m = await middle(page, "h1");
    await page.mouse.move(5, 450);
    await page.mouse.move(m.x, m.y);
    await expect(page.getByTestId("editor-hover")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(hint).toHaveAttribute("data-step", "edit");
});

test("zoomed out to pictures, a double-click on the screen focuses it and flies in, as F does (E04 FR-1, #1770)", async ({ page }) => {
  await open(page);
  const hint = page.getByTestId("editor-first-edit-hint");
  const canvas = page.locator(".ed-canvas");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // ⌘− until the frame is its snapshot tile (15 to 40%), not yet a block.
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+Minus");
    await expect(canvas).toHaveAttribute("data-lod", "snapshot", { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  const body = page.locator('[data-frame="s2"] .ed-frame');
  await expect(body).toHaveAttribute("data-detail", "snapshot");
  await expect(hint).toHaveAttribute("data-step", "step-in");
  await expect(hint).toContainText(STEP_IN);

  const frame = page.locator('[data-testid="editor-frame"][data-frame="s2"]');
  let box = await frame.boundingBox();
  await expect
    .poll(async () => {
      const prev = box;
      box = await frame.boundingBox();
      return !!prev && !!box && prev.x === box.x && prev.y === box.y && prev.width === box.width;
    })
    .toBe(true);
  if (!box) throw new Error("no frame on the canvas");
  const zoomBefore = await page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  expect(zoomBefore).toBeLessThan(0.4);

  // A picture has no elements under the pointer: no element hover (it used to outline App), and a click selects the
  // screen itself, not an element in it.
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx - 20, cy - 20);
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(200);
  await expect(page.getByTestId("editor-hover")).toBeHidden();
  await page.mouse.click(cx, cy);
  await expect(frame).toHaveAttribute("data-selected", "");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);

  // The double-click focuses the screen and the camera flies to it; nothing is entered.
  await page.mouse.dblclick(cx, cy);
  await expect(frame).toHaveAttribute("data-focused", "", { timeout: 10_000 });
  await expect(canvas).toHaveAttribute("data-lod", "live", { timeout: 10_000 });
  await expect(body).toHaveAttribute("data-detail", "live");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(hint).toHaveAttribute("data-step", "edit", { timeout: 10_000 });
  const zoomAfter = await page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  expect(zoomAfter).toBeGreaterThanOrEqual(0.4);
  await page.screenshot({ path: test.info().outputPath("dblclick-focused.png") });

  // Live again, the app's elements are under the pointer once more: hovering the title outlines it.
  await expect(page.frameLocator("iframe.ed-app").locator("h1")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const m = await middle(page, "h1");
    await page.mouse.move(5, 450);
    await page.mouse.move(m.x, m.y);
    await expect(page.getByTestId("editor-hover")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
});
