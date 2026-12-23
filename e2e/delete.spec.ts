// Deleting what the designer made, on the React Router fixture with the fake agent: a page goes from this design only,
// says what still links to it, and comes back with Undo; a prototype, a version and a chat go from where they are listed;
// a component the pages use stays; deleting the open design goes back to the original app. The user's folder never changes.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, git, killTree, makeDemoCopy, openDesign, product, removeDir, startInspa } from "./helpers";

test.describe.configure({ mode: "default" });
test.use({ actionTimeout: 60_000 });
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-delete-", join(product, "e2e", "fixtures", "react-router-app"));
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});
test.beforeEach(async ({ page }) => {
  test.setTimeout(400_000);
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(frame(page, "/projects")).toBeVisible({ timeout: 60_000 });
});
test.afterEach(() => expect(git(app, "status", "--short")).toBe(""));

const frame = (page: Page, route: string) => page.locator(`[data-testid="editor-frame"][aria-label$=", ${route}"]`).first();
const code = () => readFileSync(join(designDir(app), "src/App.tsx"), "utf8");
const toast = (page: Page, text: string) => page.getByText(text, { exact: true });
async function more(page: Page, row: string, button: string, item: string) {
  await page.getByTestId(row).first().hover();
  await page.getByTestId(row).first().locator("xpath=..").getByTestId(button).click();
  await page.getByRole("menuitem", { name: item }).click();
}
async function say(page: Page, text: string) {
  await page.getByTestId("composer-input").fill(text);
  await page.keyboard.press("Enter");
}

test("a page goes from a new design, not from the app, and Undo brings it back where it stood", async ({ page }) => {
  await page.getByTestId("rail-screens").click();
  const row = page.locator('[data-testid="screens-row"][title$="/reports"]');
  await row.hover();
  await row.locator("xpath=..").getByTestId("screens-more").click();
  await page.getByRole("menuitem", { name: "Delete page" }).click();
  await expect(page.getByTestId("editor-confirm")).toContainText("starts a new design without the page");
  await expect(page.getByTestId("editor-confirm")).toContainText("links to it");
  const at = await frame(page, "/reports").getAttribute("data-frame");
  await page.getByTestId("editor-confirm-ok").click();
  await expect(frame(page, "/reports")).toHaveCount(0, { timeout: 90_000 });
  await expect(page.getByTestId("editor-session")).toHaveText("New design", { timeout: 30_000 });
  expect(code()).not.toContain("ReportsPage");
  expect(existsSync(join(designDir(app), "src/screens/ReportsPage.tsx"))).toBe(false);
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect(frame(page, "/reports")).toBeVisible({ timeout: 30_000 });
  expect(await frame(page, "/reports").getAttribute("data-frame")).toBe(at);
  expect(code()).toContain("ReportsPage");
});

test("a prototype goes from the Pages list with no question, and Undo brings it back", async ({ page }) => {
  await page.getByTestId("composer-where").click();
  await page.getByTestId("composer-where-prototype").click();
  await say(page, "A page for refunds");
  const steps = page.locator('[data-frame^="proto:"]');
  await expect(steps.first()).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("rail-screens").click();
  await more(page, "prototype-row", "prototype-more", "Delete prototype");
  await expect(steps).toHaveCount(0, { timeout: 30_000 });
  const drafts = join(designDir(app), "inspa/drafts");
  const made = () => (existsSync(drafts) ? readdirSync(drafts).filter((d) => existsSync(join(drafts, d, "prototype.json"))) : []);
  expect(made()).toEqual([]);
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect(steps.first()).toBeVisible({ timeout: 30_000 });
  expect(made()).toHaveLength(1);
});

test("a version goes from its chat, stays gone after a reload, and comes back with Undo", async ({ page }) => {
  await page.getByTestId("chat-new").first().click();
  const app = frame(page, "/projects").locator("iframe.ed-app");
  await expect(app).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(async () => {
    await page.keyboard.press("e");
    await app
      .contentFrame()
      .locator("h1")
      .click({ modifiers: ["ControlOrMeta"], timeout: 5000 });
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "h1", { timeout: 3000 });
  }).toPass({ timeout: 60_000 });
  await say(page, "Try three versions of this header");
  const rows = page.getByTestId("run-option");
  await expect(rows).toHaveCount(3, { timeout: 120_000 });
  const drawn = page.locator('[data-testid="editor-frame"][data-frame^="option-"]');
  const all = await drawn.count();
  const drop = async () => {
    await rows.nth(1).hover();
    await page.getByTestId("run-option-more").nth(1).click();
    await page.getByRole("menuitem", { name: "Delete version" }).click();
    await expect(rows).toHaveCount(2);
  };
  await drop();
  await expect(drawn).toHaveCount(all - 1);
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect(rows).toHaveCount(3);
  await expect(drawn).toHaveCount(all);
  await drop();
  await page.reload();
  await expect(rows).toHaveCount(2, { timeout: 60_000 });
  await expect(drawn).toHaveCount(all - 1);
  await page.getByTestId("run-option-none").click();
});

test("a chat goes after a question, and what it changed stays", async ({ page }) => {
  await page.getByTestId("chat-new").first().click();
  await say(page, "Tidy this page");
  // How it ends is not what this is about.
  await expect(page.getByTestId("chat-entry").last()).not.toHaveAttribute("data-status", /working|queued/, { timeout: 90_000 });
  const before = code();
  await page.getByTestId("chat-list-open").click();
  const rows = page.getByTestId("chat-row");
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  await more(page, "chat-row", "chat-more", "Delete chat");
  await expect(page.getByTestId("editor-confirm")).toContainText("The changes made in it stay in your design.");
  await page.getByTestId("editor-confirm-ok").click();
  await expect(rows).toHaveCount(n - 1);
  await page.reload();
  await page.getByTestId("chat-list-open").click();
  await expect(rows).toHaveCount(n - 1, { timeout: 30_000 });
  expect(code()).toBe(before);
});

test("deleting the open design says what goes and opens the original app", async ({ page }) => {
  await openDesign(baseUrl, "Calmer header");
  await page.reload();
  await expect(page.getByTestId("editor-session")).toHaveText("Calmer header", { timeout: 60_000 });
  await page.getByTestId("editor-session").click();
  await page.getByTestId("designs-delete").click();
  await expect(page.getByTestId("editor-confirm")).toContainText("The original app opens.");
  await page.getByTestId("editor-confirm-ok").click();
  await expect(toast(page, "Deleted Calmer header")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-session")).toHaveText("Original app", { timeout: 60_000 });
  expect(readdirSync(join(app, ".inspa/worktrees/designs"))).not.toContain("calmer-header");
  await expect(frame(page, "/projects")).toBeVisible({ timeout: 60_000 });
});
