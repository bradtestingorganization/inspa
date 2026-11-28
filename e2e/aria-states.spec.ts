// Playwright project `aria-states` (derived from this file, see e2e/projects.mjs): ancestor and ARIA states (#368): the sidebar Help disclosure → Hover styles its chevron, Expanded rotates it (aria-expanded untouched), Default restores; starts `inspa` itself
//
// E2E for ancestor-driven and ARIA states (#368): select the demo sidebar's Help disclosure
// <button aria-expanded="false"> → Inspector → State offers Expanded (it can take it and its
// rules use it), but a plain <p> gets no ARIA states → Hover styles the chevron *inside* the
// button through `.sidebar__toggle:hover .sidebar__chevron` → Expanded rotates it through
// `.sidebar__toggle[aria-expanded="true"] .sidebar__chevron` without touching aria-expanded
// → Default restores everything, and no source changed.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-aria-states-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Help disclosure: Hover styles the chevron inside, Expanded opens it in the canvas only, Default restores", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const toggle = frame.getByRole("button", { name: "Help" });
  const chevron = frame.locator(".sidebar__chevron");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const states = panel.getByRole("group", { name: "State" });
  const color = () => chevron.evaluate((el) => getComputedStyle(el).color);
  const rotate = () => chevron.evaluate((el) => getComputedStyle(el).rotate);
  // --color-border #e3e5ea (resting), --color-accent-contrast #ffffff (hover / open).
  const REST = "rgb(227, 229, 234)";
  const LIT = "rgb(255, 255, 255)";

  await test.step("a plain element is offered no ARIA states", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(toggle).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    const heading = frame.getByRole("heading", { level: 1 }).first();
    await expect(async () => {
      await heading.click();
      await expect(states).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(states.getByRole("button", { name: "Hover" })).toBeVisible();
    await expect(states.getByRole("button", { name: "Expanded" })).toHaveCount(0);
    await expect(states.getByRole("button", { name: "Checked" })).toHaveCount(0);
  });

  await test.step("the disclosure button is offered Expanded (and not Checked or Selected)", async () => {
    await expect(async () => {
      await toggle.click();
      await expect(states.getByRole("button", { name: "Expanded" })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(states.getByRole("button", { name: "Checked" })).toHaveCount(0);
    await expect(states.getByRole("button", { name: "Selected" })).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await page.mouse.move(0, 0); // off the button: the real :hover would light the chevron too
    await expect.poll(color).toBe(REST);
    await expect.poll(rotate).toBe("none");
  });

  await test.step("Hover on the button styles the chevron inside it (ancestor-driven rule)", async () => {
    await states.getByRole("button", { name: "Hover" }).click();
    await expect(toggle).toHaveAttribute("data-inspa-force", "hover");
    await expect.poll(color).toBe(LIT);
    await expect(page.getByTestId("inspector-state-inside")).toContainText(".sidebar__toggle:hover .sidebar__chevron");
  });

  await test.step("Expanded opens it in the canvas only: the app's aria-expanded stays false", async () => {
    await states.getByRole("button", { name: "Expanded" }).click();
    await expect(toggle).toHaveAttribute("data-inspa-force", "expanded");
    await expect.poll(rotate).toBe("90deg");
    await expect.poll(color).toBe(LIT);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("inspector-state")).toContainText('Editing [aria-expanded="true"]');
    await expect(page.getByTestId("inspector-state")).toContainText('.sidebar__toggle[aria-expanded="true"] in src/layout/Sidebar.css');
    await expect(page.getByTestId("inspector-state-inside")).toContainText('.sidebar__toggle[aria-expanded="true"] .sidebar__chevron');
  });

  await test.step("Default restores the resting look, and no source changed", async () => {
    await states.getByRole("button", { name: "Default" }).click();
    await expect(toggle).not.toHaveAttribute("data-inspa-force", /.*/);
    await expect.poll(rotate).toBe("none");
    await expect.poll(color).toBe(REST);
    expect(git(app, "status", "--porcelain")).toBe("");
  });
});
