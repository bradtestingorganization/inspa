// Playwright project `text-edit` (derived from this file, see e2e/projects.mjs): inline text editing (#236): double-click → type → Enter → file changed → undo; starts `inspa` itself
//
// E2E for inline text editing (#236): double-click the "Customer" column heading on the canvas,
// type, Enter → the JSX text in InvoiceTable.tsx changes (no agent call) → hot reload shows it →
// History has a "Text" step → Undo puts the file back. Then (#337) text that isn't literal JSX:
// the page title (a prop at the call site), the Overdue pill (a label map shared by 3 pills), a
// customer name (seed data), and computed text (no literal: the agent).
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

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-text-");
  const started = await startInspa(tmp);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("double-click a heading → type → Enter → file changed → History step → undo restores it", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const original = readFileSync(file, "utf8");
  expect(original).toContain('<th scope="col">Customer</th>');
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/edit") && req.method() === "POST") agentCalls.push(req.url());
  });

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const heading = app.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 30_000 }));
  // The overlay may still be connecting: click until the chip shows the heading.
  await expect(async () => {
    await heading.click();
    await expect(page.getByTestId("selection-chip")).toContainText("InvoiceTable.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await heading.dblclick();
  await expect(heading).toHaveAttribute("contenteditable", /plaintext-only|true/, { timeout: 10_000 });
  // The text is selected on begin, so typing replaces it.
  await page.keyboard.type("Client");
  await page.keyboard.press("Enter");

  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect(page.getByRole("status")).toContainText('Text: "Customer" → "Client"');
  const edited = readFileSync(file, "utf8");
  expect(edited).toBe(original.replace('<th scope="col">Customer</th>', '<th scope="col">Client</th>'));
  expect(agentCalls).toEqual([]); // no agent
  // Hot reload renders the real change, and the cell is no longer editable.
  const renamed = app.getByRole("columnheader", { name: "Client" });
  await expectInApp(page, () => expect(renamed).toBeVisible({ timeout: 20_000 }));
  await expect(renamed).not.toHaveAttribute("contenteditable", /.*/);

  await openPanel(page, "history");
  const step = page.getByTestId("history-step-1");
  await expect(step).toContainText('Text: "Customer" → "Client"');
  await expect(step).toContainText("Text");
  await expect(step).toContainText("src/billing/InvoiceTable.tsx");

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  await expectInApp(page, () => expect(app.getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 20_000 }));
});

/** Select `el` on the canvas (the overlay may still be connecting), then double-click it to edit. */
async function selectAndEdit(page: import("@playwright/test").Page, el: import("@playwright/test").Locator, chip: string) {
  await expect(async () => {
    await el.click();
    await expect(page.getByTestId("selection-chip")).toContainText(chip, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await el.dblclick();
  await expect(el).toHaveAttribute("contenteditable", /plaintext-only|true/, { timeout: 10_000 });
}

async function undoTo(page: import("@playwright/test").Page, file: string, original: string) {
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
}

// #337: text that isn't literal JSX is traced to its source literal and rewritten there, no agent.
test("page title from a prop at the call site: chip says where, one Text step, undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/edit") && req.method() === "POST") agentCalls.push(req.url());
  });
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const title = app.getByRole("heading", { level: 1, name: "Invoices" });
  await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
  await selectAndEdit(page, title, "PageHeader.tsx");
  await expect(page.getByTestId("text-source")).toContainText("Editing text in src/billing/InvoicesPage.tsx:28 (<PageHeader title>)");
  await page.keyboard.type("Billing");
  await page.keyboard.press("Enter");

  await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect.poll(() => readText(file)).toBe(original.replace('title="Invoices"', 'title="Billing"'));
  expect(agentCalls).toEqual([]);
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible({ timeout: 20_000 }));
  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1")).toContainText('Text: "Invoices" → "Billing"');
  await expect(page.getByTestId("history-step-1")).toContainText("src/billing/InvoicesPage.tsx");
  await undoTo(page, file, original);
});

