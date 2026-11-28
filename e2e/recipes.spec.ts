// Playwright project `recipes` (derived from this file, see e2e/projects.mjs): prompt recipes (#295, #396): recipes in the temp copy's inspa.config.json → chip and ⌘K fill the prompt → fake agent edits → History; starts `inspa` itself
//
// E2E for prompt recipes (#295, v3 criterion 7; ticket #396), with the fake agent. The spec writes two
// recipes into its temp copy's inspa.config.json, then: select the table's Customer header → the
// "Header pop" chip under the prompt fills the prompt → Apply → the fake agent's edit lands; select
// New invoice → ⌘/Ctrl+K → "Recipe: Quiet button" fills the prompt → Apply → that edit lands too.
// History lists both steps, each titled by its recipe's prompt.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

const HEADER = { name: "Header pop", prompt: "Header pop: make this header stand out" };
const QUIET = { name: "Quiet button", prompt: "Quiet button: tone this button down" };

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-recipes-");
  writeFileSync(join(app, "inspa.config.json"), `${JSON.stringify({ recipes: [HEADER, QUIET] }, null, 2)}\n`);
  git(app, "add", "-A");
  git(app, "commit", "-q", "-m", "recipes", "--no-gpg-sign");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("a recipe chip and the ⌘K recipe each fill the prompt → the fake agent's edit lands → History names them", async ({ page }) => {
  test.setTimeout(150_000);
  const tableFile = join(app, "src", "billing", "InvoiceTable.tsx");
  const pageFile = join(app, "src", "billing", "InvoicesPage.tsx");
  const tableBefore = readFileSync(tableFile, "utf8");
  const pageBefore = readFileSync(pageFile, "utf8");
  const newLine = pageBefore.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(newLine).toBeGreaterThan(0);

  const frame = page.frameLocator(APP_FRAME);
  const header = frame.getByRole("columnheader", { name: "Customer" });
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const input = page.getByLabel("Describe the change");
  const recipes = page.getByTestId("recipes");
  const status = page.locator('[role="status"][data-state]').first();

  await test.step("the demo's recipes show as chips under the prompt", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(header).toBeVisible({ timeout: 30_000 }));
    await expect(recipes.getByRole("button", { name: HEADER.name })).toBeVisible({ timeout: 30_000 });
    await expect(recipes.getByRole("button", { name: QUIET.name })).toBeVisible();
    // The recipes that ship with Inspa are behind "More recipes" (#1381), each with its scope; one
    // that expects an element waits for a selection.
    const builtIn = recipes.locator("[data-built-in]");
    await expect(builtIn).toHaveCount(0);
    await recipes.getByRole("button", { name: "More recipes" }).click();
    await expect(builtIn).toHaveText(["Critique this screenScreen", "Add the empty stateScreen", "Make it match the systemElement"]);
    await expect(recipes.getByRole("button", { name: "Make it match the system" })).toBeDisabled();
    await expect(recipes.getByRole("button", { name: "Add the empty state" })).toBeEnabled();
    await recipes.getByRole("button", { name: "Fewer recipes" }).click();
    await expect(builtIn).toHaveCount(0);
  });

  await test.step("Customer header → Header pop chip → Apply → the edit lands", async () => {
    await selectInApp(page, header, "<InvoiceTable>");
    await recipes.getByRole("button", { name: HEADER.name }).click();
    await expect(input).toHaveValue(HEADER.prompt);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => readText(tableFile), { timeout: 30_000 }).not.toBe(tableBefore);
    expect(readText(tableFile)).toContain('data-inspa-edit="a"');
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/billing/InvoiceTable.tsx"]);
  });

  await test.step("New invoice → ⌘/Ctrl+K → Recipe: Quiet button → Apply → the edit lands", async () => {
    await selectInApp(page, newBtn, `InvoicesPage.tsx:${newLine}`);
    // Focus is in the app frame: the overlay forwards ⌘/Ctrl+K to the UI.
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("recipe quiet");
    await expect(palette.getByRole("option", { selected: true })).toContainText(`Recipe: ${QUIET.name}`);
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(input).toHaveValue(QUIET.prompt);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => readText(pageFile), { timeout: 30_000 }).not.toBe(pageBefore);
    expect(readText(pageFile).split("\n")[newLine - 1]).toContain("data-inspa-edit=");
  });

  await test.step("History: one step per recipe, titled by its prompt", async () => {
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toContainText(HEADER.prompt);
    await expect(page.getByTestId("history-step-2")).toContainText(QUIET.prompt);
  });
});
