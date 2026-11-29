// Playwright project `make-it-real` (derived from this file, see e2e/projects.mjs): Simple's way out (#136): Simple shows its own plain "Send to dev" button and no "Hand off", clicking it opens the hand-off sheet in plain words (no files, no diff); Pro shows "Hand off" and not Simple's button; the canvas bar follows the same choice; nothing that sends to a developer says "Make it real" (#722, Decisions › Words); starts `inspa` itself
//
// E2E with the fake agent on a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under
// examples/). One inspector edit gives the session a change, so both ways out are enabled. Every test stands alone:
// playwright.config.ts is fullyParallel and CI runs --shard, so any one of them can run by itself, in any order.
// The done-screen test hands its session off, so it starts its own inspa on its own copy and makes its own change.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let canvasUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-make-it-real-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
  canvasUrl = new URL("/?view=canvas", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const rel = "src/billing/InvoicesPage.tsx";

function newInvoice(page: Page) {
  return page.frameLocator('iframe[title="Your app"]').getByRole("button", { name: "New invoice" }).first();
}

/** One inspector edit on the New invoice button of the copy at `dir`, so the session has a change to send. */
async function makeOneChange(page: Page, dir: string): Promise<void> {
  const useLine =
    readFileSync(join(dir, rel), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes(">New invoice</Button>")) + 1;
  expect(useLine).toBeGreaterThan(0);
  const target = newInvoice(page);
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await openPanel(page, "inspector");
  await expect(async () => {
    await target.click();
    await expect(panel).toContainText(`InvoicesPage.tsx:${useLine}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await panel.getByLabel("Padding", { exact: true }).fill("var(--space-3)");
  await panel.getByRole("button", { name: "Apply styles" }).click();
  await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
}

test("Pro leaves by Hand off, Simple by its plain Send to dev, which opens the hand-off sheet", async ({ page }, info) => {
  test.setTimeout(180_000);
  const target = newInvoice(page);
  const topbar = page.locator(".ip-topbar");

  await test.step("Pro (the default): Hand off, not Simple's button", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "pro");
    await expect(page.getByTestId("topbar-handoff")).toBeVisible();
    await expect(page.getByTestId("topbar-make-it-real")).toHaveCount(0);
    await expect(topbar.getByText("Make it real")).toHaveCount(0);
  });

  await test.step("make one change, so there is something to send", async () => {
    await makeOneChange(page, app);
    await expect(page.getByTestId("topbar-handoff")).toBeEnabled({ timeout: 15_000 });
    await info.attach("topbar-pro", { body: await topbar.screenshot(), contentType: "image/png" });
  });

  await test.step("Simple: Send to dev in plain words, no Hand off; clicking it opens the hand-off sheet", async () => {
    await page.getByTestId("depth-switch").getByRole("button", { name: "Simple" }).click();
    const real = page.getByTestId("topbar-make-it-real");
    await expect(real).toBeVisible();
    // It sends to a developer, so it says Send to dev: "Make it real" only links a draft to a repo (Decisions › Words).
    await expect(real).toHaveText(/Send to dev/);
    await expect(topbar.getByText("Make it real")).toHaveCount(0);
    await expect(page.getByTestId("topbar-handoff")).toHaveCount(0);
    await expect(topbar.getByRole("button", { name: /^Hand off/ })).toHaveCount(0);
    // No Cloud link in this run: no "Ask a teammate" control at all.
    await expect(page.getByTestId("make-it-real-ask")).toHaveCount(0);
    await info.attach("topbar-simple", { body: await topbar.screenshot(), contentType: "image/png" });
    await expect(real).toBeEnabled();
    await real.click();
    const sheet = page.getByTestId("session-handoff");
    await expect(sheet).toBeVisible();
    // The same sheet, in plain words: a Send to dev heading, no file list, no diff, no branch or pull request.
    await expect(page.getByRole("dialog", { name: "Send to dev" })).toBeVisible();
    await expect(page.getByTestId("handoff-title")).toContainText("Send 1 change to dev");
    await expect(sheet).not.toContainText(/make it real/i);
    await expect(page.getByTestId("handoff-files")).toHaveCount(0);
    await expect(page.getByTestId("handoff-view-diff")).toHaveCount(0);
    await expect(page.getByTestId("session-handoff-submit")).toHaveText("Send to dev");
    await expect(sheet.getByText("A developer gets every ticked change to review and build.", { exact: false })).toBeVisible();
    await expect(page.getByTestId("handoff-title")).not.toContainText(/branch|pull request|\bPR\b/i);
    // No file chips: the step's element is named plainly ("Button"), not "Button · src/…:33".
    await expect(sheet.locator("code", { hasText: /\.tsx|src\// })).toHaveCount(0);
    await expect(sheet.locator("code", { hasText: /^Button$/ })).toHaveCount(1);
    // #187: the step reads as a short line, not the agent's instruction, and nothing on the sheet names a file.
    await expect(page.getByTestId("handoff-step-1")).toContainText("Padding to space-3 on Button");
    await expect(sheet).not.toContainText(/\.tsx|\.css\b|src\//);
    await info.attach("make-it-real-sheet", { body: await page.screenshot(), contentType: "image/png" });
  });

  await test.step("back to Pro: Hand off again, at once, and its sheet keeps the files", async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("session-handoff")).toHaveCount(0);
    await page.getByTestId("depth-switch").getByRole("button", { name: "Pro" }).click();
    await expect(page.getByTestId("topbar-handoff")).toBeVisible();
    await expect(page.getByTestId("topbar-make-it-real")).toHaveCount(0);
    await page.getByTestId("topbar-handoff").click();
    await expect(page.getByRole("dialog", { name: "Send to dev" })).toBeVisible();
    await expect(page.getByTestId("handoff-title")).toContainText("Send 1 change to dev");
    await expect(page.getByTestId("handoff-files")).toContainText(rel);
    await expect(page.getByTestId("session-handoff-submit")).toHaveText("Send to dev");
    // A repo file's note is in plain words (#722, Decisions › No git words): no branch or draft PR.
    const note = page.getByTestId("session-handoff").getByText("A developer gets a link to every ticked change", { exact: false });
    await expect(note).toBeVisible();
    await expect(note).not.toContainText(/branch|\bPR\b|pull request/i);
    await info.attach("hand-off-sheet-pro", { body: await page.screenshot(), contentType: "image/png" });
    await page.keyboard.press("Escape");
  });
});

test("Simple's done screen says what happens next, with the machinery under Details", async ({ page }, info) => {
  test.setTimeout(240_000);
  // Its own inspa on its own copy: this test hands its session off, so it neither leans on nor changes the shared one.
  const own = makeDemoCopy(".e2e-make-it-real-done-");
  let child: ChildProcess | undefined;
  try {
    const started = await startInspa(own);
    child = started.child;

    await test.step("make one change, then Send to dev in Simple", async () => {
      await page.goto(new URL("/?view=editor", started.url).toString());
      await expectInApp(page, () => expect(newInvoice(page)).toBeVisible({ timeout: 30_000 }));
      await makeOneChange(page, own);
      await page.getByTestId("depth-switch").getByRole("button", { name: "Simple" }).click();
      const real = page.getByTestId("topbar-make-it-real");
      await expect(real).toBeEnabled({ timeout: 30_000 });
      await real.click();
      // The copy has no remote, so the hand-off keeps the work here.
      await page.getByTestId("session-handoff-submit").click();
    });

    await test.step("the done screen: plain words, the machinery collapsed under Details", async () => {
      const result = page.getByTestId("session-handoff-result");
      await expect(result).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("made-real")).toBeVisible();
      await expect(page.getByTestId("handoff-title")).not.toContainText(/branch|pull request|\bPR\b/i);
      await expect(page.getByTestId("made-real-body")).not.toContainText(/branch|pull request|\bPR\b|git |\.tsx/i);
      // The branch, the git steps and the PR body are one click away, collapsed.
      const details = page.getByTestId("made-real-details");
      await expect(details).toHaveJSProperty("open", false);
      await expect(result.locator("details[data-testid=made-real-details] > :not(summary)").first()).toBeHidden();
      await info.attach("made-real-done", { body: await page.screenshot(), contentType: "image/png" });
      await details.locator("summary").click();
      await expect(details).toHaveJSProperty("open", true);
      await info.attach("made-real-details", { body: await page.screenshot(), contentType: "image/png" });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("session-handoff")).toHaveCount(0);
    });

    await test.step("after the hand-off, the canvas bar still follows the depth (Simple, picked above)", async () => {
      await page.goto(new URL("/?view=canvas", started.url).toString());
      await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
      const bar = page.getByRole("toolbar", { name: "Canvas" });
      await expect(bar.getByTestId("canvas-make-it-real")).toHaveCount(1);
      await expect(bar.getByTestId("canvas-handoff")).toHaveCount(0);
      await bar.getByTestId("depth-switch").getByRole("button", { name: "Pro" }).click();
      await expect(bar.getByTestId("canvas-handoff")).toHaveCount(1);
      await expect(bar.getByTestId("canvas-make-it-real")).toHaveCount(0);
    });
  } finally {
    if (child) await killTree(child);
    await removeDir(own);
  }
});

test("the canvas bar follows the same choice", async ({ page }) => {
  await page.goto(canvasUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const bar = page.getByRole("toolbar", { name: "Canvas" });
  await expect(bar.getByTestId("canvas-handoff")).toHaveCount(1);
  await expect(bar.getByTestId("canvas-make-it-real")).toHaveCount(0);
  await bar.getByTestId("depth-switch").getByRole("button", { name: "Simple" }).click();
  await expect(bar.getByTestId("canvas-make-it-real")).toHaveCount(1);
  await expect(bar.getByTestId("canvas-handoff")).toHaveCount(0);
});
