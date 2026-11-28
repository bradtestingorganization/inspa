// Playwright project `create-component` (derived from this file, see e2e/projects.mjs): Create component (#408, #467): the Due cell → DueCell.tsx + import + <DueCell inv={inv} /> → same due dates → Undo removes the file; starts `inspa` itself
//
// E2E for Create component from selection (#408, v3 criterion 7), no agent: select the first
// invoice row's Due cell (`<td>{formatDue(inv.due)}</td>` in InvoiceTable.tsx, inside the
// `.map`) → Create component… next to the selection chip → name it DueCell → src/components/DueCell.tsx
// exists and exports it, InvoiceTable.tsx imports it and renders `<DueCell inv={inv} />` → after
// hot reload every row shows the same due dates → History has the Component step → Undo removes
// the new file and restores InvoiceTable.tsx byte for byte.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, panelTab, readText, removeDir, selectInApp, startInspa, menuClick } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-create-component-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("create component: the Due cell → src/components/DueCell.tsx, used in its place → same page → Undo", async ({ page }) => {
  test.setTimeout(180_000);
  const table = join(app, "src", "billing", "InvoiceTable.tsx");
  const created = join(app, "src", "components", "DueCell.tsx");
  const original = readFileSync(table, "utf8");
  expect(existsSync(created)).toBe(false);
  const line = original.split("\n").findIndex((l) => l.includes("<td>{formatDue(inv.due)}</td>")) + 1;
  expect(line).toBeGreaterThan(0);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const frame = page.frameLocator(APP_FRAME);
  const rows = frame.locator("table.invoice-table tbody tr");
  const dueCell = rows.first().locator("td").nth(2);
  const dueDates = () => rows.evaluateAll((trs) => trs.map((tr) => tr.querySelectorAll("td")[2]?.textContent ?? ""));
  const status = page.locator('[role="status"][data-state]');
  let before: string[] = [];

  await test.step("select the first row's Due cell", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(dueCell).toBeVisible({ timeout: 30_000 }));
    before = await dueDates();
    expect(before.length).toBeGreaterThan(1);
    expect(before.every((d) => d.trim().length > 0)).toBe(true);
    await selectInApp(page, dueCell, `InvoiceTable.tsx:${line}`);
  });

  await test.step("Create component… → name it DueCell → Create component", async () => {
    await menuClick(page.getByRole("button", { name: "Create component…" }), "chip-more");
    const dialog = page.getByTestId("create-component");
    await expect(dialog).toBeVisible();
    // Proposals are the default now (they land in Scratch); this spec covers the straight-to-repo path.
    await expect(dialog).toContainText("Propose a component from <td>");
    await dialog.getByTestId("create-component-straight").check();
    await expect(dialog).toContainText("Create component from <td>");
    const name = dialog.getByLabel("Component name");
    // A name the project already has is refused before the server is asked.
    await name.fill("StatusPill");
    await expect(dialog.getByTestId("create-component-error")).toContainText("already exists", { timeout: 15_000 });
    await expect(dialog.getByRole("button", { name: "Create component" })).toBeDisabled();
    await name.fill("DueCell");
    await expect(dialog.getByTestId("create-component-error")).toHaveCount(0);
    expect(git(app, "status", "--porcelain")).toBe("");
    await dialog.getByRole("button", { name: "Create component" }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  });

  await test.step("DueCell.tsx exists; InvoiceTable.tsx imports and renders it; no agent", async () => {
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => existsSync(created), { timeout: 15_000 }).toBe(true);
    const component = readText(created);
    expect(component).toMatch(/export function DueCell\(/);
    expect(component).toContain("formatDue(inv.due)");
    const source = readText(table);
    expect(source).toContain('import { DueCell } from "../components/DueCell.js";');
    expect(source).toContain("<DueCell inv={inv} />");
    expect(source).not.toContain("<td>{formatDue(inv.due)}</td>");
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim()).sort()).toEqual([
      "?? src/components/DueCell.tsx",
      "M src/billing/InvoiceTable.tsx",
    ]);
    expect(agentCalls).toEqual([]);
  });

  await test.step("after hot reload the page renders the same due dates", async () => {
    // The import of a brand-new file can need a full reload under load: expectInApp reloads between tries.
    await expectInApp(page, () => expect.poll(dueDates, { timeout: 20_000 }).toEqual(before), 75_000);
  });

  await test.step("History lists the Component step; Undo removes the file and restores the table", async () => {
    // Under load a late re-render can swallow the first click, so retry it.
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    // The step shows in two places (a change list on each side of the editor): either one will do.
    await expect(page.getByTestId("history-step-1").first()).toContainText("DueCell");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(table), { timeout: 60_000 }).toBe(original);
    await expect.poll(() => existsSync(created), { timeout: 15_000 }).toBe(false);
    expect(git(app, "status", "--porcelain")).toBe("");
    await expectInApp(page, () => expect.poll(dueDates, { timeout: 20_000 }).toEqual(before), 75_000);
  });
});
