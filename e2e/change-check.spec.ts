// Playwright project `change-check` (derived from this file, see e2e/projects.mjs): design check on each change (#1495): an edit that adds a raw colour → its Changes row carries a count chip named "Added 1 off-system" → the count opens the row with the finding as stored → Show on page opens the screen's check (popover and page outlines) → the fix is the screen check's, and the row keeps saying what the change added → a team rule that allows the value makes the next change "On system"
//
// E2E for the badge on each change (#1495), with the fake agent: its edit writes a raw fallback colour
// (`#fde68a`), which the edit's guardrail stores with the step. The step's row in Changes says what the
// change introduced, from that stored finding: it is a fact about the change, so it reads the same after
// the value is fixed. The row lists the finding as it was (file, line, value, suggested token) and has one
// action, **Show on page**, which opens the screen's design check (#1376): its popover, and each value
// outlined on the page. Fixing is done there. Opening a row asks the server nothing.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openChangeDetails, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const HEADER = join("src", "layout", "PageHeader.tsx");
const TABLE = join("src", "billing", "InvoiceTable.tsx");

// One app copy and one session for the tests: they run one after the other.
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-change-check-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const done = (page: Page) => expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
const lineNo = (file: string, text: string) => readText(file).split(/\r?\n/).findIndex((l) => l.includes(text)) + 1;
/** The step the files are at: the change just made. */
async function currentStep(page: Page): Promise<number> {
  const current = page.locator('[data-testid^="history-step-"][data-current]');
  await expect(current).toHaveCount(1, { timeout: 20_000 });
  return Number(((await current.getAttribute("data-testid")) ?? "").replace("history-step-", ""));
}
/** Fake-edit a table header cell: the fake agent writes `#fde68a` on its line. */
async function editHeader(page: Page, name: string, prompt: string): Promise<void> {
  const file = join(app, TABLE);
  const head = page.frameLocator(APP_FRAME).getByRole("columnheader", { name, exact: true });
  await expect(async () => {
    await head.click();
    await expect(page.getByTestId("selection-chip")).toContainText(`InvoiceTable.tsx:${lineNo(file, `>${name}</th>`)}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.getByLabel("Describe the change").fill(prompt);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await done(page);
  await expect.poll(() => readText(file).split(/\r?\n/)[lineNo(file, `>${name}</th>`) - 1], { timeout: 20_000 }).toContain("#fde68a");
}

test("a change that adds a raw colour says so on its row; Show on page opens the screen's check, and the row still says what the change added after the fix", async ({ page }) => {
  test.setTimeout(240_000);
  const file = join(app, HEADER);
  const frame = page.frameLocator(APP_FRAME);
  const title = frame.getByRole("heading", { name: "Invoices", level: 1 });
  const badge = page.getByTestId("history-check-1");
  const findings = page.getByTestId("history-findings-1");
  const popover = page.getByTestId("design-check");
  const tag = frame.locator('[data-inspa-overlay="check-tag"]').filter({ hasText: "#fde68a" });

  await test.step("an edit adds a raw colour: its row in Changes says Added 1 off-system", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, title, "PageHeader.tsx");
    await page.getByLabel("Describe the change").fill("make it stand out");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await done(page);
    await expect.poll(() => readText(file), { timeout: 20_000 }).toContain("#fde68a");
    await openPanel(page, "history");
    await expect(badge).toHaveAccessibleName("Added 1 off-system", { timeout: 20_000 });
    await expect(badge).toHaveAttribute("data-state", "warn");
    await expect(badge).toHaveText("1"); // the chip shows the count; the words are its name and tooltip
    await expect(page.getByTestId("history-check-0")).toHaveCount(0);
  });

  await test.step("the row lists the finding as stored, with one action; opening it asks the server nothing", async () => {
    await expect(page.getByTestId("check-chip")).toHaveText(/^\d+ off-system$/, { timeout: 30_000 });
    await page.waitForTimeout(3000); // the screen check's own refresh after the edit is over
    const asked: string[] = [];
    // The editor polls a few things on its own (setup state); what counts is the session, the files and the check.
    const note = (r: { url(): string }) => void (/\/api\/(session|intentional|edit|check|tokens|diff)/.test(r.url()) && asked.push(r.url()));
    page.on("request", note);
    const t0 = Date.now();
    await badge.click();
    await openChangeDetails(page, 1); // Ink v8: what the change added is behind its Details
    await expect(findings.getByTestId("history-finding")).toHaveCount(1);
    const shown = Date.now() - t0;
    await expect(findings).toContainText(`src/layout/PageHeader.tsx:${lineNo(file, "#fde68a")}`);
    await expect(findings).toContainText("#fde68a");
    await expect(findings).toContainText("When it was made, this change added 1 off-system value");
    await expect(findings.getByRole("button")).toHaveText(["Show on page"]);
    await page.waitForTimeout(500);
    page.off("request", note);
    expect(asked, "opening a row reads stored data only").toEqual([]);
    expect(shown).toBeLessThan(2000);
    // Nothing is drawn on the page by opening the row.
    await expect(tag).toHaveCount(0);
    await expect(popover).toBeHidden();
  });

  await test.step("Show on page opens the screen's check: its popover, and the value outlined on the page", async () => {
    await page.getByTestId("history-show-1").click();
    await expect(popover).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("check-menu")).toHaveAttribute("aria-expanded", "true");
    await expect(tag).toHaveCount(1, { timeout: 20_000 });
  });

  await test.step("the fix is the screen check's own Use <token>; the row still says what the change added", async () => {
    const row = popover.getByTestId("check-item").filter({ hasText: "#fde68a" });
    await expect(row).toHaveCount(1);
    await row.getByTestId("check-use").click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toContain("var(--");
    await done(page);
    expect(readText(file)).not.toContain("#fde68a");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("history-step-2")).toBeVisible({ timeout: 20_000 });
    await expect(badge).toHaveAccessibleName("Added 1 off-system");
    // The fix is a change of its own, and it was on system.
    await expect(page.getByTestId("history-check-2")).toHaveText("On system", { timeout: 20_000 });
    await expect(page.getByTestId("history-check-2")).toHaveAttribute("data-state", "ok");
  });
});

// Two changes write the same raw colour on two lines of one file: each row lists its own finding, at its own line.
test("two changes with the same value: each row lists its own finding", async ({ page }) => {
  test.setTimeout(300_000);
  const file = join(app, TABLE);
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(page.frameLocator(APP_FRAME).getByRole("columnheader", { name: "Customer", exact: true })).toBeVisible({ timeout: 30_000 }));
  await editHeader(page, "Customer", "highlight the customer column");
  await editHeader(page, "Due", "highlight the due column");
  await openPanel(page, "history");
  const two = await currentStep(page);
  const one = two - 1;
  for (const [n, name] of [[one, "Customer"], [two, "Due"]] as const) {
    await expect(page.getByTestId(`history-check-${n}`)).toHaveAccessibleName("Added 1 off-system", { timeout: 20_000 });
    await page.getByTestId(`history-check-${n}`).click();
    await openChangeDetails(page, n);
    const list = page.getByTestId(`history-findings-${n}`);
    await expect(list.getByTestId("history-finding")).toHaveCount(1);
    await expect(list).toContainText(`src/billing/InvoiceTable.tsx:${lineNo(file, `>${name}</th>`)} `);
  }
});

// Team rules (#1496): the guardrail applies them when the edit runs, so a value the team allows is never stored.
test("a team rule in inspa.config.json that allows the value: the next change is On system", async ({ page }) => {
  test.setTimeout(240_000);
  const config = join(app, "inspa.config.json");
  const was = existsSync(config) ? (JSON.parse(readFileSync(config, "utf8")) as Record<string, unknown>) : {};
  writeFileSync(config, JSON.stringify({ ...was, check: { allow: [{ kind: "color", value: "#fde68a" }] } }, null, 2));
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(page.frameLocator(APP_FRAME).getByRole("columnheader", { name: "Status", exact: true })).toBeVisible({ timeout: 30_000 }));
  await editHeader(page, "Status", "highlight the status column");
  await openPanel(page, "history");
  const n = await currentStep(page);
  await expect(page.getByTestId(`history-check-${n}`)).toHaveText("On system", { timeout: 20_000 });
  await expect(page.getByTestId(`history-findings-${n}`)).toHaveCount(0);
  // The config was saved by hand: that is a step of its own, with no check and so no badge.
  await expect(page.getByTestId(`history-check-${n - 1}`)).toHaveCount(0);
  // The earlier rows keep what was stored when they were made.
  await expect(page.getByTestId(`history-check-${n - 2}`)).toHaveAccessibleName("Added 1 off-system");
});
