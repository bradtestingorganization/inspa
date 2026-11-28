// Playwright project `token-rename` (derived from this file, see e2e/projects.mjs): Rename a token (#454): --color-accent → --color-brand → preview lists every file:line → one step rewrites tokens.css, tokens.json and every var() → same colour → Undo; starts `inspa` itself
//
// E2E for Rename a token (#454), with the fake agent: Components tab → Rename… on --color-accent →
// a taken name is refused → --color-brand previews every file:line → Rename rewrites tokens.css,
// tokens.json and every var() reference as one step → the New invoice button keeps its colour →
// the git diff shows only renamed references → one Undo reverts every file.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, openToken, panelTab, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-token-rename-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("rename --color-accent → --color-brand across the repo as one step; the page keeps its colour; Undo reverts", async ({ page }) => {
  test.setTimeout(180_000);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const background = () => button.evaluate((el) => getComputedStyle(el).backgroundColor);
  const form = page.getByTestId("token-rename");
  const field = page.getByLabel("New name for --color-accent");
  const before = { bg: "", files: [] as string[], originals: new Map<string, string>() };

  await test.step("open Rename… on --color-accent", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    before.bg = await background();
    await openPanel(page, "components");
    await expect(page.locator('[data-token="--color-accent"]')).toBeVisible({ timeout: 30_000 });
    await openToken(page, "--color-accent");
    await page.getByRole("region", { name: "--color-accent details" }).getByRole("button", { name: "Rename", exact: true }).click();
    await expect(form).toBeVisible();
  });

  await test.step("a taken name is refused; a new one previews every file and line", async () => {
    await field.fill("--color-ink");
    await expect(form.getByRole("alert")).toContainText("already has --color-ink", { timeout: 15_000 });
    await expect(form.getByRole("button", { name: "Rename", exact: true })).toBeDisabled();
    await field.fill("--color-brand");
    await expect(form.getByRole("status")).toContainText(/\d+ lines in \d+ files will change/, { timeout: 15_000 });
    const changes = form.getByTestId("token-rename-change");
    await expect(changes.filter({ hasText: /^src\/components\/Button\.css:\d+/ }).first()).toBeVisible();
    await expect(changes.filter({ hasText: /^src\/tokens\.json:\d+/ }).first()).toBeVisible();
    const locs = await changes.locator(".ip-token-ref-loc").allTextContents();
    before.files = [...new Set(locs.map((l) => l.replace(/:\d+$/, "")))].sort();
    for (const f of before.files) before.originals.set(f, readFileSync(join(app, f), "utf8"));
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Rename: every reference changes, the button keeps its colour", async () => {
    await form.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(form).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('[data-token="--color-brand"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-token="--color-accent"]')).toHaveCount(0);
    const changed = git(app, "diff", "--name-only").split("\n").filter(Boolean).sort();
    expect(changed).toEqual(before.files);
    const diff = git(app, "diff", "-U0");
    const removed = diff.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---"));
    const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    expect(removed.length).toBeGreaterThan(0);
    // Every changed line is the same line with the name swapped.
    expect(added).toEqual(removed.map((l) => `+${l.slice(1).replace(/--color-accent(?![\w-])/g, "--color-brand").replace(/"color-accent"/g, '"color-brand"')}`));
    expect(readFileSync(join(app, "src", "tokens.css"), "utf8")).toContain("--color-accent-hover:");
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe(before.bg), 75_000);
  });

  await test.step("one History step; one Undo reverts every file", async () => {
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("history-step-1")).toBeVisible();
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => git(app, "status", "--porcelain"), { timeout: 60_000 }).toBe("");
    for (const [f, text] of before.originals) expect(readFileSync(join(app, f), "utf8")).toBe(text);
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe(before.bg), 75_000);
  });
});
