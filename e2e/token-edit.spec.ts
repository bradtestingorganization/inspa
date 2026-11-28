// Playwright project `token-edit` (derived from this file, see e2e/projects.mjs): edit a token's value (#423, #507): Edit --color-accent → live preview → Cancel → Keep writes tokens.css as one step → Undo; starts `inspa` itself
//
// E2E for editing a token's value in the Tokens list (#423, v3 criterion 7; ticket #507), with the fake
// agent: Components tab → Edit --color-accent → type a new colour → the New invoice button's background
// changes live before anything is written → Cancel puts it back → Edit again → Keep writes the tokens file
// as one History step and the button keeps the new colour after hot reload → Undo restores the old value.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, openToken, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-token-edit-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Edit --color-accent: live preview → Cancel restores → Keep writes tokens.css as one step → Undo", async ({ page }) => {
  test.setTimeout(180_000);
  const tokensFile = join(app, "src", "tokens.css");
  const original = readFileSync(tokensFile, "utf8");
  expect(original).toContain("--color-accent: #2b59ff;");
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const background = () => button.evaluate((el) => getComputedStyle(el).backgroundColor);
  const editor = page.getByRole("group", { name: "Edit --color-accent" });
  const blue = "rgb(43, 89, 255)";
  const pink = "rgb(214, 51, 132)";

  await test.step("open the Tokens list: the button is the accent blue", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    await expect.poll(background).toBe(blue);
    await openPanel(page, "components");
    await expect(page.locator('[data-token="--color-accent"]')).toBeVisible({ timeout: 30_000 });
  });

  await test.step("Edit → a new value previews on the page; nothing is written", async () => {
    await openToken(page, "--color-accent");
    await page.getByRole("button", { name: "Change this token" }).click();
    await expect(editor).toBeVisible();
    await editor.getByRole("textbox", { name: "--color-accent value" }).fill("#d63384");
    await expect.poll(background).toBe(pink);
    await expect(editor.getByRole("button", { name: "Keep" })).toBeEnabled();
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Cancel → the preview is gone, the button is blue again, the file untouched", async () => {
    await editor.getByRole("button", { name: "Cancel" }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(background).toBe(blue);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Edit again → Keep writes the new value into tokens.css as one History step", async () => {
    await openToken(page, "--color-accent");
    await page.getByRole("button", { name: "Change this token" }).click();
    await editor.getByRole("textbox", { name: "--color-accent value" }).fill("#d63384");
    await expect.poll(background).toBe(pink);
    await editor.getByRole("button", { name: "Keep" }).click();
    await expect(editor).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => readText(tokensFile), { timeout: 30_000 }).toContain("--color-accent: #d63384;");
    const diff = git(app, "diff", "-U0", "--", "src/tokens.css");
    const changed = diff.split("\n").filter((l) => /^[-+](?![-+])/.test(l));
    expect(changed).toEqual(["-  --color-accent: #2b59ff;", "+  --color-accent: #d63384;"]);
    // The real value arrives by hot reload (the preview was dropped on Keep).
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe(pink), 75_000);
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });

  await test.step("Undo → tokens.css is back and so is the blue", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => git(app, "status", "--porcelain"), { timeout: 60_000 }).toBe("");
    expect(readText(tokensFile)).toBe(original);
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe(blue), 75_000);
  });
});
