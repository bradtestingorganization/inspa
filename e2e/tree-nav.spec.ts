// E2E for keyboard tree navigation (#504), on examples/invoices: select a table cell on the canvas,
// `\` selects its row, Enter returns to the row's first cell, Tab moves to the next cell, Shift+Tab
// back. Typing in the prompt is unaffected. The keys reach the UI from inside the app frame (the
// overlay forwards them), exactly as a designer presses them after clicking on the canvas.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-tree-nav-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Shift+Enter selects the row, Enter its first cell, Tab / Shift+Tab the next / previous cell", async ({ page }) => {
  test.setTimeout(120_000);
  const lines = readFileSync(join(app, "src", "billing", "InvoiceTable.tsx"), "utf8").split("\n");
  const lineOf = (needle: string, from = 0) => lines.findIndex((l, i) => i >= from && l.includes(needle)) + 1;
  const row = lineOf("<tr key={inv.id}>");
  const firstCell = lineOf("<td>", row);
  const amountCell = lineOf('<td className="invoice-table__num">');
  expect(row > 0 && firstCell > row && amountCell > firstCell).toBeTruthy();
  const at = (line: number) => new RegExp(`InvoiceTable\\.tsx:${line}\\b`);

  await page.goto(inspaUrl);
  const frame = page.frameLocator(APP_FRAME);
  await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
  const chip = page.getByTestId("selection-chip");
  const tree = page.getByRole("tree", { name: "Page layers" });
  await openPanel(page, "layers");
  // Clicking the cell on the canvas leaves focus in the app frame: the overlay forwards the keys.
  await selectInApp(page, frame.locator("td.invoice-table__num").first(), "InvoiceTable.tsx");
  await expect(chip).toContainText(at(amountCell));
  // The Layers row follows the selection (wait for the page tree so the keys have something to walk).
  const selectedRow = tree.locator('[aria-selected="true"]');
  await expect(selectedRow).toHaveAttribute("aria-label", /^td\b/, { timeout: 15_000 });

  await page.keyboard.press("Shift+Enter"); // Ink v8: \\ is Peek, Shift+Enter selects the parent
  await expect(chip).toContainText(at(row), { timeout: 10_000 });
  await expect(selectedRow).toHaveAttribute("aria-label", /^tr\b/);
  await expect(selectedRow).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(chip).toContainText(at(firstCell), { timeout: 10_000 });
  await page.keyboard.press("Tab");
  await expect(chip).toContainText(at(amountCell), { timeout: 10_000 });
  await page.keyboard.press("Shift+Tab");
  await expect(chip).toContainText(at(firstCell), { timeout: 10_000 });
  await page.keyboard.press("Shift+Enter");
  await expect(chip).toContainText(at(row), { timeout: 10_000 });

  // Typing in the prompt is unaffected: \, Enter and Tab go to the text box, not the selection.
  const prompt = page.getByLabel("Describe the change");
  await prompt.click();
  await page.keyboard.type("a\\b");
  await page.keyboard.press("Enter");
  // Enter sent "a\b" as a prompt (the composer empties as the edit starts, #733), not the selection.
  await expect(page.getByTestId("thread-prompt").last()).toHaveText("a\\b", { timeout: 10_000 });
  await expect(chip).toContainText(at(row));
  await page.keyboard.press("Tab");
  await expect(prompt).not.toBeFocused();
  await expect(chip).toContainText(at(row));
});
