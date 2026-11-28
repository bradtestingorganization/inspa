// Playwright project `typography` (derived from this file, see e2e/projects.mjs): Type in the Inspector (#341): page title → size + weight tokens → Apply (one step) → Undo; starts `inspa` itself
//
// E2E for typography in the Inspector (#341), with the fake agent: select the demo's page title
// ("Invoices") → Inspector → Type shows its family, size and weight as tokens → step the size to
// another heading token and the weight to a different weight token (both preview live) → Apply is
// one History step that writes both tokens into the code → Undo puts the file back.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-typography-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("page title → heading size + weight tokens → Apply is one step → Undo restores it", async ({ page }) => {
  test.setTimeout(150_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const title = frame.getByRole("heading", { name: "Invoices", level: 1 });
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const style = () => title.evaluate((el) => `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontWeight}`);

  await test.step("select the title: Type shows its family, size and weight tokens", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(async () => {
      await title.click();
      await expect(panel.getByTestId("token-font-size")).toHaveText("--font-size-xl", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(panel.getByRole("heading", { name: "Type" })).toBeVisible();
    await expect(panel.getByTestId("token-font-weight")).toHaveText("--font-weight-semibold");
    await expect(panel.getByTestId("token-font-family")).toHaveText("--font-sans");
    await expect(panel.getByTestId("token-color")).toHaveText("--color-ink");
    await expect(panel.getByRole("button", { name: "Add font…" })).toBeVisible();
    await expect.poll(style).toBe("24px 600");
  });

  await test.step("step size to --font-size-lg and weight to --font-weight-medium: both preview live", async () => {
    await panel.getByRole("button", { name: "Smaller size" }).click();
    await panel.getByRole("button", { name: "Smaller weight" }).click();
    await expect(panel.getByTestId("token-font-size")).toHaveText("--font-size-lg");
    await expect(panel.getByTestId("token-font-weight")).toHaveText("--font-weight-medium");
    await expect(page.getByTestId("inspector-pending")).toHaveText("2 changes previewing");
    await expect.poll(style).toBe("18px 500");
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Apply → one History step that writes both tokens", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    const changed = git(app, "status", "--porcelain").trim().split("\n");
    expect(changed).toHaveLength(1);
    const diff = git(app, "diff");
    expect(diff).toContain("var(--font-size-lg)");
    expect(diff).toContain("var(--font-weight-medium)");
    // The real change arrives by hot reload (the preview is gone).
    await expect(title).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(style, { timeout: 20_000 }).toBe("18px 500"), 75_000);
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toBeVisible();
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });

  await test.step("Undo → the file is back", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => git(app, "status", "--porcelain"), { timeout: 60_000 }).toBe("");
    await expectInApp(page, () => expect.poll(style, { timeout: 20_000 }).toBe("24px 600"), 75_000);
  });
});
