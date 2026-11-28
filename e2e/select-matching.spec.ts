// E2E for Select matching (#445), with the fake agent: click one status pill on Invoices →
// ⌥⌘A / Ctrl+Alt+A → every pill on the page is selected ("N × <StatusPill>") → one Inspector
// change → StatusPill.tsx changes once and every pill shows it → ONE History step naming the count.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-select-matching-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("select one status pill → Select matching → every pill → one Inspector change → one History step", async ({ page }) => {
  test.setTimeout(150_000);
  const rel = "src/components/StatusPill.tsx";
  const file = join(app, rel);
  const pillLine = readFileSync(file, "utf8").split(/\r?\n/).findIndex((l) => l.includes('className={`pill')) + 1;
  expect(pillLine).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const pills = frame.locator(".pill");
  const chip = page.getByTestId("selection-chip");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  let n = 0;

  await test.step("click one pill, then Ctrl+Alt+A selects every pill on the page", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(pills.first()).toBeVisible({ timeout: 30_000 }));
    n = await pills.count();
    expect(n).toBeGreaterThan(2);
    await selectInApp(page, pills.nth(1), `StatusPill.tsx:${pillLine}`);
    // Focus is in the app frame: the overlay forwards the shortcut to the UI.
    await page.keyboard.press("ControlOrMeta+Alt+a");
    await expect(chip).toContainText(`${Math.min(n, 20)} × <StatusPill>`, { timeout: 10_000 });
    await expect(page.getByTestId("selection-list").getByRole("listitem")).toHaveCount(Math.min(n, 20));
    await expect
      .poll(() =>
        frame
          .locator('[data-inspa-overlay="select"]')
          .evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.display === "block").length),
      )
      .toBe(Math.min(n, 20));
  });

  await test.step("one Inspector change applies to every pill as one edit", async () => {
    await openPanel(page, "inspector");
    await expect(panel.getByTestId("inspector-target")).toHaveText(`${Math.min(n, 20)} elements`);
    await panel.getByLabel("Padding", { exact: true }).fill("var(--space-3)");
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(readFileSync(file, "utf8").split(/\r?\n/)[pillLine - 1]).toContain('padding: "var(--space-3)"');
    // Every pill (not just the selected ones) comes from that line: all show it after hot reload.
    await expectInApp(
      page,
      () =>
        expect
          .poll(() => pills.evaluateAll((els) => els.map((e) => getComputedStyle(e).paddingTop)), { timeout: 20_000 })
          .toEqual(Array(n).fill("12px")),
      75_000,
    );
  });

  await test.step("History has one step naming the count and the component", async () => {
    await openPanel(page, "history");
    const step = page.getByTestId("history-step-1");
    await expect(step).toBeVisible({ timeout: 10_000 });
    await expect(step).toContainText(`${Math.min(n, 20)} × StatusPill`);
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });
});
