// Playwright project `nudge` (derived from this file, see e2e/projects.mjs): keyboard nudge (#305): New invoice → ↓ → --space-1 top margin → Enter writes it → Undo; starts `inspa` itself
//
// E2E for keyboard nudge (#305, v3 criterion 7), with the fake agent: select the demo's "New invoice"
// button → ↓ (README: "↑ / ↓ make the top margin one spacing token smaller / larger") → the pending
// Inspector change is the next spacing token (--space-1) and previews live → Enter applies it: the
// source gets the token, the app hot-reloads with it → Undo puts the file back.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-nudge-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("New invoice → ↓ → --space-1 top margin pending → Enter writes it → hot reload → Undo restores", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(line).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const marginTop = () => button.evaluate((el) => getComputedStyle(el).marginTop);

  await test.step("select New invoice with the Inspector open", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    // The selection chip is on the Prompt tab: select there, then open the Inspector.
    await selectInApp(page, button, `InvoicesPage.tsx:${line}`);
    await openPanel(page, "inspector");
    await expect(panel.getByRole("textbox", { name: "Margin", exact: true })).toHaveValue("0px");
    expect(await marginTop()).toBe("0px");
  });

  await test.step("↓ → the top margin is the next spacing token, previewed live, file untouched", async () => {
    // Focus back on the canvas (the Inspector tab has it now, and arrows there would switch tabs):
    // clicking the selected element keeps it selected, and the overlay forwards the key.
    await button.click();
    await page.keyboard.press("ArrowDown");
    await expect(panel.getByRole("textbox", { name: "Margin", exact: true })).toHaveValue(/^var\(--space-1\)/);
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect.poll(marginTop).toBe("4px");
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Enter → one edit writes the token into the source, the app hot-reloads with it", async () => {
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(page.getByTestId("inspector-pending")).toHaveText("No changes");
    const after = readText(file);
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/billing/InvoicesPage.tsx"]);
    expect(after.split("\n")[line - 1]).toContain('margin: "var(--space-1) 0px 0px"');
    await expect(button).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(marginTop, { timeout: 20_000 }).toBe("4px"), 75_000);
  });

  await test.step("Undo → the file is back and so is the margin", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(marginTop, { timeout: 20_000 }).toBe("0px"), 75_000);
  });
});
