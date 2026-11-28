// Playwright project `edit-queue` (derived from this file, see e2e/projects.mjs): queued edits (#733): prompt Customer → while it runs, queue a prompt on Amount → it runs next → 2 History steps, both in code; starts `inspa` itself
//
// E2E for queued edits (#733), with the fake agent held (INSPA_FAKE_HOLD_FILE, e2e/fake-hold.ts):
// prompt the Customer header, and while that edit runs select the Amount header (same file) and queue
// a second prompt. When the first lands the second runs as its own step: two steps in History and
// both changes in the code (the fake agent marks each element with data-inspa-edit).
// The first edit stays running until the spec releases the hold, after the second prompt is queued,
// however busy the machine is (it used to sleep 15 s per edit and hope that was long enough, #499).
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

/** Waiting for a released job to finish, with room for a loaded machine (what other specs give a fake-agent edit). */
const DONE_MS = 60_000;

let app = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-queue-");
  hold = fakeHold(app);
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("two prompts on two elements: the second queues, then runs; two History steps, both changes in code", async ({ page }) => {
  test.setTimeout(180_000);
  const rel = "src/billing/InvoiceTable.tsx";
  const frame = page.frameLocator('iframe[title="Your app"]');
  await page.goto(inspaUrl);
  const customer = frame.getByRole("columnheader", { name: "Customer" });
  const amount = frame.getByRole("columnheader", { name: "Amount" });
  await expectInApp(page, () => expect(customer).toBeVisible({ timeout: 30_000 }));
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await customer.click();
    await expect(chip).toContainText(`${rel}:14`, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  const input = page.getByLabel("Describe the change");
  await input.fill("customer header pops");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const first = page.getByTestId("thread-entry").first();
  await expect(first).toHaveAttribute("data-status", "running", { timeout: 20_000 });

  // While it runs: pick the Amount header and queue a prompt for it.
  await expect(async () => {
    await amount.click();
    await expect(chip).toContainText(`${rel}:15`, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(input).toBeEnabled();
  await input.fill("amount header pops");
  const queue = page.getByRole("button", { name: "Queue" });
  await expect(queue).toBeEnabled();
  await queue.click();
  const queued = page.getByTestId("queued-entry");
  await expect(queued).toHaveCount(1);
  await expect(queued.getByTestId("queued-prompt")).toHaveText("amount header pops");
  await expect(queued.getByTestId("queued-status")).toContainText(`Runs after the earlier edit to ${rel} lands`);
  await expect(first).toHaveAttribute("data-status", "running");

  // Release the fake agent. The first lands, then the queued one runs as its own entry and finishes.
  hold!.release();
  // A finished prompt moves into the row of the step it made (#1345).
  await expect(page.getByTestId("history-step-1").getByTestId("thread-entry")).toHaveAttribute("data-status", "done", { timeout: DONE_MS });
  const second = page.getByTestId("history-step-2");
  await expect(second).toContainText("amount header pops", { timeout: DONE_MS });
  await expect(queued).toHaveCount(0);
  await expect(second.getByTestId("thread-entry")).toHaveAttribute("data-status", "done", { timeout: DONE_MS });

  // Both changes are in the code, and they are two History steps.
  const src = readFileSync(join(app, rel), "utf8");
  expect(src).toMatch(/<th data-inspa-edit="\w"[^>]*scope="col"[^>]*>Customer<\/th>/);
  expect(src).toMatch(/<th data-inspa-edit="\w"[^>]*className="invoice-table__num"/);
  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1")).toContainText("customer header pops", { timeout: 10_000 });
  await expect(page.getByTestId("history-step-2")).toContainText("amount header pops", { timeout: 10_000 });
});
