// Playwright project `audit-fix` (derived from this file, see e2e/projects.mjs): page audit fixes (#403): an off-token padding in a temp copy → Snap all writes the nearest token as one edit → the finding is gone → Undo restores it
//
// E2E for page audit fixes (#403), with the fake agent: a throwaway copy of the demo gets one off-token
// padding (13px on the page title), the Audit lists it with the nearest token (--space-3, ticked), Snap all
// writes `var(--space-3)` into the source as one edit, the app hot-reloads and the re-run audit no longer
// lists it; one Undo puts the file back and the finding returns.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, readText, removeDir, startInspa, menuClick } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const HEADER = join("src", "layout", "PageHeader.tsx");
const OPEN = '<h1 className="page-header__title">';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-audit-fix-");
  const file = join(app, HEADER);
  const src = readFileSync(file, "utf8");
  const tagged = src.replace(OPEN, '<h1 className="page-header__title" style={{ padding: 13 }}>');
  expect(tagged).not.toBe(src);
  writeFileSync(file, tagged);
  git(app, "commit", "-q", "-am", "off-token padding", "--no-gpg-sign");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Snap all writes the nearest token as one edit, the finding disappears, Undo restores it", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(app, HEADER);
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes("page-header__title")) + 1;
  const frame = page.frameLocator(APP_FRAME);
  const title = frame.getByRole("heading", { name: "Invoices", level: 1 });
  const audit = page.getByTestId("page-audit");
  const spacing = audit.getByRole("region", { name: "Off-token spacing" });
  const row = spacing.getByRole("listitem").filter({ hasText: `src/layout/PageHeader.tsx:${line}` });
  const padding = () => title.evaluate((el) => getComputedStyle(el).paddingTop);

  await test.step("the audit lists the 13px padding with --space-3, ticked for Snap all", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await menuClick(page.getByTestId("audit-toggle"));
    await expect(audit).toBeVisible();
    await expect(row).toHaveCount(1, { timeout: 20_000 });
    await expect(row.getByTestId("audit-finding")).toContainText("padding: 13px");
    await expect(row.getByTestId("audit-use")).toHaveText("Use --space-3");
    await expect(row.getByRole("checkbox")).toBeChecked();
    expect(await padding()).toBe("13px");
  });

  await test.step("Snap all → one edit writes var(--space-3), the app hot-reloads, the finding is gone", async () => {
    await audit.getByTestId("audit-snap-all").click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => readText(file).split("\n")[line - 1], { timeout: 20_000 }).toContain('padding: "var(--space-3)"');
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("12px"), 75_000);
    await expect(row).toHaveCount(0, { timeout: 20_000 });
  });

  await test.step("one Undo → the file is back and the finding returns", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("13px"), 75_000);
    await expect(row).toHaveCount(1, { timeout: 20_000 });
  });
});
