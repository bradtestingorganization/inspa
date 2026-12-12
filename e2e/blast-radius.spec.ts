// Playwright project `blast-radius` (derived from this file, see e2e/projects.mjs): the blast radius of a shared
// component edit, before it lands (#233; master doc › E09 Inspector IN-11 Used on, PANEL-Actions P0-8), in the editor
// on examples/ledgerly with three screens: Invoices and Invoices · narrow both render StatusPill; No invoices (the
// empty state) renders StateMessage and no StatusPill.
//   1. Select a StatusPill on Invoices, Applies to = Component, change Fill: while the value is previewed, Used on reads
//      "Changes 2 screens" with 2 outlined thumbnails (each the screen's snapshot) named after the screens; clicking
//      one selects that screen.
//   2. Selecting an element of a component on one screen only (StateMessage) shows no Used on.
// The screens are small enough that fitting all three keeps the zoom at 40% or more, so all three are live and report
// their pages' srcs (lod.ts LIVE_FROM). `?snapshots=fake` paints each screen's snapshot tile, so the thumbnails don't wait on the headless screenshot browser.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 900, h: 640 },
    { id: "s2", route: "/invoices", label: "Invoices · narrow", viewport: "desktop", x: 960, y: 0, w: 800, h: 640 },
    { id: "s3", route: "/invoices?state=empty", label: "No invoices", viewport: "desktop", x: 1820, y: 0, w: 800, h: 640 },
  ],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-blast-radius-");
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

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

const appFrame = (page: Page, id: string) => page.frameLocator(`[data-frame="${id}"] iframe.ed-app`);

async function open(page: Page) {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?snapshots=fake", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  for (const id of ["s1", "s2", "s3"]) await expect(page.locator(`[data-frame="${id}"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(appFrame(page, "s1").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(appFrame(page, "s2").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(appFrame(page, "s3").locator(".state-message")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The on-screen centre of the first element matching `sel` in frame `id`. */
async function centreOf(page: Page, id: string, sel: string) {
  const f = await page.locator(`[data-frame="${id}"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await appFrame(page, id)
    .locator(sel)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

/** Hovers then clicks the first `sel` of frame `id`, once the overlay names it `name`. */
async function pick(page: Page, id: string, sel: string, name: string) {
  const p = await centreOf(page, id, sel);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name);
  await page.mouse.down();
  await page.mouse.up();
}

test("P0-8: a Component edit of StatusPill shows the screens it changes before it lands; a click selects one", async ({ page }) => {
  await open(page);
  await pick(page, "s1", ".pill", "StatusPill");
  const inspector = page.getByTestId("editor-inspector");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("StatusPill", { timeout: 15_000 });
  const component = page.getByTestId("editor-applies-component");
  await component.click();
  await expect(component).toHaveAttribute("aria-checked", "true");

  // Change Fill: the value is previewed on the frame, and Used on says what it will change, with no confirm step.
  // V3-07 Sections: Colour folds by default, so open it first.
  const colour = page.getByTestId("editor-design-colour-head");
  if ((await colour.getAttribute("aria-expanded")) !== "true") await colour.click();
  const fill = inspector.getByRole("textbox", { name: "Fill" });
  await fill.fill("#fde68a");
  const usedOn = page.getByTestId("editor-inspector-usedon");
  await expect(usedOn).toBeVisible();
  await expect(page.getByTestId("editor-usedon-changes")).toHaveText("Changes 2 screens", { timeout: 15_000 });
  const tiles = usedOn.getByTestId("editor-usedon-screen");
  await expect(tiles).toHaveCount(2);
  await expect(usedOn.locator('[data-testid="editor-usedon-screen"].hit')).toHaveCount(2);
  expect(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("data-frame-id")).sort())).toEqual(["s1", "s2"]);
  // Each tile's name is its tooltip (tip(): data-tip, since #1783), not a native title.
  expect(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("data-tip")).sort())).toEqual(["Invoices", "Invoices · narrow"]);
  // Each thumbnail is the screen's snapshot; no file paths in Used on.
  await expect(usedOn.getByTestId("editor-usedon-thumb")).toHaveCount(2);
  await expect(usedOn).not.toContainText(".tsx");
  await usedOn.scrollIntoViewIfNeeded();
  await inspector.screenshot({ path: test.info().outputPath("blast-radius-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await inspector.screenshot({ path: test.info().outputPath("blast-radius-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  // Keyboard focus on a thumbnail shows a ring over its picture.
  await tiles.nth(1).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(tiles.nth(1)).toBeFocused();
  await inspector.screenshot({ path: test.info().outputPath("blast-radius-focus.png") });

  // A click flies to that screen and selects it.
  await usedOn.locator('[data-frame-id="s2"]').click();
  await expect(page.locator('[data-frame="s2"]')).toHaveAttribute("data-selected", "");
  await expect(page.getByTestId("editor-inspector")).toHaveAttribute("data-context", "frame");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("Invoices · narrow");
});

/** Sends `prompt` from the composer on the current selection, with Plan first on when `plan`. */
async function prompt(page: Page, text: string, plan = false) {
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.fill(text);
  if (plan) {
    const toggle = page.getByTestId("composer-plan");
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await input.click();
  }
  await page.keyboard.press("Enter");
}

const lineOf = (page: Page, text: string) =>
  page
    .getByTestId("runs-stack")
    .getByTestId("runs-lines")
    .locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(text)}]`);

// #918: the same blast radius on an agent's run, before it lands: the Plan first card (the plan's files) and the
// approval card (a held step's files) show the screens they change, as snapshot tiles named after the screens.
test("P0-8 on a run: the Plan first card shows Changes 2 screens; a tile flies there and keeps the plan", async ({ page }) => {
  await open(page);
  await pick(page, "s1", ".pill", "StatusPill");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("StatusPill", { timeout: 15_000 });
  await prompt(page, "Warm up the pill", true);
  const line = lineOf(page, "Warm up the pill");
  await expect(line).toHaveAttribute("data-status", "need", { timeout: 60_000 });
  await line.getByTestId("run-line-open").click();
  const card = page.getByTestId("run-plan");
  await expect(card).toBeVisible();
  const strip = card.getByTestId("run-blast");
  await expect(card.getByTestId("run-blast-changes")).toHaveText("Changes 2 screens", { timeout: 15_000 });
  const tiles = strip.getByTestId("run-blast-screen");
  await expect(tiles).toHaveCount(2);
  expect(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("data-frame-id")).sort())).toEqual(["s1", "s2"]);
  // Each tile's name is its tooltip (tip(): data-tip, since #1783), not a native title.
  expect(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("data-tip")).sort())).toEqual(["Invoices", "Invoices · narrow"]);
  await expect(strip.getByTestId("run-blast-thumb")).toHaveCount(2);
  await expect(strip).not.toContainText(".tsx");
  await expect(card.getByTestId("run-plan-run")).toBeInViewport();
  await card.screenshot({ path: test.info().outputPath("run-blast-plan-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await card.screenshot({ path: test.info().outputPath("run-blast-plan-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });

  // An edited step survives a tile click: the camera flies to that screen, the card stays open, nothing is selected.
  const step = card.getByTestId("run-plan-step").first();
  await step.fill("Give StatusPill a warmer background");
  const before = await page.getByTestId("editor").evaluate(() => document.querySelector(".ed-world")?.getAttribute("style") ?? "");
  await strip.locator('[data-frame-id="s2"]').click();
  await expect
    .poll(async () => page.getByTestId("editor").evaluate(() => document.querySelector(".ed-world")?.getAttribute("style") ?? ""), { timeout: 5_000 })
    .not.toBe(before);
  await expect(card).toBeVisible();
  await expect(step).toHaveValue("Give StatusPill a warmer background");
  await expect(page.locator('[data-frame="s2"]')).not.toHaveAttribute("data-selected", "");
  await card.getByTestId("run-plan-cancel").click();
  await expect(card).toHaveCount(0, { timeout: 15_000 });
});

