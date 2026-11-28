// Playwright project `recent-tokens` (derived from this file, see e2e/projects.mjs): Recent tokens (#392, #411): Colour --color-accent on the title → Apply → Recent chip on the subtitle → Apply → its source uses the token, 2 History steps; starts `inspa` itself
//
// E2E for Recent tokens (#392; ticket #411, v3 criterion 7), with the fake agent: select the page
// title → pick Colour --color-accent in the Inspector → Apply (one edit) → the Inspector's Recent
// row lists the token → select the subtitle → click the Recent chip → Apply → the subtitle's source
// line now uses var(--color-accent), and History has a second step for it.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-recent-tokens-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("a token applied to the title shows in Recent; its chip applies it to the subtitle as one History step", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(app, "src", "layout", "PageHeader.tsx");
  const lines = readText(file).split("\n");
  const titleLine = lines.findIndex((l) => l.includes('className="page-header__title"')) + 1;
  const subtitleLine = lines.findIndex((l) => l.includes('className="page-header__subtitle"')) + 1;
  expect(titleLine).toBeGreaterThan(0);
  expect(subtitleLine).toBeGreaterThan(0);

  const frame = page.frameLocator(APP_FRAME);
  const title = frame.locator("h1.page-header__title");
  const subtitle = frame.locator("p.page-header__subtitle");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const target = panel.getByTestId("inspector-target");
  const recent = panel.getByTestId("recent-tokens");
  const chip = recent.getByRole("button", { name: "Colour --color-accent", exact: true });
  const accent = "rgb(43, 89, 255)";
  const colour = (el: typeof title) => el.evaluate((e) => getComputedStyle(e).color);

  await test.step("select the title: no Recent row yet", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(subtitle).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(async () => {
      await title.click();
      await expect(target).toContainText(`PageHeader.tsx:${titleLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await panel.getByTestId("colour-colour").click();
    await expect(panel.getByRole("button", { name: "Colour --color-accent", exact: true })).toBeVisible();
    await expect(recent).toHaveCount(0);
  });

  await test.step("Colour --color-accent → Apply: one edit on the title, and Recent lists the token", async () => {
    await panel.getByRole("button", { name: "Colour --color-accent", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    const edited = readText(file).split("\n");
    expect(edited[titleLine - 1]).toContain("var(--color-accent)");
    expect(edited[subtitleLine - 1]).toBe(lines[subtitleLine - 1]);
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(title).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(() => colour(title), { timeout: 20_000 }).toBe(accent), 75_000);
  });

  await test.step("select the subtitle, click the Recent chip → Apply: the subtitle's source uses the token", async () => {
    await expect(async () => {
      await subtitle.click();
      await expect(target).toContainText(`PageHeader.tsx:${subtitleLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(chip).toBeEnabled({ timeout: 10_000 });
    const before = git(app, "diff");
    await chip.click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    // The chip only sets a pending change: nothing is written until Apply.
    expect(git(app, "diff")).toBe(before);
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => readText(file).split("\n")[subtitleLine - 1], { timeout: 10_000 }).toContain("var(--color-accent)");
    expect(git(app, "status", "--porcelain").trim().split("\n")).toEqual(["M src/layout/PageHeader.tsx"]);
    await expect(subtitle).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(() => colour(subtitle), { timeout: 20_000 }).toBe(accent), 75_000);
  });

  await test.step("History has a step for each apply", async () => {
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-2")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("history-step-3")).toHaveCount(0);
  });
});
