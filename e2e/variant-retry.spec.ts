// Playwright project `variant-retry` (derived from this file, see e2e/projects.mjs): Retry on the board (#444): 3 options → Retry B → B's preview changes, A/C unchanged → Pick B; starts `inspa` itself
//
// E2E for Retry on the variant board (#444), with the fake agent: 3 options → Retry B → B's tile shows a
// new preview (a fresh run: the fake agent's attempt 2 uses another colour) while A and C keep their
// branch, URL and files → Pick B → the app's file is the retried option's, and no worktree or branch is left.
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
  app = makeDemoCopy(".e2e-variant-retry-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("3 options → Retry B → B's preview changes, A/C unchanged → Pick B", async ({ page }) => {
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
  const bg = (letter: string) => header(letter).evaluate((el) => getComputedStyle(el).backgroundColor);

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

  const urlOf = (letter: string) => page.locator(`iframe[title="Variant ${letter} preview"]`).getAttribute("src");
  const before = { a: await urlOf("A"), b: await urlOf("B"), c: await urlOf("C") };
  const aFile = wt(`${slug}-a`);
  const cFile = wt(`${slug}-c`);
  const bBg = await bg("B");
  const aBg = await bg("A");

  await test.step("Retry B: only B's tile is rebuilt", async () => {
    await board.getByRole("button", { name: "Retry B" }).click();
    const nb = board.getByTestId(`variant-${slug}-retry-b`);
    await expect(nb).toBeVisible({ timeout: 150_000 });
    await expect(board.getByTestId(`variant-${slug}-b`)).toHaveCount(0);
    await expect(board.getByTestId(`attempt-${slug}-retry-b`)).toHaveText("try 2");
    await expect(header("B")).toHaveAttribute("data-inspa-edit", "b", { timeout: 60_000 });
    expect(await urlOf("B")).not.toBe(before.b);
    expect(await bg("B")).not.toBe(bBg);
    expect(wt(`${slug}-retry-b`)).toContain("--inspa-fake-b-2");
    // A and C: same dev servers, same files, same look.
    expect(await urlOf("A")).toBe(before.a);
    expect(await urlOf("C")).toBe(before.c);
    expect(wt(`${slug}-a`)).toBe(aFile);
    expect(wt(`${slug}-c`)).toBe(cFile);
    expect(await bg("A")).toBe(aBg);
    // The old B's worktree and branch are gone.
    expect(existsSync(join(app, ".inspa", "worktrees", `${slug}-b`))).toBe(false);
    expect(git(app, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").sort()).toEqual([
      `inspa/${slug}-a`,
      `inspa/${slug}-c`,
      `inspa/${slug}-retry-b`,
    ]);
  });

  await test.step("Pick the retried B", async () => {
    const optionB = wt(`${slug}-retry-b`);
    await board.getByTestId(`pick-${slug}-retry-b`).click();
    await expect(board).toHaveCount(0, { timeout: 60_000 });
    expect(readFileSync(file, "utf8")).toBe(optionB);
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(app, "branch", "--list", "inspa/*")).toBe("");
  });
});
