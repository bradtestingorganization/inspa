// Playwright project `states` (derived from this file, see e2e/projects.mjs): states preview (#265): force :hover on the Button → token → Apply edits the :hover rule; starts `inspa` itself
//
// E2E for the states preview (#265), with the fake agent: select the demo's "New invoice"
// <Button> → Inspector → State: Hover (the overlay forces :hover, no source change) → set the
// background to a token → Apply → the `.btn--primary:hover` rule in Button.css changes (and
// only it), and Default puts the button back to its resting look.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-states-");
  const started = await startInspa(app);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("force hover on the Button → change its background to a token → Apply edits the :hover rule", async ({ page }) => {
  test.setTimeout(120_000);
  const css = join(app, "src/components/Button.css");
  const original = readFileSync(css, "utf8");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const states = panel.getByRole("group", { name: "State" });
  const bg = () => target.evaluate((el) => getComputedStyle(el).backgroundColor);
  // --color-accent #2b59ff, --color-accent-hover #1f47e0, --color-success #127a46.
  const REST = "rgb(43, 89, 255)";
  const HOVER = "rgb(31, 71, 224)";
  const SUCCESS = "rgb(18, 122, 70)";

  await test.step("select the button in the Inspector", async () => {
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
  });

  await test.step("Hover forces :hover in the canvas and the Inspector shows its styles and rule", async () => {
    await states.getByRole("button", { name: "Hover" }).click();
    await expect(target).toHaveAttribute("data-inspa-force", "hover");
    await expect.poll(bg).toBe(HOVER);
    await expect(panel.getByLabel("Background", { exact: true })).toHaveValue(HOVER);
    await expect(page.getByTestId("inspector-state")).toContainText(".btn--primary:hover in src/components/Button.css");
    expect(readFileSync(css, "utf8")).toBe(original); // forcing touches no source
  });

  await test.step("set the hover background to a token: it previews only in the hover state", async () => {
    await panel.getByTestId("colour-background").click();
    await panel.getByRole("button", { name: "Background --color-success", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect.poll(bg).toBe(SUCCESS);
    await states.getByRole("button", { name: "Default" }).click();
    await expect(target).not.toHaveAttribute("data-inspa-force", /.*/);
    // The click leaves the pointer on the element, which is its real :hover; move away to read the rest state.
    await page.mouse.move(2, 2);
    await expect.poll(bg).toBe(REST);
    await states.getByRole("button", { name: "Hover" }).click();
    await expect.poll(bg).toBe(SUCCESS);
  });

  await test.step("Apply → the code changes in the :hover rule, and only there", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    const after = readFileSync(css, "utf8");
    expect(after).toContain(".btn--primary:hover {\n  background: var(--color-success);\n}");
    expect(after).toContain(".btn--primary {\n  background: var(--color-accent);");
    expect(git(app, "status", "--porcelain")).toBe("M src/components/Button.css");
    // The real change arrives by hot reload, still in the forced hover state.
    await expect(target).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(bg, { timeout: 20_000 }).toBe(SUCCESS), 75_000);
  });

  await test.step("clearing the state restores normal rendering", async () => {
    await states.getByRole("button", { name: "Default" }).click();
    await expect(target).not.toHaveAttribute("data-inspa-force", /.*/);
    // The click leaves the pointer on the element, which is its real :hover; move away to read the rest state.
    await page.mouse.move(2, 2);
    await expect.poll(bg).toBe(REST);
  });
});
