// Playwright project `duplicate-delete` (derived from this file, see e2e/projects.mjs): duplicate and delete (#381): Export → ⌘D copies its JSX → the copy is selected → Delete → file back → Undo steps; starts `inspa` itself
//
// E2E for duplicate and delete (#381), with the fake agent: select the toolbar's "Export" button in
// the invoices demo → ⌘/Ctrl+D copies its JSX right after itself (one History step, no agent) and
// the copy is selected after hot reload → Delete removes the copy → the file is back to its original
// bytes. Undo then brings the copy back (each action is one step), and Undo again restores the file.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, panelTab, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-duplicate-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Export → ⌘D duplicates the JSX → the copy is selected → Delete removes it → file is back; Undo steps", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const exportLine = '            <Button variant="secondary">Export</Button>\n';
  const line = original.split("\n").findIndex((l) => l.includes('<Button variant="secondary">Export</Button>')) + 1;
  expect(line).toBeGreaterThan(0);
  const duplicated = original.replace(exportLine, exportLine + exportLine);
  const frame = page.frameLocator(APP_FRAME);
  const exports = frame.getByRole("button", { name: "Export" });
  const status = page.getByRole("status").first();

  await test.step("select Export", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(exports.first()).toBeVisible({ timeout: 30_000 }));
    await expect(exports).toHaveCount(1);
    await selectInApp(page, exports.first(), `InvoicesPage.tsx:${line}`);
  });

  await test.step("⌘/Ctrl+D → a copy right after it in the source, one History step, the copy selected", async () => {
    await page.keyboard.press("ControlOrMeta+d");
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(status).toContainText("Duplicated <Button>");
    expect(readText(file)).toBe(duplicated);
    await expectInApp(page, () => expect(exports).toHaveCount(2, { timeout: 20_000 }), 75_000);
    // The copy (the next line) is the selection after hot reload; like an insert, it opens the
    // Inspector. The selection chip is on the Prompt tab.
    await expect(panelTab(page, "inspector")).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
    await openPanel(page, "prompt");
    await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${line + 1}`, { timeout: 30_000 });
  });

  await test.step("Delete → the copy is gone and the file is byte-for-byte the original", async () => {
    // Focus on the canvas, so the overlay forwards the key (clicking the selected copy keeps it selected).
    await selectInApp(page, exports.nth(1), `InvoicesPage.tsx:${line + 1}`);
    await page.keyboard.press("Delete");
    await expect(status).toContainText("Deleted <Button>", { timeout: 60_000 });
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(original);
    expect(git(app, "status", "--porcelain")).toBe("");
    await expectInApp(page, () => expect(exports).toHaveCount(1, { timeout: 20_000 }), 75_000);
  });

  await test.step("Undo brings the copy back (one step each); Undo again restores the file", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(duplicated);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  });
});
