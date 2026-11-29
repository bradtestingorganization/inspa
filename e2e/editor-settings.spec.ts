// The new editor's Settings sheet (#586, master doc › E12 SF-1, C10) on examples/ledgerly, behind `?editor=2`:
//   1. ⌘, opens Settings as a Medium sheet (720 px wide, at most 80% tall); Esc closes it with focus back on the opener.
//   2. The mark menu's Connections opens Settings on Connections, and Copy puts the exact MCP command on the clipboard.
//   3. No git words in any section while "I ship code" is off.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-settings-");
  seedWorkspace(app);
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
}

test("⌘, opens Settings as a Medium sheet; Esc closes it and focus goes back to the opener", async ({ page }) => {
  await open(page);
  const mark = page.getByTestId("editor-mark");
  await mark.focus();
  await page.keyboard.press("ControlOrMeta+Comma");
  const sheet = page.getByTestId("editor-settings");
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute("aria-modal", "true");
  const b = await sheet.boundingBox();
  expect(b!.width).toBe(720);
  expect(b!.height).toBeLessThanOrEqual(900 * 0.8);
  await expect(sheet.locator(".e-sheet-h")).toHaveCSS("height", "56px");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(mark).toBeFocused();
});

test("mark menu › Connections opens Settings on Connections; Copy puts the MCP command on the clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-connections").click();
  await expect(page.getByTestId("editor-settings-connections")).toBeVisible();
  await expect(page.getByTestId("editor-settings-tab-connections")).toHaveAttribute("aria-current", "page");
  await page.getByTestId("editor-conn-mcp-copy").click();
  await expect(page.getByTestId("editor-conn-mcp-copy")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("claude mcp add inspa -- inspa mcp");
});

test("no git words in Settings while I ship code is off", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+Comma");
  const git = /\b(PR|pull request|branch|commit|push|merge|rebase|diff|repo)\b/i;
  for (const id of ["general", "appearance", "agents", "connections", "shortcuts"]) {
    await page.getByTestId(`editor-settings-tab-${id}`).click();
    await expect(page.getByTestId(`editor-settings-${id}`)).toBeVisible();
    const text = ((await page.getByTestId("editor-settings").textContent()) ?? "").replace("Shows code words, Open pull request, Push and the terminal.", "");
    expect(text, id).not.toMatch(git);
  }
});

test("Appearance › Theme: Dark pins the editor's <html> dark and survives a reload; System follows the OS again", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.getByTestId("editor-settings-tab-appearance").click();
  await expect(page.getByTestId("editor-settings-theme-system")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("editor-settings-theme-dark").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.getByTestId("editor-settings-tab-appearance").click();
  await expect(page.getByTestId("editor-settings-theme-dark")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("editor-settings-theme-system").click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
});
