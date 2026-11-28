// E2E for state-scoped edits (#453), with the fake agent: select the invoices page's "Export" <Button>
// (variant secondary) → State: Hover → the Inspector's scope row says "Editing: Hover" and where it lands →
// background → --color-success → State: Disabled (no rule yet: the row says it adds one) → background →
// --color-warning-bg → Apply styles → Button.css has `.btn--secondary:hover` with the token and a new
// `.btn--secondary:disabled` rule beside it; the resting `.btn--secondary` background is unchanged.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-state-scope-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("force Hover on Export → restyle the state → Apply writes :hover (and a new :disabled) rule; rest unchanged", async ({ page }) => {
  test.setTimeout(180_000);
  const css = join(app, "src/components/Button.css");
  const original = readFileSync(css, "utf8");
  const frame = page.frameLocator(APP_FRAME);
  const target = frame.getByRole("button", { name: "Export" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const states = panel.getByRole("group", { name: "State" });
  const row = panel.getByTestId("state-scope");
  const editing = row.getByRole("group", { name: "Editing" });
  const bg = () => target.evaluate((el) => getComputedStyle(el).backgroundColor);
  const REST = "rgb(255, 255, 255)"; // --color-surface
  const SUCCESS = "rgb(18, 122, 70)"; // --color-success

  await test.step("select Export; no state forced, no scope row", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(async () => {
      await target.click();
      await expect(states).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    // The click leaves the pointer on the element, which is its real :hover; move away to read the rest state.
    await page.mouse.move(2, 2);
    await expect.poll(bg).toBe(REST);
    await expect(row).toHaveCount(0);
  });

  await test.step("Hover: the scope row defaults to Editing: Hover and names the :hover rule", async () => {
    await states.getByRole("button", { name: "Hover" }).click();
    await expect(target).toHaveAttribute("data-inspa-force", "hover");
    await expect(editing.getByRole("button", { name: "Hover" })).toHaveAttribute("aria-pressed", "true");
    await expect(editing.getByRole("button", { name: "Rest" })).toHaveAttribute("aria-pressed", "false");
    await expect(panel.getByTestId("state-scope-note")).toContainText(".btn--secondary:hover in src/components/Button.css");
  });

  await test.step("background → --color-success previews in the hover state only", async () => {
    await panel.getByTestId("colour-background").click();
    await panel.getByRole("button", { name: "Background --color-success", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect.poll(bg).toBe(SUCCESS);
  });

  await test.step("Disabled: no rule yet, so the row says it adds one beside .btn--secondary", async () => {
    await states.getByRole("button", { name: "Disabled" }).click();
    await expect(target).toHaveAttribute("data-inspa-force", "disabled");
    await expect(editing.getByRole("button", { name: "Disabled" })).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByTestId("state-scope-note")).toContainText("Adds .btn--secondary:disabled in src/components/Button.css");
    await panel.getByTestId("colour-background").click();
    await panel.getByRole("button", { name: "Background --color-warning-bg", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("2 changes previewing");
    expect(readFileSync(css, "utf8")).toBe(original); // previews touch no source
  });

  await test.step("Apply: the :hover rule gets the token, a :disabled rule is added, the rest is unchanged", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    const after = readFileSync(css, "utf8");
    expect(after).toContain(".btn--secondary:hover {\n  background: var(--color-success);\n}");
    expect(after).toContain(
      ".btn--secondary:hover {\n  background: var(--color-success);\n}\n\n.btn--secondary:disabled {\n  background-color: var(--color-warning-bg);\n}\n",
    );
    expect(after).toContain(".btn--secondary {\n  background: var(--color-surface);");
    expect(git(app, "status", "--porcelain").trim()).toBe("M src/components/Button.css");
  });

  await test.step("after hot reload, the resting Export button looks as before", async () => {
    await states.getByRole("button", { name: "Default" }).click();
    await expect(target).not.toHaveAttribute("data-inspa-force", /.*/);
    await expectInApp(page, () => expect.poll(bg, { timeout: 20_000 }).toBe(REST), 75_000);
  });
});
