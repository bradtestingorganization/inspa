// Context (calls, references, briefs) on a copy of examples/ledgerly with INSPA_AGENT=fake: saving it starts no design and
// changes no code, a design's own stays with that design, and a run finds what it may read in the folder it works in.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

test.setTimeout(150_000);

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  app = makeDemoCopy(".e2e-editor-context-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const crumb = (page: Page) => page.getByTestId("editor-session");
const panel = (page: Page) => page.getByTestId("context");
const dialog = (page: Page) => page.getByTestId("context-dialog");
const item = (page: Page, title: string) => page.getByTestId("context-item").filter({ hasText: title });

test("context is saved for the project or one design, and a run reads both", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("rail-context").click();
  await expect(panel(page)).toContainText("Nothing saved yet");
  await expect(panel(page).getByText("For the whole project")).toHaveCount(0); // no design is open, so there is no choice
  await page.getByTestId("context-files").setInputFiles({
    name: "Kickoff call.vtt",
    mimeType: "text/vtt",
    buffer: Buffer.from("WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nAna: Overdue invoices come first.\n"),
  });
  await expect(item(page, "Kickoff call")).toContainText("Call transcript");
  await item(page, "Kickoff call").getByRole("button").first().click();
  await expect(dialog(page)).toContainText("Overdue invoices come first.");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+3"); // back to Chat
  await expect(page.getByTestId("composer-context")).toHaveText("Context · 1");
  await expect(crumb(page)).toHaveText("Original app");

  // The first change starts a design; what is added now is that design's, until it is moved.
  await page.getByTestId("composer-input").fill("Put overdue invoices first, as in @kick");
  await page.getByRole("option", { name: /Kickoff call/ }).click();
  await expect(page.getByTestId("composer-chip-context-Kickoff call")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(crumb(page)).not.toHaveText("Original app", { timeout: 60_000 });
  const copy = () => join(app, ".inspa/worktrees/designs", readdirSync(join(app, ".inspa/worktrees/designs"))[0]!, ".inspa/context");
  await expect.poll(() => existsSync(join(copy(), "Kickoff call.vtt")), { timeout: 60_000 }).toBe(true);

  await page.getByTestId("composer-context").click();
  await panel(page).getByRole("button", { name: "Write a note" }).click();
  await panel(page).getByLabel("Name").fill("Brief");
  await panel(page).getByLabel("Text", { exact: true }).fill("Keep it calm.");
  await panel(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(item(page, "Brief")).toHaveAttribute("data-in", "design");
  await expect(item(page, "Kickoff call")).toHaveAttribute("data-in", "project");
  await item(page, "Brief").hover();
  await item(page, "Brief").getByTestId("context-more").click();
  await page.getByRole("menuitem", { name: "Use in the whole project" }).click();
  await expect(item(page, "Brief")).toHaveAttribute("data-in", "project");
  await item(page, "Kickoff call").hover();
  await item(page, "Kickoff call").getByTestId("context-more").click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(item(page, "Kickoff call")).toHaveCount(0);

  await item(page, "Brief").getByTestId("context-more").click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await dialog(page).getByLabel("Text", { exact: true }).fill("Keep it calm and short.");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await item(page, "Brief").getByRole("button").first().click();
  await expect(dialog(page)).toContainText("Keep it calm and short.");
  await dialog(page).getByRole("button", { name: "Mention in chat" }).click();
  await expect(page.getByTestId("composer-chip-context-Brief")).toBeVisible();
  expect(git(app, "status", "--short")).toBe("");
});
