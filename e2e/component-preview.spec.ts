// Playwright project `component-preview` (derived from this file, see e2e/projects.mjs): component scope (#260): preview across usages → Discard → Keep as one step; starts `inspa` itself
//
// E2E for the component-scope preview (#260), with the fake agent: select the "Export" <Button>
// → "The <Button> component" → prompt → Preview across usages → the edit runs in a scratch
// worktree (Button.tsx on disk unchanged), the sheet shows the harness from the preview's dev
// server and before/after close-ups of usages → Discard: nothing changed, worktree gone →
// preview again → Keep: Button.tsx is the preview's version and History has exactly one step.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, menuClick, openPanel, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-cpreview-");
  const started = await startInspa(tmp, {}, { screenshots: true });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("component scope: preview across usages → Discard changes nothing → preview again → Keep is one step", async ({ page }) => {
  test.setTimeout(240_000);
  const rel = join("src", "components", "Button.tsx");
  const file = join(tmp, rel);
  const original = readFileSync(file, "utf8");
  const worktree = join(tmp, ".inspa", "worktrees", "preview-button-a");
  const app = page.frameLocator('iframe[title="Your app"]');
  const button = app.getByRole("button", { name: "Export" });
  const sheet = page.getByTestId("component-preview");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));

  const preview = async () => {
    // (Re)select: removing a preview's worktree can reload the app, which drops the selection.
    await expect(async () => {
      await button.click();
      await expect(page.getByLabel(/The .*Button.* component/)).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.getByLabel(/The .*Button.* component/).check();
    await page.getByLabel("Describe the change").fill("Make every button stand out");
    await menuClick(page.getByTestId("preview-component"), "composer-more"); // Ink v8: under "More ways to ask"
    await expect(sheet).toHaveAttribute("data-state", "ready", { timeout: 150_000 });
  };

  await test.step("preview: the edit lives in a scratch worktree, shown on the harness and usages", async () => {
    await preview();
    expect(readFileSync(file, "utf8")).toBe(original);
    expect(readFileSync(join(worktree, rel), "utf8")).toContain('data-inspa-edit="a"');
    // The harness grid is served by the preview's own dev server, with the change in it.
    const harness = page.frameLocator('[data-testid="preview-harness"]');
    await expect(harness.locator('[data-inspa-edit="a"]').first()).toBeAttached({ timeout: 60_000 });
    // Before/after close-ups of the first usages on this page (real screenshots).
    const usage = sheet.getByTestId("preview-usage").first();
    await expect(usage).toBeVisible();
    const imgs = usage.locator("img");
    await expect(imgs).toHaveCount(2);
    for (const img of await imgs.all()) {
      await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0);
    }
  });

  await test.step("Discard: the working tree is untouched and the preview is gone", async () => {
    await page.getByTestId("preview-discard").click();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    expect(readFileSync(file, "utf8")).toBe(original);
    expect(existsSync(worktree)).toBe(false);
    expect(git(tmp, "branch", "--list", "inspa/*")).toBe("");
    expect(git(tmp, "status", "--porcelain", "--", "src")).toBe("");
  });

  await test.step("preview again → Keep: the change lands as one session step", async () => {
    await preview();
    const kept = readFileSync(join(worktree, rel), "utf8");
    await page.getByTestId("preview-keep").click();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    expect(readFileSync(file, "utf8")).toBe(kept);
    expect(existsSync(worktree)).toBe(false);
    await expectInApp(page, () => expect(app.locator('[data-inspa-edit="a"]').first()).toBeAttached({ timeout: 20_000 }), 75_000);
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toContainText("Make every button stand out");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });
});
