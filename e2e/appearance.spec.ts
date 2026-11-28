// Playwright project `appearance` (derived from this file, see e2e/projects.mjs): Inspector Align / Opacity / Hide (#404): title → center + opacity → Hide, unhide via Layers → Apply → Undo; starts `inspa` itself
//
// E2E for the Inspector's appearance controls (#404), with the fake agent: select the demo's page
// title → Align Center and Opacity − (both preview live) → Hide it (Layers marks the row) → select
// something else, pick the hidden title from Layers and turn Hide off → Apply is one code edit with
// text-align and opacity → Undo puts the file back.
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
  app = makeDemoCopy(".e2e-appearance-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("title: Align center + Opacity → Hide, unhide from Layers → Apply is one edit → Undo restores it", async ({ page }) => {
  test.setTimeout(180_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const title = frame.locator("h1.page-header__title");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const tree = page.getByRole("tree", { name: "Page layers" });
  const titleRow = tree.getByRole("treeitem", { name: 'h1 "Invoices"' });
  const look = () => title.evaluate((el) => `${getComputedStyle(el).textAlign} ${getComputedStyle(el).opacity} ${getComputedStyle(el).display}`);

  await test.step("select the title", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(async () => {
      await title.click();
      await expect(panel.getByTestId("token-font-size")).toHaveText("--font-size-xl", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(panel.getByRole("button", { name: /^Overflow\s/ })).toContainText("visible");
    await expect(panel.getByRole("textbox", { name: "Opacity" })).toHaveValue("1");
    await expect(panel.getByRole("button", { name: "Hide" })).toHaveAttribute("aria-pressed", "false");
  });

  await test.step("Align center and Opacity − preview live (no opacity tokens: 5% steps, off-system)", async () => {
    await panel.getByRole("group", { name: "Align" }).getByRole("button", { name: "Center" }).click();
    await panel.getByRole("button", { name: "Smaller opacity" }).click();
    await expect(panel.getByRole("textbox", { name: "Opacity" })).toHaveValue("0.95");
    await expect(panel.getByTestId("off-opacity")).toContainText("off-system");
    await expect(page.getByTestId("inspector-pending")).toHaveText("2 changes previewing");
    await expect.poll(look).toBe("center 0.95 block");
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Hide: the title disappears and Layers marks its row", async () => {
    await panel.getByRole("button", { name: "Hide" }).click();
    await expect(panel.getByRole("button", { name: "Hide" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(look).toBe("center 0.95 none");
    await expect(title).toBeHidden();
    await openPanel(page, "layers");
    await expect(panel).toBeVisible(); // Layers (left) and the Inspector (right) show side by side
    await expect(titleRow).toHaveAttribute("data-hidden", "true", { timeout: 15_000 });
    await expect(titleRow.getByTestId("layer-hidden")).toHaveText("hidden");
  });

  await test.step("select something else, then the hidden title from Layers, and show it again", async () => {
    const target = panel.getByTestId("inspector-target");
    await expect(async () => {
      await frame.getByRole("table").click({ position: { x: 5, y: 5 } });
      await expect(target).not.toContainText("PageHeader", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await titleRow.click();
    await expect(target).toContainText("PageHeader", { timeout: 15_000 });
    await expect(titleRow).toHaveAttribute("aria-selected", "true");
    await expect(titleRow).toHaveAttribute("data-hidden", "true");
    const hide = panel.getByRole("button", { name: "Hide" });
    await expect(hide).toHaveAttribute("aria-pressed", "true");
    await hide.click();
    await expect(hide).toHaveAttribute("aria-pressed", "false");
    await expect.poll(look).toBe("center 0.95 block");
    await expect(page.getByTestId("inspector-pending")).toHaveText("2 changes previewing");
    await expect(titleRow).not.toHaveAttribute("data-hidden", "true");
  });

  await test.step("Apply → one code edit with text-align and opacity", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").trim().split("\n")).toHaveLength(1);
    const diff = git(app, "diff");
    expect(diff).toMatch(/textAlign: "center"/);
    expect(diff).toMatch(/opacity: "0\.95"/);
    expect(diff).not.toMatch(/display/);
    await expect(title).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(look, { timeout: 20_000 }).toBe("center 0.95 block"), 75_000);
  });

  await test.step("Undo → the file is back", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => git(app, "status", "--porcelain"), { timeout: 60_000 }).toBe("");
    await expectInApp(page, () => expect.poll(look, { timeout: 20_000 }).toBe("start 1 block"), 75_000);
  });
});