test("Overdue pill from a label map: Everywhere (3) edits the map, This one only goes to the agent", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(tmp, "src", "components", "StatusPill.tsx");
  const original = readFileSync(file, "utf8");
  const prompts: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/edit") && req.method() === "POST") prompts.push(String((req.postDataJSON() as { prompt?: string }).prompt));
  });
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const pill = app.locator(".pill--overdue").first();
  await expectInApp(page, () => expect(pill).toBeVisible({ timeout: 30_000 }));
  await selectAndEdit(page, pill, "StatusPill.tsx");
  await expect(page.getByTestId("text-source")).toContainText("src/components/StatusPill.tsx:8 (STATUS_LABEL) · used by 3 elements");
  await page.keyboard.type("Late");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("text-choice")).toContainText('"Overdue" is shared');
  await page.getByRole("button", { name: "Everywhere (3)" }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original.replace('Overdue: "Overdue"', 'Overdue: "Late"'));
  await expectInApp(page, () => expect(app.locator(".pill--overdue", { hasText: "Late" })).toHaveCount(3, { timeout: 20_000 }));
  expect(prompts).toEqual([]);
  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1")).toContainText('Text: "Overdue" → "Late"');
  await undoTo(page, file, original);
  await expectInApp(page, () => expect(app.locator(".pill--overdue", { hasText: "Overdue" })).toHaveCount(3, { timeout: 20_000 }));

  // This one only: the overlay puts the text back and the agent gets a precise prompt.
  await openPanel(page, "prompt");
  const again = app.locator(".pill--overdue").first();
  await selectAndEdit(page, again, "StatusPill.tsx");
  await page.keyboard.type("Late");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "This one only" }).click();
  await expect.poll(() => prompts.length, { timeout: 30_000 }).toBe(1);
  expect(prompts[0]).toContain('Change the text "Overdue" to "Late" on this element only.');
  expect(prompts[0]).toContain("src/components/StatusPill.tsx:8");
  await expect(page.getByRole("status").first()).toHaveAttribute("data-state", /done|error/, { timeout: 90_000 });
  if (readText(file) !== original) await undoTo(page, file, original);
});

test("customer name from seed data: rewrites src/data/invoices.ts, undo restores it", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "data", "invoices.ts");
  const original = readFileSync(file, "utf8");
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const name = app.locator(".invoice-table__customer", { hasText: "Globex Corporation" });
  await expectInApp(page, () => expect(name).toBeVisible({ timeout: 30_000 }));
  await selectAndEdit(page, name, "InvoiceTable.tsx");
  await expect(page.getByTestId("text-source")).toContainText("src/data/invoices.ts:23 (customer)");
  await page.keyboard.type("Globex Inc");
  await page.keyboard.press("Enter");
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original.replace('customer: "Globex Corporation"', 'customer: "Globex Inc"'));
  await expectInApp(page, () => expect(app.locator(".invoice-table__customer", { hasText: "Globex Inc" })).toBeVisible({ timeout: 20_000 }));
  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1")).toContainText('Text: "Globex Corporation" → "Globex Inc"');
  await undoTo(page, file, original);
});

test("computed text has no literal: editing is labelled as an agent edit and the commit goes to the agent", async ({ page }) => {
  test.setTimeout(150_000);
  const prompts: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/edit") && req.method() === "POST") prompts.push(String((req.postDataJSON() as { prompt?: string }).prompt));
  });
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const subtitle = app.locator(".page-header__subtitle");
  await expectInApp(page, () => expect(subtitle).toBeVisible({ timeout: 30_000 }));
  // Wait for the loaded summary: capturing "Loading invoices…" races the data arriving before the commit (#835).
  await expect(subtitle).toHaveText(/\d+ invoices · .+ outstanding/, { timeout: 30_000 });
  const before = ((await subtitle.textContent()) ?? "").trim();
  await selectAndEdit(page, subtitle, "PageHeader.tsx");
  await expect(page.getByTestId("text-source")).toContainText("Agent edit:");
  await page.keyboard.type("A short summary");
  await page.keyboard.press("Enter");
  await expect.poll(() => prompts.length, { timeout: 30_000 }).toBe(1);
  expect(prompts[0]).toBe(`Change the text "${before}" to "A short summary" on this element.`);
  await expect(page.getByRole("status").first()).toHaveAttribute("data-state", /done|error/, { timeout: 90_000 });
});
