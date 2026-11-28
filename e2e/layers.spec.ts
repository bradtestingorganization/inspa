// E2E for finding a layer (#350), with the fake agent: Ctrl+F opens Layers and focuses the filter,
// typing `StatusPill` narrows the tree, Enter selects the first match on the canvas.
// And Layers reorder (#418, #425): Alt+Shift+Down on the Export row, or dragging the New invoice row onto
// Export's top edge, swaps the two <Button>s in InvoicesPage.tsx (no agent), the canvas hot-reloads in the
// new order, and Undo restores the file.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, panelTab, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-layers-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString(); // canvas home is "/" (#327)
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("find a layer: Ctrl+F, type StatusPill, Enter selects it", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(inspaUrl);
  const frame = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
  // Start on another tab so the shortcut has to open Layers.
  await openPanel(page, "pages");
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+f");
  await expect(panelTab(page, "layers")).toHaveAttribute("aria-selected", "true");
  const find = page.getByRole("searchbox", { name: "Find layer" });
  await expect(find).toBeFocused();
  const tree = page.getByRole("tree", { name: "Page layers" });
  await expect(tree.getByRole("treeitem", { name: "InvoiceTable", exact: true })).toBeVisible({ timeout: 15_000 });

  await find.fill("StatusPill");
  await expect(page.getByTestId("layers-find-count")).toContainText(/\d+ match/);
  // The pills sit deep in the table (collapsed by default); the filter opens their path.
  await expect(tree.locator('[data-match="true"]').first()).toHaveAttribute("aria-label", "StatusPill");
  await expect(tree.locator('[data-match="true"]').first()).toBeVisible();
  await find.press("Enter");
  await expect(page.getByTestId("selection-chip")).toContainText("<StatusPill>", { timeout: 15_000 });
  await expect(tree.locator('[data-match="true"]').first()).toHaveAttribute("aria-selected", "true");

  // Text inside a component instance (#350): the pill's row is labelled "StatusPill", but its text finds it.
  await find.fill("Overdue");
  await expect(page.getByTestId("layers-find-count")).toContainText(/[1-9]\d* match/);
  const hit = tree.locator('[data-match="true"]').first();
  // The row's name carries the visible text hit too (label in name, #1004).
  await expect(hit).toHaveAttribute("aria-label", /^StatusPill “.*Overdue.*”$/);
  await expect(hit.getByTestId("layer-text-hit")).toContainText("Overdue");
  await find.press("Enter");
  await expect(page.getByTestId("selection-chip")).toContainText("<StatusPill>", { timeout: 15_000 });
  await expect(hit).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator(".pill--overdue").first()).toBeVisible();
});

/** Open the editor, select `name` on the canvas, switch to Layers; returns what the reorder tests need. */
async function openLayersOn(page: Page, name: "Export" | "New invoice") {
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readText(file);
  const lineOf = (label: string) => original.split("\n").findIndex((l) => l.includes(`>${label}</Button>`)) + 1;
  const exportLine = lineOf("Export");
  const newLine = lineOf("New invoice");
  expect(exportLine).toBeGreaterThan(0);
  expect(newLine).toBe(exportLine + 1);
  // The agent must not run for a move.
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(new URL(req.url()).pathname) && req.method() === "POST") agentCalls.push(req.url());
  });
  await page.goto(inspaUrl);
  const frame = page.frameLocator(APP_FRAME);
  const exportButton = frame.getByRole("button", { name: "Export" });
  const newButton = frame.getByRole("button", { name: "New invoice" });
  await expectInApp(page, () => expect(exportButton).toBeVisible({ timeout: 30_000 }));
  await selectInApp(page, name === "Export" ? exportButton : newButton, `InvoicesPage.tsx:${name === "Export" ? exportLine : newLine}`);
  await openPanel(page, "layers");
  const tree = page.getByRole("tree", { name: "Page layers" });
  const row = (line: number) => tree.locator(`[role="treeitem"][title="<Button> src/billing/InvoicesPage.tsx:${line}"]`);
  await expect(row(name === "Export" ? exportLine : newLine)).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
  const exportFirst = (code: string) => {
    const a = code.indexOf(">Export</Button>");
    const b = code.indexOf(">New invoice</Button>");
    return a < 0 || b < 0 ? null : a < b; // null: mid-write
  };
  expect(exportFirst(original)).toBe(true);
  const canvasExportFirst = async () => (await exportButton.boundingBox())!.x < (await newButton.boundingBox())!.x;
  return { file, original, exportLine, newLine, row, exportFirst, canvasExportFirst, agentCalls };
}

/** The file is swapped (only those two lines), one move step, the canvas follows; Undo restores both. */
async function expectSwappedThenUndo(page: Page, o: Awaited<ReturnType<typeof openLayersOn>>, message: string) {
  await expect.poll(() => o.exportFirst(readText(o.file)), { timeout: 30_000 }).toBe(false);
  const moved = readText(o.file);
  expect(moved.split("\n").sort()).toEqual(o.original.split("\n").sort());
  const status = page.getByRole("status").first();
  await expect(status).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(status).toContainText(message);
  expect(o.agentCalls).toEqual([]);
  await expectInApp(page, () => expect.poll(o.canvasExportFirst, { timeout: 20_000 }).toBe(false));

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(o.file), { timeout: 60_000 }).toBe(o.original);
  await expectInApp(page, () => expect.poll(o.canvasExportFirst, { timeout: 20_000 }).toBe(true));
}

test("#418: Alt+Shift+Down on the Export row moves it after New invoice; Undo restores it", async ({ page }) => {
  test.setTimeout(180_000);
  const o = await openLayersOn(page, "Export");
  const exportRow = o.row(o.exportLine);
  await exportRow.focus();
  await exportRow.press("Alt+Shift+ArrowDown");
  await expectSwappedThenUndo(page, o, "Move <Button> after <Button>");
});

test("#418: drag the New invoice row onto Export's top edge moves it before Export; Undo restores it", async ({ page }) => {
  test.setTimeout(180_000);
  const o = await openLayersOn(page, "New invoice");
  const source = o.row(o.newLine);
  const target = o.row(o.exportLine);
  await expect(target).toBeVisible();
  await expect(target).toHaveAttribute("draggable", "true");
  await source.hover();
  await page.mouse.down();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 3, { steps: 5 });
  await expect(target).toHaveAttribute("data-drop", "before");
  await page.mouse.up();
  await expectSwappedThenUndo(page, o, "Move <Button> before <Button>");
});
