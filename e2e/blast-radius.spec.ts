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
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

// #918: the same blast radius on an agent's run, before it lands: the approval card shows the screens its files change.
test("P0-8 on a run: a held step's approval card shows the screens it changes; No leaves the files as they were", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(new URL("/?snapshots=fake", baseUrl).toString());
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
  const file = "src/components/StatusPill.tsx";
  const line =
    readFileSync(join(app, file), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes("<span")) + 1;
  // `fake:sort` adds a sort to the element's file: a change to how the app works, so it is held.
  await page.evaluate(
    (src) =>
      window.dispatchEvent(
        new CustomEvent("inspa:prompt", { detail: { prompt: "Sort the pills fake:sort", selection: { src, component: "StatusPill", tag: "span" } } }),
      ),
    `${file}:${line}:5`,
  );
  const card = page.getByTestId("run-approval");
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId("run-blast-changes")).toHaveText("Changes 2 screens", { timeout: 15_000 });
  const tiles = card.getByTestId("run-blast-screen");
  expect(await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("title")).sort())).toEqual(["Invoices", "Invoices · narrow"]);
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
