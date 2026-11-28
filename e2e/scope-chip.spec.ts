// E2E for the scope chip (#237), with the fake agent: the demo copy gets a `--breakpoint-sm: 480px` token →
// Phone viewport, Dark forced → select the page title → the Design head's chip reads "All sizes · dark" →
// Apply at "This size and below (≤ 480px)" → the chip reads "sm · dark" → All sizes → it follows → back to
// this size and below, padding → Apply styles → PageHeader.css gets the rule inside the `@media (max-width: 480px)`
// the chip named. Clicking the chip goes to the Apply at row.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, menuClick, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-scope-chip-");
  // A named breakpoint the app declares as a token: "this size and below" on a phone uses it, and the chip names it.
  const tokens = join(app, "src", "tokens.css");
  writeFileSync(tokens, readFileSync(tokens, "utf8").replace(":root {\n", ":root {\n  --breakpoint-sm: 480px;\n"));
  git(app, "commit", "-qam", "breakpoint token", "--no-gpg-sign");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Phone + Dark: the chip names the breakpoint and theme, follows Apply at, and the rule lands in that @media", async ({ page }) => {
  test.setTimeout(180_000);
  const css = join(app, "src", "layout", "PageHeader.css");
  const originalCss = readFileSync(css, "utf8");
  const frame = page.frameLocator(APP_FRAME);
  const title = frame.getByRole("heading", { level: 1 }).first();
  const chip = page.getByTestId("scope-chip");
  const row = page.getByTestId("breakpoint-scope");
  const below = row.getByRole("button", { name: "This size and below (≤ 480px)" });

  await test.step("Phone viewport, Dark forced, select the page title: the chip reads All sizes · dark", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await page.locator("body").press("3");
    await expect(page.locator('[data-viewport="phone"]')).toBeVisible();
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await page.getByTestId("theme-menu").click({ timeout: 15_000 });
    await menuClick(page.locator('[role="group"][aria-label="Theme"]').getByRole("button", { name: "Dark" }), "theme-menu");
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
    await selectInApp(page, title, "PageHeader.tsx:14");
    await openPanel(page, "inspector");
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(chip).toHaveText("All sizes · dark");
  });

  await test.step("This size and below: the chip names the app's sm breakpoint and the dark theme", async () => {
    await below.click();
    await expect(chip).toHaveText("sm · dark", { timeout: 10_000 });
    await expect(chip).toHaveAttribute("title", /@media \(max-width: 480px\)/);
    await expect(page.getByTestId("breakpoint-scope-note")).toContainText("@media (max-width: 480px)");
  });

  await test.step("All sizes: the chip follows; clicking it goes to the Apply at row", async () => {
    await row.getByRole("button", { name: "All sizes" }).click();
    await expect(chip).toHaveText("All sizes · dark");
    await chip.click();
    await expect(row.getByRole("button", { name: "All sizes" })).toBeFocused();
    await below.click();
    await expect(chip).toHaveText("sm · dark");
  });

  await test.step("padding → --space-3, Apply: the rule lands in the @media the chip named", async () => {
    await page.getByLabel("Padding", { exact: true }).fill("var(--space-3)");
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await page.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/layout/PageHeader.css"]);
    const after = readText(css);
    expect(after.startsWith(originalCss.trimEnd())).toBe(true);
    expect(after).toContain("@media (max-width: 480px) {\n  .page-header__title {\n    padding: var(--space-3);\n  }\n}\n");
  });
});
