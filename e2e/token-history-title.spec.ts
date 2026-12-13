// Playwright project `token-history-title` (derived from this file, see e2e/projects.mjs): a token edit's History
// step (#1937, master doc › PM-Specs-TK, TK-2 user flow), on the tokens-cssvars fixture with the fake agent:
// - a dark brand-500 edit from the Design system sheet is one step, titled "Changed token brand-500 (dark)";
// - the title carries no values; the opened change still shows the old and new value;
// - one Undo takes it back: the tokens file is as it was.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const FILE = "src/tokens.css";
const OLD = "#748ffc";
const NEW = "#5c7cfa";
const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-token-history-title-", join(product, "e2e", "fixtures", "tokens-cssvars"));
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();

test("a dark brand-500 edit reads 'Changed token brand-500 (dark)' in History, with one undo", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });

  // Mark menu › Design system › Tokens › brand-500, a new Dark value, Keep.
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-system").click();
  const sheet = page.getByTestId("system-sheet");
  await expect(sheet).toBeVisible();
  const row = sheet.getByTestId("system-token").filter({ has: page.locator(".ed-sys-name", { hasText: /^brand-500$/ }) });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const detail = sheet.getByTestId("system-token-detail");
  await detail.getByLabel("--color-brand-500 Dark", { exact: true }).fill(NEW);
  await sheet.getByTestId("system-token-keep").click();
  await expect.poll(() => git("diff", "--numstat").trim(), { timeout: 20_000 }).toBe(`1\t1\t${FILE}`);
  expect(git("diff", "-U0", "--", FILE)).toMatch(new RegExp(`^\\+\\s+--color-brand-500: ${NEW};$`, "m"));

  // History: one turn, titled by the token and its mode, no values in the title.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-turns-count")).toContainText("1 turn", { timeout: 15_000 });
  const entry = page.getByTestId("history-entry");
  await expect(entry).toHaveCount(1, { timeout: 15_000 });
  const title = entry.locator(".ed-turn-prompt");
  await expect(title).toHaveText("Changed token brand-500 (dark)");
  await expect(title).not.toContainText(OLD);
  await expect(title).not.toContainText(NEW);
  await page.screenshot({ path: info.outputPath("history-title.png") });

  // The opened change keeps the values.
  await entry.getByTestId("history-open-change").first().click();
  const opened = page.getByTestId("history-change-opened");
  await expect(opened).toBeVisible();
  await expect(opened.getByTestId("history-style")).toContainText(NEW, { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("history-change.png") });

  // One undo puts the file back.
  await opened.getByTestId("history-revert-change").click();
  await expect.poll(() => git("diff", "--numstat").trim(), { timeout: 20_000 }).toBe("");
});