test("P0-8 on a run: a held step's approval card shows the screens it changes; Skip leaves the files as they were", async ({ page }) => {
  await open(page);
  await pick(page, "s1", ".pill", "StatusPill");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("StatusPill", { timeout: 15_000 });
  // Visual only is on by default, so `fake:sort` (it adds a sort to the selected element's file) is held.
  await prompt(page, "Sort the pills fake:sort");
  const line = lineOf(page, "Sort the pills fake:sort");
  await expect(line).toHaveAttribute("data-status", "need", { timeout: 60_000 });
  await line.getByTestId("run-line-open").click();
  const card = page.getByTestId("run-approval");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("run-blast-changes")).toHaveText("Changes 2 screens", { timeout: 15_000 });
  const tiles = card.getByTestId("run-blast-screen");
  // Each tile's name is its tooltip (tip(): data-tip, since #1783), not a native title.
  expect(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("data-tip")).sort())).toEqual(["Invoices", "Invoices · narrow"]);
  await expect(card.getByTestId("run-blast")).not.toContainText(".tsx");
  await card.screenshot({ path: test.info().outputPath("run-blast-approval-light.png") });
  await card.getByTestId("run-skip").click();
  await expect(card).toHaveCount(0, { timeout: 15_000 });
});

test("P0-8: a component on one screen only shows that screen and the sentence, no screens count (V3-07, AU-6)", async ({ page }) => {
  await open(page);
  await pick(page, "s3", ".state-message", "StateMessage");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("StateMessage", { timeout: 15_000 });
  await expect(page.getByTestId("editor-design-layout")).toBeVisible();
  await expect(page.getByTestId("editor-inspector-usedon").getByTestId("editor-usedon-screen")).toHaveCount(1);
  await expect(page.getByTestId("editor-usedon-sentence")).toBeVisible();
  await expect(page.getByTestId("editor-usedon-changes")).toHaveCount(0);
});
