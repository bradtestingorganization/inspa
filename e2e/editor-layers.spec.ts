// Playwright project `editor-layers` (derived from this file, see e2e/projects.mjs): the new editor's Layers panel
// (#548; master doc › E08 Panels, PN-4) on examples/ledgerly's Invoices, behind `?editor=2`, in Pro:
//   1. ⌘2 with nothing selected says "Select something in a frame"; with the frame selected, Layers shows its tree with
//      ◇ component and □ element rows and quoted text.
//   2. Clicking a StatusPill on the canvas opens the tree to it and highlights its row, which reads "N like this"
//      (N = the StatusPills written at that place on the screen).
//   3. Hovering a row outlines its element on the canvas; clicking a row selects it (the selection chip follows), and
//      ⇧-click adds to it; the tree's keys (↑ ↓ ← → ↵) move, fold and select.
//   4. Find a layer keeps only the matches and their ancestors, and marks the hits.
//   5. In Simple there is no Layers button, and ⌘2 does nothing.
// Screenshots of the open panel in light and dark go to the test's output folder (the polish pass); INSPA_E2E_VIDEO=1
// also records a video of the run.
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

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-layers-");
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
  await page.getByTestId("editor-depth-pro").click();
  const iframe = page.locator("iframe.ed-app");
  await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The on-screen centre of the `n`th `.pill` inside the frame. */
async function pillCentre(page: Page, n: number) {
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
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

async function clickPill(page: Page, n: number, shift = false) {
  const c = await pillCentre(page, n);
  await page.mouse.move(c.x, c.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  if (shift) await page.keyboard.up("Shift");
}

const rows = (page: Page) => page.getByTestId("layers-row");

test("1 and 2: ⌘2 shows the frame's tree, and a StatusPill clicked on the canvas opens it to its row, N like this", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-canvas").click({ position: { x: 1400, y: 880 } });
  await page.keyboard.press("ControlOrMeta+2");
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "layers");
  await expect(page.getByTestId("layers-empty")).toHaveText(/Select something in a frame/);

  await clickPill(page, 0);
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  const tree = page.getByRole("tree", { name: "Layers" });
  await expect(tree).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("editor-panel-scope")).toHaveText("Invoices");
  await expect(rows(page).locator(".v-kind--comp").first()).toBeVisible();
  await expect(rows(page).locator(".v-kind:not(.v-kind--comp)").first()).toBeVisible();
  await expect(rows(page).locator(".q").first()).toHaveText(/^".+"$/);

  const sel = page.locator("[data-testid=layers-row][aria-selected=true]");
  await expect(sel).toHaveCount(1);
  await expect(sel).toContainText("StatusPill");
  await expect(sel).toBeInViewport();
  const pills = await page.frameLocator("iframe.ed-app").locator(".pill").count();
  expect(pills).toBeGreaterThan(1);
  await expect(sel.getByTestId("layers-like-this")).toHaveText(`${pills} like this`);
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
});

test("3: hovering a row outlines it on the canvas, a click selects it, ⇧-click adds, and the keys move and select", async ({ page }) => {
  await open(page);
  await clickPill(page, 0);
  await page.keyboard.press("ControlOrMeta+2");
  const sel = page.locator("[data-testid=layers-row][aria-selected=true]");
  await expect(sel).toContainText("StatusPill", { timeout: 15_000 });

  // Another StatusPill's row: hover outlines it, a click selects it alone.
  await page.getByTestId("layers-search").fill("StatusPill");
  const hits = page.locator("[data-testid=layers-row][data-hit]");
  await expect.poll(() => hits.count()).toBeGreaterThan(1);
  const second = hits.nth(1);
  await second.hover();
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await second.click();
  await expect(sel).toHaveCount(1);
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  await hits.nth(2).click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("editor-selchip")).toHaveText("2 · StatusPill");
  await expect(page.getByTestId("editor-sel")).toHaveCount(2);

  // SY-2: one tab stop, arrows move, ← folds, → opens, ↵ selects.
  await page.getByTestId("layers-search").fill("");
  const tree = page.getByRole("tree", { name: "Layers" });
  const first = rows(page).first();
  await first.focus();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  const before = await rows(page).count();
  await page.keyboard.press("ArrowLeft");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  expect(await rows(page).count()).toBeLessThan(before);
  await page.keyboard.press("ArrowRight");
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  const focused = tree.locator("[role=treeitem]:focus");
  await expect(focused).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(focused).toHaveAttribute("aria-selected", "true");
});

test("4: Find a layer keeps the matches and their ancestors, and marks the hits", async ({ page }) => {
  await open(page);
  await clickPill(page, 0);
  await page.keyboard.press("ControlOrMeta+2");
  await expect(page.getByRole("tree", { name: "Layers" })).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("layers-search").fill("statuspill");
  const all = await rows(page).evaluateAll((els) =>
    els.map((el) => ({ hit: el.hasAttribute("data-hit"), level: Number(el.getAttribute("aria-level")), text: el.textContent ?? "" })),
  );
  expect(all.some((r) => r.hit)).toBe(true);
  // Every row is a hit or the ancestor of one: a row that isn't a hit has a deeper row right after it.
  all.forEach((r, i) => {
    if (r.hit) expect(r.text.toLowerCase()).toContain("statuspill");
    else expect(all[i + 1]?.level ?? 0, `row ${i} (${r.text}) should lead to a hit`).toBeGreaterThan(r.level);
  });
  await expect(page.locator("[data-testid=layers-row][data-hit] mark").first()).toHaveText("StatusPill");
  await page.getByTestId("layers-search").fill("no-such-layer-here");
  await expect(page.getByTestId("layers-none")).toContainText("No layers match");
});

test("5: in Simple there is no Layers button and ⌘2 does nothing", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-depth-simple").click();
  await expect(page.getByTestId("rail-layers")).toHaveCount(0);
  await page.getByTestId("editor-canvas").click({ position: { x: 1400, y: 880 } });
  await page.keyboard.press("ControlOrMeta+2");
  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  await page.getByTestId("editor-depth-pro").click();
});

for (const scheme of ["light", "dark"] as const) {
  test(`polish: the open Layers panel, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    await clickPill(page, 0);
    await page.keyboard.press("ControlOrMeta+2");
    await expect(page.locator("[data-testid=layers-row][aria-selected=true]")).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath(`layers-panel-${scheme}.png`) });
    await page.getByTestId("layers-search").fill("pill");
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath(`layers-search-${scheme}.png`) });
  });
}
