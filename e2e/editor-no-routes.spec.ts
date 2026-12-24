// Playwright project `editor-no-routes` (derived from this file, see e2e/projects.mjs): the first open of an app with
// no routes (#1543, master doc › E03 Canvas SH-6, "No routes: the card, centred on the canvas. Never a blank window").
// examples/ledgerly with no saved canvas, and `GET /api/routes` answered as a single-page app with no router
// ({ router: "none", routes: [] }, what /api/routes says for e2e/fixtures/no-router-app):
//   1. The app's one screen, `/`, is on the canvas, and the no-routes card is centred over it: "One page found in …",
//      its ways in and Close.
//   2. Close puts it away at once and saves the layout: a reload is not a first open, so the card stays away and the
//      one frame is still there.
//   3. Esc closes it too (a fresh first open again, the saved layout removed).
//   4. Picking something on the page closes it, so it never covers what is being worked on.
//   5. Control: the same first open with the app's real routes lays out its pages and shows no card.
import type { ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const saved = () => join(app, ".inspa", "workspace.json");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-no-routes-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function noRouter(page: Page) {
  await page.route("**/api/routes", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { router: "none", routes: [] } }) : route.fallback(),
  );
}

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(baseUrl);
}

test.describe.configure({ mode: "serial" });

test("first open of an app with no routes: its one screen, with the no-routes card centred over it; Close keeps it closed", async ({ page }, info) => {
  test.setTimeout(120_000);
  rmSync(saved(), { force: true });
  await noRouter(page);
  await open(page);
  // Never a blank window: the app's one screen is on the canvas.
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  const card = page.getByTestId("editor-canvas-empty");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toHaveAttribute("data-card", "no-routes");
  await expect(card).toContainText(/One page found in /);
  await expect(card).toContainText("the page your app opens on");
  for (const name of ["Draw on the canvas", "Open another page", "Close"]) await expect(card.getByRole("button", { name })).toBeVisible();
  // Centred on the free canvas, as the tools are.
  const box = (await card.boundingBox())!;
  const tools = (await page.locator(".ed-tools").boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - (tools.x + tools.width / 2))).toBeLessThan(4);
  // The frame is still there under it.
  await expect(page.getByTestId("editor-frame")).toHaveCount(1);
  await expect(page.locator("iframe.ed-app").first()).toHaveAttribute("data-loaded", "", { timeout: 90_000 });
  await page.screenshot({ path: info.outputPath("no-routes-1-card.png") });

  // Close: gone at once, and the layout is saved so the next open is not a first open.
  expect(existsSync(saved())).toBe(false);
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => existsSync(saved()), { timeout: 10_000 }).toBe(true);
  await page.screenshot({ path: info.outputPath("no-routes-2-closed.png") });

  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("iframe.ed-app").first()).toHaveAttribute("data-loaded", "", { timeout: 90_000 });
  await expect(page.getByTestId("editor-canvas-empty")).toHaveCount(0);
});

test("Esc closes the no-routes card", async ({ page }) => {
  test.setTimeout(120_000);
  rmSync(saved(), { force: true });
  await noRouter(page);
  await open(page);
  const card = page.getByTestId("editor-canvas-empty");
  await expect(card).toHaveAttribute("data-card", "no-routes", { timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("editor-frame")).toHaveCount(1);
  await expect.poll(() => existsSync(saved()), { timeout: 10_000 }).toBe(true);
});

test("picking something on the page closes the no-routes card", async ({ page }) => {
  test.setTimeout(120_000);
  rmSync(saved(), { force: true });
  await noRouter(page);
  await open(page);
  const card = page.getByTestId("editor-canvas-empty");
  await expect(card).toHaveAttribute("data-card", "no-routes", { timeout: 30_000 });
  const frame = page.locator("iframe.ed-app").first();
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 90_000 });
  await page.keyboard.press("e");
  // The page's top left corner, clear of the card in the middle.
  const box = (await frame.boundingBox())!;
  await expect(async () => {
    await page.mouse.click(box.x + 40, box.y + 40);
    await expect(page.getByTestId("editor-sel").first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(card).toHaveCount(0);
  await expect.poll(() => existsSync(saved()), { timeout: 10_000 }).toBe(true);
});

test("control: an app with routes lays out its pages on the first open and shows no card", async ({ page }) => {
  test.setTimeout(120_000);
  rmSync(saved(), { force: true });
  await open(page);
  await expect.poll(() => page.getByTestId("editor-frame").count(), { timeout: 30_000 }).toBeGreaterThan(1);
  await expect(page.getByTestId("editor-canvas-empty")).toHaveCount(0);
});
