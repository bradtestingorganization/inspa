// Playwright project `eyedropper` (derived from this file, see e2e/projects.mjs): Eyedropper (#382): New invoice → I → hover/click the Paid pill → Set background → Apply writes --color-success-bg → Undo; starts `inspa` itself
//
// E2E for the Eyedropper (#382, v3 criterion 7), with the fake agent: select the demo's "New invoice"
// button → I (pick mode) → hover the "Paid" status pill: its background reads as --color-success-bg →
// click picks it without changing the selection → Set background-color → the Inspector shows one
// pending token change, previewed live → Apply styles writes the token (not the raw value) into the
// source → Undo puts the file back.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-eyedropper-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("pick the status pill's background → apply it to New invoice → the source uses the token → Undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(line).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const pill = frame.locator(".pill--paid").first();
  const dropper = page.getByTestId("eyedropper");
  const background = () => button.evaluate((el) => getComputedStyle(el).backgroundColor);
  const SUCCESS_BG = "rgb(227, 246, 236)";

  await test.step("select New invoice, then I turns on pick mode", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, button, `InvoicesPage.tsx:${line}`);
    expect(await background()).not.toBe(SUCCESS_BG);
    // Focus is in the app frame: the overlay forwards I to the workspace.
    await page.keyboard.press("i");
    await expect(dropper).toBeVisible();
    await expect(page.getByTestId("eyedropper-tool")).toHaveAttribute("aria-pressed", "true");
  });

  await test.step("hover the Paid pill → its colours with their tokens", async () => {
    await pill.hover();
    const rows = page.getByTestId("eyedropper-hover");
    await expect(rows.locator('[data-role="background"]')).toContainText("--color-success-bg");
    await expect(rows.locator('[data-role="text"]')).toContainText("--color-success");
  });

  await test.step("click picks it: the selection stays New invoice, the app saw no click", async () => {
    await pill.click();
    await expect(page.getByTestId("eyedropper-use")).toHaveText("Set background-color: --color-success-bg");
    await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${line}`);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Set → one pending token change in the Inspector, previewed live", async () => {
    await page.getByTestId("eyedropper-use").click();
    await expect(dropper).toBeHidden();
    const panel = page.getByRole("complementary", { name: "Inspector" });
    await expect(panel.getByRole("textbox", { name: "Background", exact: true })).toHaveValue(/^var\(--color-success-bg\)/);
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect.poll(background).toBe(SUCCESS_BG);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Apply styles → the source gets the token, not the raw colour", async () => {
    await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/billing/InvoicesPage.tsx"]);
    const edited = readText(file).split("\n")[line - 1]!;
    expect(edited).toContain('backgroundColor: "var(--color-success-bg)"');
    expect(edited).not.toMatch(/#e3f6ec|227, 246, 236/i);
    await expect(button).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe(SUCCESS_BG), 75_000);
  });

  await test.step("Undo → the file is back", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  });
});
