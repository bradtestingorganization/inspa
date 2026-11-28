// Playwright project `replace-text` (derived from this file, see e2e/projects.mjs): find and replace text (#402): "Invoices" → "Bills" in two files as one step → canvas → Undo; starts `inspa` itself
//
// E2E for find and replace text (#402): ⌘K "Find and replace text", find "Invoices" (Match case,
// Whole word) → the matches list the page title (InvoicesPage.tsx) and the sidebar label
// (Sidebar.tsx) → Replace N → both files change with no agent call → the canvas hot-reloads with
// both → one History step → one Undo restores both files.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-replace-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("replace a word in two files as one step, see both on the canvas, Undo restores both", async ({ page }) => {
  test.setTimeout(180_000);
  const pageFile = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const navFile = join(tmp, "src", "layout", "Sidebar.tsx");
  const pageOriginal = readFileSync(pageFile, "utf8");
  const navOriginal = readFileSync(navFile, "utf8");
  expect(pageOriginal).toContain('title="Invoices"');
  expect(navOriginal).toContain('label: "Invoices"');
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/edit") && req.method() === "POST") agentCalls.push(req.url());
  });

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const title = app.getByRole("heading", { level: 1, name: "Invoices" });
  const navLink = app.getByRole("navigation", { name: "Main" }).getByText("Invoices", { exact: true });
  await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
  await expectInApp(page, () => expect(navLink).toBeVisible({ timeout: 30_000 }));

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.keyboard.type("find and replace");
  await expect(palette.getByRole("option", { selected: true })).toContainText("Find and replace text");
  await page.keyboard.press("Enter");

  const panel = page.getByTestId("replace-text");
  await expect(panel).toBeVisible();
  await panel.getByLabel("Find", { exact: true }).fill("Invoices");
  await panel.getByLabel("Match case").check();
  await panel.getByLabel("Whole word").check();
  const rows = panel.getByTestId("replace-match");
  await expect(rows.filter({ hasText: "src/billing/InvoicesPage.tsx:28" })).toHaveCount(1, { timeout: 30_000 });
  const navLine = navOriginal.split("\n").findIndex((l) => l.includes('label: "Invoices"')) + 1;
  await expect(rows.filter({ hasText: `src/layout/Sidebar.tsx:${navLine}` })).toHaveCount(1);
  // Identifiers, imports and class names (InvoicesPage, ./InvoicesPage.js, "/invoices") are never listed.
  await expect(rows.filter({ hasText: "App.tsx" })).toHaveCount(0);
  const count = await rows.count();

  // Hovering a row outlines an element that renders it (no error, the canvas stays up).
  await rows.filter({ hasText: "src/billing/InvoicesPage.tsx:28" }).hover();

  await panel.getByLabel("Replace", { exact: true }).fill("Bills");
  await expect(panel.getByTestId("replace-apply")).toHaveText(`Replace ${count}`);
  await panel.getByTestId("replace-apply").click();
  await expect(panel.getByTestId("replace-note")).toContainText('Replace "Invoices" → "Bills"', { timeout: 60_000 });

  await expect.poll(() => readText(pageFile), { timeout: 30_000 }).toContain('title="Bills"');
  await expect.poll(() => readText(navFile)).toBe(navOriginal.replace('label: "Invoices"', 'label: "Bills"'));
  expect(readText(pageFile)).not.toContain('title="Invoices"');
  expect(agentCalls).toEqual([]); // no agent
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Bills" })).toBeVisible({ timeout: 20_000 }));
  await expectInApp(page, () => expect(app.getByRole("navigation", { name: "Main" }).getByText("Bills", { exact: true })).toBeVisible({ timeout: 20_000 }));

  await openPanel(page, "history");
  const step = page.getByTestId("history-step-1");
  await expect(step).toContainText('Replace "Invoices" → "Bills"');
  await expect(page.getByTestId("history-step-2")).toHaveCount(0);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(pageFile), { timeout: 60_000 }).toBe(pageOriginal);
  await expect.poll(() => readText(navFile), { timeout: 10_000 }).toBe(navOriginal);
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible({ timeout: 20_000 }));
});
