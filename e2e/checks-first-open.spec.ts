// Checks on a project's first open (#1225; master doc › V3-06 LeftSidebar, state 5 and States): a fresh
// examples/ledgerly copy with no saved canvas is laid out from its routes and fitted, so every screen is a snapshot
// tile with no live page to ask.
//   1. ⌘5 with nothing selected lists every screen's findings within seconds (their pages are read hidden), never
//      "No screen answered", and the panel's count, its rows and the rail's badge agree.
//   2. With a screen selected (it runs live), the panel's count and the rail's badge agree: a finding several screens
//      share is one issue.
//   3. A `margin-top: auto` (the Sidebar's Help, pushed to the bottom) is not an off-token value (#1464).
// Ledgerly is all on-token, so the copy gets one real off-token value (a 13px margin-bottom on the Sidebar's Help)
// for the panel to list.
// A screenshot of the loaded panel goes to the test's output folder (the polish pass).
import type { ChildProcess } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-checks-first-open-");
  appendFileSync(join(app, "src/layout/Sidebar.css"), "\n.sidebar__help {\n  margin-bottom: 13px;\n}\n");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const railIssues = async (page: Page) => {
  const m = /, (\d+) issues?$/.exec((await page.getByTestId("rail-checks").getAttribute("aria-label")) ?? "");
  return m ? Number(m[1]) : 0;
};

async function openFresh(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  // The first open lays the app's routes out as screens (four in Ledgerly) and fits them.
  await expect.poll(() => page.getByTestId("editor-frame").count(), { timeout: 30_000 }).toBeGreaterThan(1);
  await page.waitForTimeout(1000);
  return page.getByTestId("editor-frame").count();
}

/** The panel's count, its rows and the rail's badge, once they agree (every screen has reported). */
async function agreed(page: Page, list: Locator) {
  const counts = async () => ({
    head: Number(
      (await page
        .getByTestId("editor-panel-count")
        .textContent({ timeout: 1000 })
        .catch(() => null)) ?? "-1",
    ),
    rows: await list.getByTestId("checks-row").count(),
    rail: await railIssues(page),
  });
  await expect
    .poll(
      async () => {
        const c = await counts();
        return c.head >= 0 && c.rows === c.head && c.rail === c.head;
      },
      { timeout: 40_000 },
    )
    .toBe(true);
  return counts();
}

test("first open: ⌘5 with nothing selected lists every screen's findings, and the panel and rail agree", async ({ page }) => {
  test.setTimeout(120_000);
  const frames = await openFresh(page);
  // The fitted first open shows every screen as a snapshot: none has a live page to ask.
  await expect(page.locator("[data-frame] iframe.ed-app")).toHaveCount(0);
  await page.mouse.click(720, 880);
  const t0 = Date.now();
  await page.keyboard.press("ControlOrMeta+5");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-panel", "checks");
  const list = page.getByTestId("checks-list");
  // V3-06 States: the skeleton gives way to the list as soon as a screen's findings arrive, not after a minute.
  await expect(list).toBeVisible({ timeout: 10_000 });
  const loaded = Date.now() - t0;
  await expect(page.getByTestId("checks-none-live")).toHaveCount(0);
  const c = await agreed(page, list);
  expect(c.head, "the planted off-token margin is listed").toBeGreaterThan(0);
  test.info().annotations.push({ type: "first open", description: `${frames} snapshot screens, list in ${loaded} ms, ${JSON.stringify(c)}` });
  // The hidden readers are gone once read.
  await expect(page.locator("iframe[data-inspa-reader]")).toHaveCount(0, { timeout: 30_000 });
  await page.screenshot({ path: test.info().outputPath("checks-first-open.png") });
});

test("a selected screen: the panel's count and the rail's badge agree (a shared finding is one issue)", async ({ page }) => {
  test.setTimeout(120_000);
  await openFresh(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await page.getByRole("listbox", { name: "Screens" }).getByRole("option").filter({ hasText: "/invoices" }).first().click();
  await page.keyboard.press("ControlOrMeta+5");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-panel", "checks");
  const list = page.getByTestId("checks-list");
  await expect(list).toBeVisible({ timeout: 30_000 });
  const c = await agreed(page, list);
  test.info().annotations.push({ type: "selected", description: JSON.stringify(c) });
  await page.screenshot({ path: test.info().outputPath("checks-selected.png") });
});

test("margin-top: auto is layout, not an off-token spacing", async ({ page }) => {
  test.setTimeout(120_000);
  await openFresh(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+5");
  const list = page.getByTestId("checks-list");
  await expect(list).toBeVisible({ timeout: 10_000 });
  await agreed(page, list);
  // The list has loaded the Sidebar's findings: the planted px margin is there, the auto one is not.
  await expect(
    list
      .getByTestId("checks-row")
      .filter({ hasText: /13px margin-bottom on Sidebar/ })
      .first(),
  ).toBeVisible();
  await expect(list.getByTestId("checks-row").filter({ hasText: /margin-top on Sidebar/ })).toHaveCount(0);
});
