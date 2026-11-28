// E2E for breakpoint-scoped edits (#395), with the fake agent: switch the canvas to Phone → select the
// page title → Inspector "Apply at" → This size and below (≤ 390px; the demo declares no width
// breakpoints, so it's the Phone width) → padding var(--space-3) → Apply styles → PageHeader.css gets an
// `@media (max-width: 390px)` rule for `.page-header__title` (the JSX is untouched) → the phone frame
// shows the padding, the desktop one doesn't → History names the step with its scope.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-breakpoint-scope-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Phone → padding at this size and below → Apply → @media rule; phone changes, desktop doesn't", async ({ page }) => {
  test.setTimeout(180_000);
  const css = join(app, "src", "layout", "PageHeader.css");
  const tsx = join(app, "src", "layout", "PageHeader.tsx");
  const originalCss = readFileSync(css, "utf8");
  const originalTsx = readFileSync(tsx, "utf8");
  const frame = page.frameLocator(APP_FRAME);
  const title = frame.getByRole("heading", { level: 1 }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const paddingTop = () => title.evaluate((el) => getComputedStyle(el).paddingTop);

  await test.step("Phone viewport, select the page title: the Inspector offers the scope toggle", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await page.locator("body").press("3");
    await expect(page.locator('[data-viewport="phone"]')).toBeVisible();
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, title, "PageHeader.tsx:14");
    await openPanel(page, "inspector");
    const row = panel.getByTestId("breakpoint-scope");
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row.getByRole("button", { name: "All sizes" })).toHaveAttribute("aria-pressed", "true");
    await row.getByRole("button", { name: "This size and below (≤ 390px)" }).click();
    await expect(panel.getByTestId("breakpoint-scope-note")).toContainText("@media (max-width: 390px)");
    await expect(panel.getByTestId("breakpoint-scope-note")).toContainText(".page-header__title in src/layout/PageHeader.css");
    expect(await paddingTop()).toBe("0px");
  });

  await test.step("padding → --space-3, Apply: the @media rule lands in PageHeader.css, the JSX is untouched", async () => {
    await panel.getByLabel("Padding", { exact: true }).fill("var(--space-3)");
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/layout/PageHeader.css"]);
    expect(readText(tsx)).toBe(originalTsx);
    const after = readText(css);
    expect(after.startsWith(originalCss.trimEnd())).toBe(true);
    expect(after).toContain("@media (max-width: 390px) {\n  .page-header__title {\n    padding: var(--space-3);\n  }\n}\n");
    await expect(title).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
  });

  await test.step("the phone frame shows the padding after hot reload", async () => {
    await expectInApp(page, () => expect.poll(paddingTop, { timeout: 20_000 }).toBe("12px"), 75_000);
  });

  await test.step("Desktop: the title is unchanged", async () => {
    await page.locator("body").press("1");
    await expect(page.locator('[data-viewport="desktop"]')).toBeVisible();
    await expectInApp(page, () => expect.poll(paddingTop, { timeout: 20_000 }).toBe("0px"), 75_000);
  });

  await test.step("History names the step with its scope", async () => {
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toContainText("padding → --space-3 at ≤ 390px", { timeout: 10_000 });
  });
});
