// E2E for Plan first (#736): select the Customer header, type a broad prompt → Inspa suggests
// Plan → turn it on → Plan → the fake agent's deterministic plan (2 steps, files, components,
// tokens, one question) shows with nothing edited yet → edit a step and answer the question →
// Run plan → one edit: the file changes, the app hot-reloads, and the agent says it followed the
// 2-step plan with 1 answer.
//
// Runs against a throwaway copy of examples/invoices (see helpers.ts), never the checked-in demo.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, readText, removeDir, selectInApp, startInspa, APP_FRAME } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-plan-first-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("Plan first: broad prompt → plan + question, nothing edited → edit and answer → Run is one edit", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const before = readText(file);

  await page.goto(inspaUrl);
  const app = page.frameLocator(APP_FRAME);
  const table = app.getByRole("table");
  await expectInApp(page, () => expect(table).toBeVisible({ timeout: 30_000 }));
  await selectInApp(page, table.getByRole("columnheader", { name: "Customer" }), "<InvoiceTable>");

  const input = page.getByLabel("Describe the change");
  await input.fill("make this page feel more premium");
  const hint = page.getByTestId("plan-suggest");
  await expect(hint).toContainText("broad change");
  await hint.getByRole("button", { name: "Plan first" }).click();
  await expect(page.getByTestId("plan-toggle")).toBeChecked();

  let planBody: { plan?: { steps: string[]; files: string[]; questions: string[] } } = {};
  const planned = page.waitForResponse((r) => r.url().endsWith("/api/edit-plan") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  planBody = (await (await planned).json()) as typeof planBody;
  expect(planBody.plan?.steps).toHaveLength(2);
  expect(planBody.plan?.files).toEqual(["src/billing/InvoiceTable.tsx"]);

  const sheet = page.getByTestId("edit-plan");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel("Plan step 1")).toHaveValue(/new background/);
  await expect(sheet.getByTestId("edit-plan-touches")).toContainText("src/billing/InvoiceTable.tsx");
  await expect(sheet.getByTestId("edit-plan-touches")).toContainText("--inspa-fake-a");
  await expect(sheet.getByTestId("edit-plan-questions")).toContainText("every screen");
  // Planning edits nothing.
  expect(readText(file)).toBe(before);

  await sheet.getByLabel("Plan step 2").fill("Mark the header so the change is easy to find");
  await sheet.getByLabel(/^Answer: /).fill("Only here");
  // Enter in a plan field doesn't submit the prompt (no second plan request, no edit).
  await sheet.getByLabel("Plan step 2").press("Enter");
  await expect(sheet).toBeVisible();

  let editReq: { prompt?: string; plan?: { steps: string[]; answers?: Array<{ question: string; answer: string }> } } = {};
  page.on("request", (r) => {
    if (r.url().endsWith("/api/edit") && r.method() === "POST") editReq = JSON.parse(r.postData() ?? "{}") as typeof editReq;
  });
  await sheet.getByTestId("edit-plan-run").click();
  await expect(page.locator('[data-state="done"]').first()).toBeVisible({ timeout: 30_000 });

  expect(editReq.prompt).toBe("make this page feel more premium");
  expect(editReq.plan?.steps).toEqual([expect.stringMatching(/new background/), "Mark the header so the change is easy to find"]);
  expect(editReq.plan?.answers).toEqual([{ question: expect.stringContaining("every screen"), answer: "Only here" }]);
  await expect(page.locator('[data-state="done"]').first()).toContainText("following a 2-step plan with 1 answer");
  await expect(sheet).toBeHidden();

  await expect.poll(() => readText(file), { timeout: 30_000 }).toContain('data-inspa-edit="a"');
  await expectInApp(page, () =>
    expect(table.getByRole("columnheader", { name: "Customer" })).toHaveAttribute("data-inspa-edit", "a", { timeout: 15_000 }),
  );
});
