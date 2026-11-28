// E2E for the Icon picker (#473), with the fake agent: select the demo sidebar's Help button (it
// directly wraps the local <HelpIcon> from src/components/icons/) → Inspector → Swap icon… → the
// picker lists the repo's icons with previews → pick InfoIcon → the tag and the import change in
// the source (props kept), hot reload shows the new icon, History has one step, Undo restores it.
// No agent call.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, readText, removeDir, selectInApp, startInspa } from "./helpers";

const OLD_IMPORT = 'import { HelpIcon } from "../components/icons/HelpIcon.js";';
const NEW_IMPORT = 'import { InfoIcon } from "../components/icons/InfoIcon.js";';
const OLD_TAG = '<HelpIcon className="sidebar__icon" aria-hidden="true" />';
const NEW_TAG = '<InfoIcon className="sidebar__icon" aria-hidden="true" />';
// A path only InfoIcon draws (its "i" stem), and one only HelpIcon draws (the "?" dot is shared, the curve isn't).
const INFO_PATH = 'path[d="M8 7.25v4"]';
const HELP_PATH = 'path[d^="M6.25 6.25"]';

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let file = "";
let original = "";
let line = 0;

test.beforeEach(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-icon-swap-");
  file = join(app, "src", "layout", "Sidebar.tsx");
  original = readFileSync(file, "utf8");
  expect(original).toContain(OLD_IMPORT);
  expect(original).toContain(OLD_TAG);
  line = original.split("\n").findIndex((l) => l.trim() === "<button") + 1;
  expect(line).toBeGreaterThan(0);
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  inspa = undefined;
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function openTab(page: Page, name: string): Promise<void> {
  const tab = page.getByRole("tab", { name });
  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test("select the Help button → Swap icon… → pick InfoIcon → code + hot reload → one History step → Undo", async ({ page }) => {
  test.setTimeout(180_000);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const status = page.locator('[role="status"][data-state]');
  const frame = page.frameLocator(APP_FRAME);
  const toggle = frame.getByRole("button", { name: "Help" });
  const icon = frame.locator("svg.sidebar__icon");

  const picker = await test.step("select the Help button → Inspector → Swap icon…", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(toggle).toBeVisible({ timeout: 30_000 }));
    await expect(icon.locator(HELP_PATH)).toHaveCount(1);
    await selectInApp(page, toggle, `Sidebar.tsx:${line}`);
    await openTab(page, "Design");
    const swap = page.getByTestId("inspector-swap-icon");
    await expect(swap).toBeVisible({ timeout: 15_000 });
    await swap.click();
    const picker = page.getByTestId("icon-picker");
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId("icon-picker-current")).toContainText("<HelpIcon> from ../components/icons/HelpIcon.js");
    return picker;
  });

  await test.step("the picker lists the demo's icons with previews; the current one is disabled; search narrows", async () => {
    const choices = picker.getByTestId("icon-picker-choice");
    await expect(choices).toHaveCount(3, { timeout: 15_000 });
    await expect(choices.filter({ hasText: "current" })).toBeDisabled();
    await expect(choices.filter({ hasText: "DownloadIcon" })).toBeEnabled();
    const preview = choices.filter({ hasText: "InfoIcon" }).locator("img");
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 15_000 }).toBe(true);
    await picker.getByRole("searchbox", { name: "Search icons" }).fill("info");
    await expect(choices).toHaveCount(1);
    expect(readText(file)).toBe(original);
  });

  await test.step("pick InfoIcon → the tag and import change (props kept), no agent, hot reload shows it", async () => {
    await picker.getByTestId("icon-picker-choice").filter({ hasText: "InfoIcon" }).click();
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(picker).toBeHidden();
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(original.replace(OLD_IMPORT, NEW_IMPORT).replace(OLD_TAG, NEW_TAG));
    expect(git(app, "status", "--porcelain", "--untracked-files=all").trim()).toBe("M src/layout/Sidebar.tsx");
    expect(agentCalls).toEqual([]);
    await expectInApp(page, () => expect(icon.locator(INFO_PATH)).toHaveCount(1, { timeout: 20_000 }));
  });

  await test.step("History has the step; Undo restores the old icon in code and on the canvas", async () => {
    await openTab(page, "Changes");
    await expect(page.getByTestId("history-step-1")).toContainText("Swapped icon HelpIcon → InfoIcon");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe("");
    await expectInApp(page, () => expect(icon.locator(HELP_PATH)).toHaveCount(1, { timeout: 20_000 }));
  });
});
