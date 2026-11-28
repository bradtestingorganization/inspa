// Playwright project `selection-colours` (derived from this file, see e2e/projects.mjs): Selection colours (#515): Customer header → Inspector Selection colours → preview → Apply rewrites one rule, no agent → Undo; starts `inspa` itself
//
// E2E for Selection colours (#515): select the invoice table's "Customer" header → Inspector →
// Selection colours lists the header's colours (from the overlay's scan of the real stylesheets) →
// choose --color-ink for --color-ink-muted → the header previews it live, nothing written, and the
// `.invoice-table__id` cells (same token, outside the selection) don't change → the shared
// `.invoice-table th` rule needs "Rewrite them too" → Apply rewrites only that rule, no agent → History has the step → Undo restores the file byte for byte.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, panelTab, pickInkSelect, readText, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-colours-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("swap a colour inside the selection: live preview, one step, Undo restores it", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.css");
  const original = readFileSync(file, "utf8");
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const app = page.frameLocator('iframe[title="Your app"]');
  const status = page.locator('.ip-status[role="status"][data-state]');
  const header = app.getByRole("columnheader", { name: "Customer" });
  const idCell = app.locator(".invoice-table__id").first();
  const colour = (loc: typeof header) => loc.evaluate((el) => getComputedStyle(el).color);

  await test.step("select the Customer header", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(header).toBeVisible({ timeout: 30_000 }));
    await expect(async () => {
      await header.click();
      await expect(page.getByTestId("selection-chip")).toContainText("InvoiceTable.tsx:14", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await openPanel(page, "inspector");
  });

  const section = page.getByTestId("selection-colours");
  const row = section.locator('li[data-colour="--color-ink-muted"]');
  const mutedHeader = await colour(header);
  const mutedId = await colour(idCell);

  await test.step("the section lists the header's colours; choosing one previews it inside the selection only", async () => {
    await expect(row).toContainText("use", { timeout: 30_000 });
    await expect(section.locator('li[data-colour="--color-surface-muted"]')).toBeVisible();
    await row.getByRole("button").first().click();
    await pickInkSelect(row, "Change to", "--color-ink");
    await expect.poll(() => colour(header), { timeout: 15_000 }).not.toBe(mutedHeader);
    expect(await colour(idCell)).toBe(mutedId);
    expect(readFileSync(file, "utf8")).toBe(original);
    // `.invoice-table th` also styles the other three headers: skipped unless the designer says so.
    await expect(row.getByTestId("colours-shared")).toHaveText("also used by 3 elements outside");
    const apply = row.getByRole("button", { name: "Apply", exact: true });
    await expect(apply).toBeDisabled();
    await row.getByLabel("Rewrite them too").check();
    await apply.click();
  });

  await test.step("Apply rewrites the header rule only, no agent", async () => {
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(status).toContainText("Selection colours");
    const after = readFileSync(file, "utf8");
    expect(after).toContain("  background: var(--color-surface-muted);\n  color: var(--color-ink);\n");
    expect(after).toMatch(/\.invoice-table__id \{\n {2}color: var\(--color-ink-muted\);/);
    expect(agentCalls).toEqual([]);
  });

  await test.step("History lists the step; Undo restores the file", async () => {
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("history-step-1")).toContainText("Selection colours", { timeout: 30_000 });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  });
});
