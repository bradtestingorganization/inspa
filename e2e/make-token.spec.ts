// Playwright project `make-token` (derived from this file, see e2e/projects.mjs): Make token (#409, #467): New invoice → off-system background → Make token --color-brand-pink → tokens.css + var() in one step → Undo; starts `inspa` itself
//
// E2E for Make token (#409, v3 criterion 7), with the fake agent: select the demo's "New invoice"
// button → Inspector → type an off-system background (#ff3366) → the off-system badge offers
// Make token → the form prefills --color-ff3366 and names src/tokens.css → rename it
// --color-brand-pink → Make token and apply → tokens.css gains `--color-brand-pink: #ff3366;` next
// to the other colours and the call site uses var(--color-brand-pink), as one History step → the
// button renders pink after hot reload → one Undo reverts both files.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, panelTab, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-make-token-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("make token: off-system background → --color-brand-pink in tokens.css + var() at the call site, one step → Undo", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const tokensFile = join(app, "src", "tokens.css");
  const original = readFileSync(file, "utf8");
  const tokensOriginal = readFileSync(tokensFile, "utf8");
  expect(tokensOriginal).not.toContain("--color-brand-pink");
  const line = original.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(line).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const background = () => button.evaluate((el) => getComputedStyle(el).backgroundColor);
  const before = { bg: "" };

  await test.step("select New invoice, type an off-system background", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    before.bg = await background();
    expect(before.bg).not.toBe("rgb(255, 51, 102)");
    await selectInApp(page, button, `InvoicesPage.tsx:${line}`);
    await openPanel(page, "inspector");
    const row = panel.locator('[data-prop="background-color"]');
    await row.locator("input.ip-insp-input").fill("#ff3366");
    await expect(row).toHaveAttribute("data-changed", "true");
    await expect(panel.getByTestId("off-background-color")).toContainText("off-system");
    await expect.poll(background, { timeout: 15_000 }).toBe("rgb(255, 51, 102)"); // live preview
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Make token → name it --color-brand-pink → Make token and apply", async () => {
    await panel.getByTestId("off-background-color").getByRole("button", { name: "Make token" }).click();
    const form = panel.getByTestId("make-token-background-color");
    await expect(form).toBeVisible();
    const name = form.getByRole("textbox");
    await expect(name).toHaveValue("--color-ff3366");
    // The dry run names the tokens file before anything is written.
    await expect(form.getByRole("status")).toContainText("src/tokens.css", { timeout: 15_000 });
    // A name the design system already has is refused as you type.
    await name.fill("--color-accent");
    await expect(form.getByRole("status")).toContainText("already has --color-accent");
    await expect(form.getByRole("button", { name: "Make token and apply" })).toBeDisabled();
    await name.fill("--color-brand-pink");
    await expect(form.getByRole("status")).toContainText("adds --color-brand-pink: #ff3366 to src/tokens.css");
    expect(git(app, "status", "--porcelain")).toBe("");
    await form.getByRole("button", { name: "Make token and apply" }).click();
  });

  await test.step("tokens.css gains the token and the call site uses var(--color-brand-pink)", async () => {
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect
      .poll(() => git(app, "status", "--porcelain").split("\n").map((l) => l.trim()).sort(), { timeout: 15_000 })
      .toEqual(["M src/billing/InvoicesPage.tsx", "M src/tokens.css"]);
    const tokens = readText(tokensFile);
    expect(tokens).toMatch(/--color-brand-pink:\s*#ff3366;/);
    // Placed with the other colour tokens, before the spacing scale.
    expect(tokens.indexOf("--color-brand-pink")).toBeLessThan(tokens.indexOf("--space-1:"));
    expect(tokens.indexOf("--color-brand-pink")).toBeGreaterThan(tokens.indexOf("--color-accent:"));
    const source = readText(file);
    expect(source).toContain("var(--color-brand-pink)");
    expect(source).not.toContain("#ff3366");
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe("rgb(255, 51, 102)"), 75_000);
    await expect(button).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
  });

  await test.step("History has one step for both files; one Undo reverts both", async () => {
    // Under load a late re-render can swallow the first click (the Inspector tab stays selected), so retry it.
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("history-step-1").first()).toBeVisible();
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expect.poll(() => readText(tokensFile), { timeout: 15_000 }).toBe(tokensOriginal);
    await expectInApp(page, () => expect.poll(background, { timeout: 20_000 }).toBe(before.bg), 75_000);
  });
});
