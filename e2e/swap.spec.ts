// Playwright project `swap` (derived from this file, see e2e/projects.mjs): swap component (#405): New invoice <Button> → Inspector Swap component… → <Card> → one call-site edit, no agent → Undo; starts `inspa` itself
//
// E2E for Swap component (#405), with the fake agent: select the primary "New invoice" <Button>
// on the canvas → Inspector → Swap component… → the Library picker (Button itself disabled) →
// Card → the preview lists what it keeps and drops → Swap → InvoicesPage.tsx has
// `<Card>New invoice</Card>` at that call site only (no agent call, Button.tsx untouched) →
// hot reload renders a card → History has the step → Undo restores the file byte for byte.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, panelTab, readText, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-swap-");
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

test("swap the primary Button for a Card from the Inspector, no agent → Undo restores it", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const buttonFile = join(tmp, "src", "components", "Button.tsx");
  const original = readFileSync(file, "utf8");
  const buttonSource = readFileSync(buttonFile, "utf8");
  const line = "            <Button>New invoice</Button>";
  expect(original).toContain(line);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const app = page.frameLocator('iframe[title="Your app"]');
  // The edit status bar only: the board and the uncommitted/plan notes are role=status too (#294, #484).
  const status = page.locator('.ip-status[role="status"][data-state]');
  const button = app.getByRole("button", { name: "New invoice" });

  await test.step("select the New invoice button", async () => {
    await page.goto(inspaUrl);
    // One retried wait for both: a reload between two separate checks would read a fresh frame (#484).
    await expectInApp(page, async () => {
      await expect(button).toBeVisible({ timeout: 30_000 });
      await expect(button).toHaveClass(/btn--primary/, { timeout: 5_000 });
    });
    await expect(async () => {
      await button.click();
      await expect(page.getByTestId("selection-chip")).toContainText("Button", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("Inspector → Swap component… → Card shows what it keeps and drops", async () => {
    await openPanel(page, "inspector");
    await page.getByTestId("inspector-swap").click();
    const picker = page.getByTestId("swap-picker");
    await expect(picker).toBeVisible();
    const choices = picker.getByTestId("swap-choice");
    await expect(choices.filter({ hasText: "<Button>" })).toBeDisabled({ timeout: 15_000 });
    await choices.filter({ hasText: "<Card>" }).click();
    await expect(picker.getByTestId("swap-kept")).toHaveText("Keeps: children", { timeout: 15_000 });
    await expect(picker.getByTestId("swap-dropped")).toHaveText("Drops: none");
    await expect(picker.getByTestId("swap-result")).toContainText("<Button> → <Card> in src/billing/InvoicesPage.tsx");
    expect(readFileSync(file, "utf8")).toBe(original);
    await picker.getByTestId("swap-apply").click();
  });

  await test.step("the call site is a <Card>, no agent; the component's own file is untouched", async () => {
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(status).toContainText("Swapped <Button> → <Card>");
    // Button and Card are both still imported (Button has other uses in the file).
    expect(readFileSync(file, "utf8")).toBe(original.replace(line, "            <Card>New invoice</Card>"));
    expect(readFileSync(buttonFile, "utf8")).toBe(buttonSource);
    expect(agentCalls).toEqual([]);
    await expectInApp(page, () => expect(app.locator("section.card", { hasText: "New invoice" })).toBeVisible({ timeout: 20_000 }));
    await expect(app.getByRole("button", { name: "New invoice" })).toHaveCount(0);
  });

  await test.step("History lists the swap; Undo restores the Button", async () => {
    // After a swap the editor selects the new <Card> once hot reload has rendered it (`selectInserted`, retried every
    // 500 ms), and that selection opens Design. A Changes click before it lands is undone by it: the tab was selected,
    // then Design came back and history-step-1 never showed (#322: swap.spec.ts:33 on 3 of the last 45 red runs).
    // So wait for the <Card> selection first, and keep the click and the step check in one retried block, so a late
    // re-selection (or a re-render that swallows the click) is clicked through again.
    await expect(page.getByTestId("selection-chip")).toContainText("<Card>", { timeout: 30_000 });
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
      await expect(page.getByTestId("history-step-1")).toContainText("Swapped <Button> → <Card>", { timeout: 2_000 });
    }).toPass({ timeout: 45_000 });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect(app.getByRole("button", { name: "New invoice" })).toHaveClass(/btn--primary/, { timeout: 20_000 }));
  });
});
