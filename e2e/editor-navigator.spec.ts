// Playwright project `editor-navigator` (derived from this file, see e2e/projects.mjs): the new editor's navigator,
// minimap and empty canvas (#406; master doc › E03 Canvas, SH-4 to SH-6) on examples/ledgerly, behind `?editor=2`:
//   1. The navigator sits 12 px from the bottom-right corner: − and + walk the zoom presets, the percentage opens the
//      zoom menu (fit, selection, 50%, 100%, 200%), and Tab reaches every one of its buttons in order.
//   2. M (or the map button) opens the minimap above it, not while a text field has focus; a press in the map moves
//      the camera there and dragging the view box pans. ⌘\ (hide all chrome, SY-1) hides the navigator and the open
//      minimap with the islands, and a second ⌘\ brings both back, the minimap still open.
//   3. A project with no screens shows the "No screens found" card centred on the canvas, never a blank window.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Three screens in a row and a flow through them (as in editor-shell.spec.ts).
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
  app = makeDemoCopy(".e2e-editor-navigator-");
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

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  const pct = page.getByTestId("editor-zoom-pct");
  await expect(pct).toHaveText(/^\d+%$/);
  return { pct, fitted: (await pct.textContent())! };
}

test("the navigator: 12 px from the bottom-right corner, − and + walk the presets, the zoom menu, and Tab", async ({ page }) => {
  const { pct, fitted } = await open(page);
  const nav = page.getByRole("group", { name: "Navigator" });
  const n = await box(nav);
  expect(1440 - (n.x + n.width)).toBe(12);
  expect(900 - (n.y + n.height)).toBe(12);
  expect(n.height).toBe(40);

  // The zoom menu: 100%, then + and − step through the presets from there.
  await pct.click();
  const menu = page.getByRole("menu", { name: "Zoom" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio", { name: "100%" }).click();
  await expect(menu).toHaveCount(0);
  await expect(pct).toHaveText("100%");
  await expect(pct).toBeFocused();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(pct).toHaveText("150%");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(pct).toHaveText("200%");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(pct).toHaveText("150%");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(pct).toHaveText("75%");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(pct).toHaveText("50%");

  // 200% and 50% from the menu, and Zoom to fit back to the fit.
  await pct.click();
  await menu.getByRole("menuitemradio", { name: "200%" }).click();
  await expect(pct).toHaveText("200%");
  await pct.click();
  await expect(menu.getByRole("menuitemradio", { name: "200%" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitem", { name: /Zoom to fit/ }).click();
  await expect(pct).toHaveText(fitted);

  // Zoom to selection is off until a screen is selected, then fits that one screen.
  await pct.click();
  await expect(menu.getByRole("menuitem", { name: /Zoom to selection/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(pct).toBeFocused();
  await page.getByRole("group", { name: "Invoices, /invoices" }).click();
  await pct.click();
  await menu.getByRole("menuitem", { name: /Zoom to selection/ }).click();
  await expect(pct).not.toHaveText(fitted);
  const inv = await box(page.getByRole("group", { name: "Invoices, /invoices" }));
  expect(Math.abs(inv.x + inv.width / 2 - 1440 / 2)).toBeLessThan(2);

  // Tab walks the navigator's buttons in order.
  await page.getByRole("button", { name: "Zoom out" }).focus();
  for (const name of [/^Zoom \d+%$/, "Zoom in", "Fit all", "Minimap"]) {
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("button", { name })).toBeFocused();
  }
});

test("the minimap: M toggles it (not while typing), a press moves the camera there, dragging the view box pans", async ({ page }) => {
  await open(page);
  const minimap = page.getByTestId("editor-minimap");
  const nav = page.getByTestId("editor-navigator");
  await expect(minimap).toHaveCount(0);

  // M opens it above the navigator, 232 × 168; the map button shows it is on.
  await page.keyboard.press("m");
  await expect(minimap).toBeVisible();
  const m = await box(minimap);
  const n = await box(nav);
  expect(m.width).toBe(232);
  expect(m.height).toBe(168);
  expect(Math.round(m.x + m.width)).toBe(Math.round(n.x + n.width));
  expect(m.y + m.height).toBeLessThanOrEqual(n.y);
  await expect(page.getByTestId("editor-minimap-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("editor-minimap-frame")).toHaveCount(3);

  // Not while a text field has focus.
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.dataset.testid = "a-field";
    document.body.appendChild(input);
    input.focus();
  });
  await page.keyboard.press("m");
  await expect(minimap).toBeVisible();
  await page.evaluate(() => document.querySelector('[data-testid="a-field"]')?.remove());

  // A press on the Customers frame in the map centres the camera on it.
  const target = await box(page.getByTestId("editor-minimap-frame").nth(2));
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  const customers = page.getByRole("group", { name: "Customers, /customers" });
  await expect
    .poll(async () => {
      const c = await box(customers);
      return Math.abs(c.x + c.width / 2 - 1440 / 2);
    })
    .toBeLessThan(3);

  // Dragging the view box to the left pans the camera the same way: the frames move right.
  const before = await box(customers);
  const you = await box(page.getByTestId("editor-minimap-view"));
  await page.mouse.move(you.x + you.width / 2, you.y + you.height / 2);
  await page.mouse.down();
  await page.mouse.move(you.x + you.width / 2 - 30, you.y + you.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await box(customers)).x - before.x).toBeGreaterThan(100);

  // ⌘\ hides all chrome: the navigator and the open minimap go with the islands, and come back, the map still open.
  await page.keyboard.press("ControlOrMeta+Backslash");
  for (const el of [nav, minimap, page.getByTestId("project-island")]) await expect(el).toBeHidden();
  await expect(minimap).toHaveAttribute("inert", "");
  await page.keyboard.press("ControlOrMeta+Backslash");
  for (const el of [nav, minimap, page.getByTestId("project-island")]) await expect(el).toBeVisible();
  await expect(page.getByTestId("editor-minimap-toggle")).toHaveAttribute("aria-pressed", "true");

  // The map button closes it, and M opens it again.
  await page.getByTestId("editor-minimap-toggle").click();
  await expect(minimap).toHaveCount(0);
  await page.keyboard.press("m");
  await expect(minimap).toBeVisible();
});

test("a project with no screens shows the empty card centred on the canvas, never a blank window", async ({ page }) => {
  await page.route("**/api/workspace", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { schemaVersion: 2, screens: [] } }) : route.continue(),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const card = page.getByTestId("editor-canvas-empty");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText(/^No screens found in /);
  for (const name of ["Add a preview URL", "Start a draft", "Point at a route"]) await expect(card.getByRole("button", { name })).toBeVisible();
  const c = await box(card);
  expect(Math.abs(c.x + c.width / 2 - 720)).toBeLessThan(1);
  expect(Math.abs(c.y + c.height / 2 - 450)).toBeLessThan(1);
  await expect(page.getByTestId("editor-frame")).toHaveCount(0);
  // The navigator is still there to come back with.
  await expect(page.getByTestId("editor-navigator")).toBeVisible();
});
