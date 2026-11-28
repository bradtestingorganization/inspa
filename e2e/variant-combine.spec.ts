// Playwright project `variant-combine` (derived from this file, see e2e/projects.mjs): Combine options (#472): 3 options → select A + C → Combine → a 4th tile "Combined from A + C" → Pick it; starts `inspa` itself
//
// E2E for Combine options on the variant board (#472), with the fake agent on examples/invoices:
// 3 options → select A and C → Combine → tick A's and C's change (overlapping: flagged, then merged)
// → a 4th tile "Combined from A + C" appears with its edit highlighted → Pick it → the app's file is
// the combined option's, and no worktree or branch is left.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-variant-combine-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("3 options → Combine A + C → a 4th tile appears → Pick it", async ({ page }) => {
  test.setTimeout(300_000);
  const rel = join("src", "billing", "InvoiceTable.tsx");
  const file = join(app, rel);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const slug = "bolder-header";
  const board = page.getByTestId("board-view");
  const wt = (id: string) => readFileSync(join(app, ".inspa", "worktrees", id, rel), "utf8");
  const header = (letter: string) =>
    page.frameLocator(`iframe[title="Variant ${letter} preview"]`).getByRole("columnheader", { name: "Customer" });

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
  await page.getByRole("button", { name: "Create 3" }).click();
  for (const l of ["a", "b", "c"]) await expect(board.getByTestId(`variant-${slug}-${l}`)).toBeVisible({ timeout: 150_000 });
  for (const l of ["A", "B", "C"]) await expect(header(l)).toHaveAttribute("data-inspa-edit", l.toLowerCase(), { timeout: 60_000 });
  const aFile = wt(`${slug}-a`);

  await test.step("Combine A + C", async () => {
    await board.getByLabel("Select A").check();
    await board.getByLabel("Select C").check();
    await board.getByTestId("combine-selected").click();
    const sheet = page.getByTestId("combine-sheet");
    await expect(sheet).toBeVisible();
    await sheet.locator(`[data-testid^="combine-hunk-${slug}-a-"]`).first().check();
    await sheet.locator(`[data-testid^="combine-hunk-${slug}-c-"]`).first().check();
    // The fake agent's options all change the same lines: flagged before running.
    await expect(sheet.getByTestId("combine-conflicts")).toContainText("A and C both change src/billing/InvoiceTable.tsx");
    await sheet.getByLabel(/Note for the combined option/).fill("A's colour wins");
    await sheet.getByTestId("combine-run").click();

    const d = board.getByTestId(`variant-${slug}-combined-d`);
    await expect(d).toBeVisible({ timeout: 150_000 });
    await expect(sheet).toHaveCount(0);
    await expect(board.getByTestId(`combined-${slug}-combined-d`)).toHaveText("Combined from A + C");
    await expect(board.locator(`article[data-testid^="variant-${slug}-"]`)).toHaveCount(4);
    // Its edit is highlighted like the others' (#168).
    await expect(header("D")).toHaveAttribute("data-inspa-edit", "d", { timeout: 60_000 });
    // The source options are untouched.
    expect(wt(`${slug}-a`)).toBe(aFile);
    expect(git(app, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").sort()).toEqual([
      `inspa/${slug}-a`,
      `inspa/${slug}-b`,
      `inspa/${slug}-c`,
      `inspa/${slug}-combined-d`,
    ]);
  });

  await test.step("Pick the combined option", async () => {
    const optionD = wt(`${slug}-combined-d`);
    await board.getByTestId(`pick-${slug}-combined-d`).click();
    await expect(board).toHaveCount(0, { timeout: 60_000 });
    expect(readFileSync(file, "utf8")).toBe(optionD);
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(app, "branch", "--list", "inspa/*")).toBe("");
  });
});
