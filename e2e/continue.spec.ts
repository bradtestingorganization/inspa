// Playwright project `continue` (derived from this file, see e2e/projects.mjs): "Continue with this option" (#208): 3 options → continue with B → prompt again; starts `inspa` itself
//
// E2E for Pick (#208, #335; formerly "Continue with this option"), with the fake agent: prompt → 3 options →
// Pick B → the files on disk are option B's, every option's worktree and branch is
// gone, and the app is back with the same element selected → prompt again → the session's
// history has 2 steps (the option, then the follow-up edit).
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
  app = makeDemoCopy(".e2e-continue-");
  const started = await startInspa(app);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("3 options → Pick B → files are option B → prompt again → 2 steps in the session", async ({ page }) => {
  test.setTimeout(240_000);
  const rel = join("src", "billing", "InvoiceTable.tsx");
  const file = join(app, rel);
  const before = readFileSync(file, "utf8");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const chip = page.getByTestId("selection-chip");
  const slug = "bolder-header";
  const board = page.getByTestId("board-view");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  await test.step("give me 3 options", async () => {
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    for (const l of ["a", "b", "c"]) await expect(board.getByTestId(`variant-${slug}-${l}`)).toBeVisible({ timeout: 150_000 });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  const optionB = readFileSync(join(app, ".inspa", "worktrees", `${slug}-b`, rel), "utf8");
  expect(optionB).toContain('data-inspa-edit="b"');

  await test.step("Pick B: option B's files land in the app, the options are cleaned up", async () => {
    await board.getByTestId(`pick-${slug}-b`).click();
    await expect(board).toHaveCount(0, { timeout: 60_000 });
    expect(readFileSync(file, "utf8")).toBe(optionB);
    await expectInApp(page, () => expect(target).toHaveAttribute("data-inspa-edit", "b", { timeout: 20_000 }));
    await expect(page.getByTestId("undo-note")).toContainText("Picked option B");
    await expect(chip).toContainText("<InvoiceTable>");
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(app, "branch", "--list", "inspa/*")).toBe("");
    // HEAD and the index are untouched: the step lives in the working tree and the session.
    expect(git(app, "diff", "--cached", "--name-only")).toBe("");
    expect(git(app, "log", "--oneline").split("\n")).toHaveLength(1);
  });

  await test.step("prompt again on the same selection", async () => {
    // Pick rewrote the file under the old selection token: select the same element again once the preview shows option B.
    await expect(async () => {
      await target.click();
      await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await page.getByLabel("Describe the change").fill("A bit softer");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    expect(readFileSync(file, "utf8")).toContain('data-inspa-edit="a"');
    await expectInApp(page, () => expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 20_000 }));
  });

  await test.step("the session's history shows 2 steps", async () => {
    const body = (await page.evaluate(async () => (await fetch("/api/session")).json())) as {
      session: { cur: number; steps: { kind: string; prompt?: string; summary?: string }[] };
    };
    const steps = body.session.steps.slice(1); // step 0 is the session start
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ kind: "variant", prompt: "Bolder header, give me 3 options" });
    expect(steps[0]!.summary).toMatch(/^option B/);
    expect(steps[1]).toMatchObject({ kind: "prompt", prompt: "A bit softer" });
    expect(body.session.cur).toBe(2);
  });
});
