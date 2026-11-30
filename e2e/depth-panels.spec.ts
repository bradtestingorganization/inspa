// Playwright project `depth-panels` (derived from this file, see e2e/projects.mjs): Simple and Pro, the editor side (#53): the panels read the depth flags; Simple hides the agent's terminal and keeps the Layers tab (every file, 29 Nov), Pro shows both; starts `inspa` itself
//
// E2E with the fake agent on a throwaway copy of examples/ledgerly (a repo with a component library, so it opens in
// Pro): Simple is one click on the top bar's switch and the activity pane (⌘`) goes while the Layers tab stays
// (master doc › MODE-Drafts, "What each depth shows", #722); Pro brings the pane back; the composer asks for one result by default at both depths (P1-9, #565), ×3 a tap away. After one fake edit, Simple hides its diff
// buttons (History's Diff, the thread's Diff, the result's View changes) and Pro shows them again. File paths and
// token names are the ticket's next part.
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-depth-panels-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  removeDir(tmp);
});

test("Simple keeps the Layers tab, hides the terminal and asks for one edit; Pro shows the terminal again and asks for one edit", async ({ page }, info) => {
  await page.goto(inspaUrl);
  const sw = page.getByTestId("depth-switch");
  const sidebar = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "System" }) });
  const layersTab = sidebar.getByRole("tab", { name: "Layers" });
  const x3 = page.getByTestId("options-x3");
  // A repo with a component library opens in Pro: everything is there.
  await expect(sw).toHaveAttribute("data-depth", "pro");
  await expect(layersTab).toBeVisible();
  await expect(x3).toHaveAttribute("aria-pressed", "false");
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  const terminal = page.getByTestId("topbar-terminal");
  await expect(terminal).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("ControlOrMeta+Backquote");
  await expect(page.getByTestId("activity")).toBeVisible();
  await expect(terminal).toHaveAttribute("aria-pressed", "true");
  await info.attach("editor-pro", { body: await page.screenshot(), contentType: "image/png" });

  await sw.getByRole("button", { name: "Simple" }).click();
  await expect(sw).toHaveAttribute("data-depth", "simple");
  // Layers stay in every file (#722; master doc › MODE-Drafts, "What each depth shows", 29 Nov).
  await expect(layersTab).toBeVisible();
  await expect(page.getByTestId("activity")).toHaveCount(0);
  await expect(terminal).toHaveCount(0);
  // One result by default in Simple too (Decisions › Defaults, P1-9; #565): ×3 stays a tap away.
  await expect(x3).toHaveAttribute("aria-pressed", "false");
  await info.attach("editor-simple", { body: await page.screenshot(), contentType: "image/png" });

  await sw.getByRole("button", { name: "Pro" }).click();
  await expect(layersTab).toBeVisible();
  await expect(page.getByTestId("activity")).toBeVisible();
  await expect(x3).toHaveAttribute("aria-pressed", "false");
  // The top bar's Terminal button (QA note on #83) toggles the same pane as ⌘`.
  await expect(terminal).toHaveAttribute("aria-pressed", "true");
  await terminal.click();
  await expect(page.getByTestId("activity")).toHaveCount(0);
  await expect(terminal).toHaveAttribute("aria-pressed", "false");
  await terminal.click();
  await expect(page.getByTestId("activity")).toBeVisible();
});

test("Simple hides the diff buttons of an edit (History, the thread, the result's View changes); Pro shows them again", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.goto(inspaUrl);
  const sw = page.getByTestId("depth-switch");
  await expect(sw).toHaveAttribute("data-depth", "pro");
  // One fake-agent edit on the Customer header, as thread.spec does; in Pro the composer asks for one edit.
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel("Describe the change").fill("make the header pop");
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await expect(apply).toBeEnabled();
  await apply.click();
  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1").getByTestId("thread-entry")).toHaveAttribute("data-status", "done", { timeout: 60_000 });

  const historyDiff = page.getByTestId("history-diff-1");
  const threadDiff = page.getByTestId("thread-diff");
  const viewChanges = page.getByTestId("view-changes");
  await expect(historyDiff).toBeAttached(); // in the row's ⋯ menu
  await expect(viewChanges).toBeAttached(); // the last edit's result, behind the change's Details
  // The done entry sits in its History row (compact, no Diff of its own), so the thread's Diff only shows for an
  // entry outside a row; Simple must not show it either way.
  await info.attach("diffs-pro", { body: await page.screenshot(), contentType: "image/png" });

  await sw.getByRole("button", { name: "Simple" }).click();
  await expect(sw).toHaveAttribute("data-depth", "simple");
  await expect(historyDiff).toHaveCount(0);
  await expect(threadDiff).toHaveCount(0);
  await expect(viewChanges).toHaveCount(0);
  await info.attach("diffs-simple", { body: await page.screenshot(), contentType: "image/png" });

  await sw.getByRole("button", { name: "Pro" }).click();
  await expect(sw).toHaveAttribute("data-depth", "pro");
  await expect(historyDiff).toBeAttached();
  await expect(viewChanges).toBeAttached();
});
