// Playwright project `grid-controls` (derived from this file, see e2e/projects.mjs): Inspector grid controls (#429): summary grid → Columns 3 → 2 → Apply → History + layout; a card → Span 2 → Apply; starts `inspa` itself
//
// E2E for the Inspector's grid controls (#429), with the fake agent: select the demo's summary
// grid (`.invoice-summary`, 3 equal columns) → Inspector → Layout shows Columns 3 → Fewer columns
// previews 2 columns live → Apply styles → the source gets `repeat(2, minmax(0, 1fr))`, History has
// the step and the frame lays the cards out in 2 columns → select a card → Column span 2 → Apply →
// the card spans the whole row.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-grid-controls-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("grid controls: Columns 3 → 2 → Apply → History + layout; a card spans 2", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const lines = original.split("\n");
  const gridLine = lines.findIndex((l) => l.includes('<div className="invoice-summary">')) + 1;
  const cardLine = lines.findIndex((l) => l.includes('<div className="invoice-summary__item">')) + 1;
  expect(gridLine).toBeGreaterThan(0);
  expect(cardLine).toBeGreaterThan(gridLine);
  const frame = page.frameLocator(APP_FRAME);
  const grid = frame.locator(".invoice-summary");
  const card = frame.locator(".invoice-summary__item").first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const columns = () => grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  const cardSpansRow = () =>
    card.evaluate((el) => Math.abs(el.getBoundingClientRect().width - el.parentElement!.getBoundingClientRect().width) < 2);

  await test.step("select the summary grid (in the gap between its cards): Columns shows 3", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(grid).toBeVisible({ timeout: 30_000 }));
    await grid.scrollIntoViewIfNeeded();
    const cardBox = await card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const g = el.parentElement!.getBoundingClientRect();
      return { x: r.right - g.left, h: r.height };
    });
    // Click 8px right of the first card, near its bottom: inside the 16px column gap, so the grid itself is hit.
    await expect(async () => {
      await grid.click({ position: { x: cardBox.x + 8, y: cardBox.h - 4 } });
      await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${gridLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await openPanel(page, "inspector");
    await expect(panel.getByTestId("grid-controls")).toBeVisible();
    await expect(panel.getByTestId("grid-columns-count")).toHaveText("3");
    await expect(panel.getByTestId("token-column-gap")).toHaveText("--space-4");
    expect(await columns()).toBe(3);
  });

  await test.step("Fewer columns: 2 columns preview live, nothing written yet", async () => {
    await panel.getByRole("button", { name: "Fewer columns" }).click();
    await expect(panel.getByTestId("grid-columns-count")).toHaveText("2");
    await expect(panel.getByLabel("Columns template")).toHaveValue("repeat(2, minmax(0, 1fr))");
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect.poll(columns).toBe(2);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Apply styles → the grid's line gets the 2-column template; History has the step", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/billing/InvoicesPage.tsx"]);
    const after = readText(file).split("\n");
    const changed = after.flatMap((l, i) => (l === lines[i] ? [] : [i + 1]));
    expect(changed).toEqual([gridLine]);
    expect(after[gridLine - 1]).toContain('gridTemplateColumns: "repeat(2, minmax(0, 1fr))"');
    await expect(grid).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(columns, { timeout: 20_000 }).toBe(2), 75_000);
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toBeVisible();
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });

  await test.step("select the first card: Column span 1 of 2 → 2 → Apply → it spans the row", async () => {
    // The selection chip is on the Prompt tab; click the card's padding so the card itself is hit.
    await openPanel(page, "prompt");
    await expect(async () => {
      await card.click({ position: { x: 4, y: 4 } });
      await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${cardLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await openPanel(page, "inspector");
    await expect(panel.getByTestId("grid-column-span")).toHaveText("1");
    expect(await cardSpansRow()).toBe(false);
    await panel.getByRole("button", { name: "Larger column span" }).click();
    await expect(panel.getByTestId("grid-column-span")).toHaveText("2");
    await expect(panel.getByRole("button", { name: "Larger column span" })).toBeDisabled();
    await expect.poll(cardSpansRow).toBe(true);
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(readText(file).split("\n")[cardLine - 1]).toContain('gridColumn: "span 2"');
    await expectInApp(page, () => expect.poll(cardSpansRow, { timeout: 20_000 }).toBe(true), 75_000);
  });
});
