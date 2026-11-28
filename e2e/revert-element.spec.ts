// Playwright project `revert-element` (derived from this file, see e2e/projects.mjs): Reset element to session start (#470): two header text edits → select one → Inspector Reset to session start → only it is back, the other edit survives → Undo; starts `inspa` itself
//
// E2E for Reset element to session start (#470), with the fake agent: edit two table headers'
// text ("Customer" → "Client", "Due" → "Due date", two session steps) → select "Client" on the
// canvas → Inspector → Reset to session start → InvoiceTable.tsx has "Customer" back while the
// "Due date" edit survives, no agent call → hot reload shows it → History names the step → the
// session diff no longer has the header's hunk → the action is disabled (unchanged) → Undo brings
// "Client" back.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, panelTab, readText, removeDir, selectInApp, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-revert-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const srcOf = (code: string, needle: string) => {
  const before = code.slice(0, code.indexOf(needle)).split("\n");
  return `src/billing/InvoiceTable.tsx:${before.length}:${before[before.length - 1]!.length + 1}`;
};

async function textEdit(page: Page, src: string, text: string): Promise<void> {
  const res = await page.evaluate(
    async ([s, t]) => {
      const r = await fetch("/api/text-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: s, text: t }) });
      return { status: r.status, body: await r.text() };
    },
    [src, text] as const,
  );
  expect(res.status, res.body).toBe(200);
}

test("edit two elements, reset one to the session start: the other's edit survives", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const original = readFileSync(file, "utf8");
  const customer = '<th scope="col">Customer</th>';
  const due = '<th scope="col">Due</th>';
  expect(original).toContain(customer);
  expect(original).toContain(due);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const app = page.frameLocator('iframe[title="Your app"]');
  const status = page.locator('[role="status"][data-state]');

  await test.step("two text edits, two session steps", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(app.getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 30_000 }));
    await textEdit(page, srcOf(original, customer), "Client");
    await textEdit(page, srcOf(original, due), "Due date");
    expect(readFileSync(file, "utf8")).toBe(original.replace(customer, '<th scope="col">Client</th>').replace(due, '<th scope="col">Due date</th>'));
    await expectInApp(page, () => expect(app.getByRole("columnheader", { name: "Client" })).toBeVisible({ timeout: 20_000 }));
    // #109: the preview has drawn both edits (the second came within the watcher's throttle of the first), so the
    // selection below is of the file as it is, not of the one before the second edit.
    await expect(app.getByRole("columnheader", { name: "Due date" })).toBeVisible({ timeout: 20_000 });
  });

  await test.step("select Client → Inspector → Reset to session start", async () => {
    await selectInApp(page, app.getByRole("columnheader", { name: "Client" }), srcOf(original, customer).replace(/:\d+$/, "").replace("src/billing/", ""));
    await openPanel(page, "inspector");
    const reset = page.getByTestId("inspector-revert");
    await expect(reset).toBeEnabled({ timeout: 15_000 });
    await reset.click();
  });

  await test.step("only that header is back; the other edit survives; no agent", async () => {
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(status).toContainText("Reset <th> to session start");
    expect(readFileSync(file, "utf8")).toBe(original.replace(due, '<th scope="col">Due date</th>'));
    expect(agentCalls).toEqual([]);
    await expectInApp(page, () => expect(app.getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 20_000 }));
    await expect(app.getByRole("columnheader", { name: "Due date" })).toBeVisible();
    const diff = (await page.evaluate(async () => (await fetch("/api/session/diff?exclude=")).json())) as { diffs: Array<{ file: string; diff: string }> };
    const table = diff.diffs.find((d) => d.file === "src/billing/InvoiceTable.tsx");
    expect(table?.diff).toContain("Due date");
    expect(table?.diff).not.toContain("Client");
  });

  await test.step("the action is now disabled; History names the step; Undo brings the edit back", async () => {
    await expect(page.getByTestId("inspector-revert")).toBeDisabled({ timeout: 15_000 });
    await expect(page.getByTestId("inspector-revert")).toHaveAttribute("title", /hasn't changed/);
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("history-step-3")).toContainText("Reset <th> to session start");
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original.replace(customer, '<th scope="col">Client</th>').replace(due, '<th scope="col">Due date</th>'));
  });
});
