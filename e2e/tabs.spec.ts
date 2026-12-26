// Tabs at the top of the window: Home first, then each open design with its own canvas. Two projects are open at once,
// going between them keeps what each shows, and closing a tab goes to the next one.
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { makeDemoCopy, removeDir } from "./helpers.js";
import { openFolder, startLauncher, tabInFront, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher;
const projects: string[] = [];

test.beforeAll(async () => {
  for (const n of ["a", "b"]) projects.push(realpathSync(makeDemoCopy(`.e2e-tabs-${n}-`)));
  launcher = await startLauncher();
});
test.afterAll(async () => {
  await launcher?.close();
  for (const dir of projects) await removeDir(dir);
});

const tabs = (page: Page) => page.getByTestId("tab");
const canvas = (page: Page) => tabInFront(page).contentFrame();
const running = async (page: Page) =>
  ((await (await page.request.get(`${launcher.url}api/launcher/devserver`)).json()) as { servers: { path: string }[] }).servers.map((s) => s.path).sort();

test("two projects and two designs are open side by side, each as it was left", async ({ page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(30_000);
  await page.goto(launcher.url);
  await expect(page.getByTestId("tab-home")).toHaveAttribute("aria-selected", "true");
  await openFolder(page, projects[0]!);
  await expect(canvas(page).getByTestId("editor-frame").first()).toBeVisible({ timeout: 180_000 });
  await expect(tabs(page)).toHaveCount(1);
  // Left with History open: it is there again later.
  await canvas(page).getByTestId("rail-history").click();
  await expect(canvas(page).getByTestId("rail-history")).toHaveAttribute("aria-pressed", "true");

  await page.getByTestId("tab-home").click();
  await openFolder(page, projects[1]!);
  await expect(tabs(page)).toHaveCount(2, { timeout: 180_000 });
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(canvas(page).getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });
  await expect(canvas(page).getByTestId("rail-history")).toHaveAttribute("aria-pressed", "false");
  expect(await running(page)).toEqual([...projects].sort());

  await tabs(page).first().click();
  await expect(canvas(page).getByTestId("rail-history")).toHaveAttribute("aria-pressed", "true");

  // A design made here opens beside the original app.
  await canvas(page).getByTestId("editor-session").click();
  await canvas(page).getByTestId("designs-new").click();
  await canvas(page).getByTestId("new-design-name").fill("Calmer header");
  await page.keyboard.press("Enter");
  await expect(tabs(page)).toHaveCount(3, { timeout: 60_000 });
  await expect(tabs(page).nth(2)).toContainText("Calmer header");
  await expect(canvas(page).getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });

  // The keyboard goes around, from inside a canvas too, and a reload keeps the tabs.
  await page.keyboard.press("Control+Tab");
  await expect(page.getByTestId("tab-home")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(tabs(page).nth(2)).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(tabs(page).nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(canvas(page).getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });

  // From Home, a design that has a tab is shown in it.
  await page.getByTestId("tab-home").click();
  await page.getByRole("button", { name: /^Calmer header/ }).click();
  await expect(tabs(page)).toHaveCount(3);
  await expect(tabs(page).nth(2)).toHaveAttribute("aria-selected", "true");

  await page.getByTestId("tab-close").nth(2).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");

  // Closing a project from Home closes its tabs with it.
  await page.getByTestId("tab-home").click();
  await page
    .getByRole("region")
    .filter({ has: page.getByTitle(projects[1]!) })
    .getByTestId("home-close")
    .click();
  await expect(page.getByText(/^Closed /)).toBeVisible({ timeout: 30_000 });
  await expect(tabs(page)).toHaveCount(1);
  expect(await running(page)).toEqual([projects[0]]);
  expect(await tabs(page).first().getAttribute("title")).toContain(basename(projects[0]!));
});

test("a project's library is first in its box on Home and has one tab", async ({ page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(30_000);
  await page.goto(launcher.url);
  await openFolder(page, projects[0]!);
  await expect(canvas(page).getByTestId("editor-frame").first()).toBeVisible({ timeout: 180_000 });
  const before = await tabs(page).count();
  await canvas(page).getByTestId("rail-assets").click();
  await canvas(page).locator('[data-testid="library-card"][data-name="Button"]').click();
  await canvas(page).getByTestId("assets-main").click();
  await expect(tabs(page)).toHaveCount(before + 1);
  await expect(tabs(page).last()).toContainText("Library");
  await expect(canvas(page).getByTestId("library-component")).toBeVisible({ timeout: 60_000 });

  await page.getByTestId("tab-home").click();
  await page.getByTestId("home-library").first().click();
  await expect(tabs(page)).toHaveCount(before + 1);
  await expect(tabs(page).last()).toHaveAttribute("aria-selected", "true");
  await expect(canvas(page).getByTestId("library-component")).toBeVisible();
});
