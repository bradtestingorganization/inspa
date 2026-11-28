// Playwright project `edited-badge` (derived from this file, see e2e/projects.mjs): Inspect's Edited badge and write footer (#149): select a status pill → the Design footer says "Writes to <file> as <styling>" → change its fill → Edited after the breadcrumb → Undo removes it → Simple names the element, not the file; starts `inspa` itself
//
// E2E for master doc › C04 Inspect, with the fake agent, on a throwaway copy of the Invoices demo (plain CSS):
// selecting the Overdue status pill shows the Design tab's footer, naming the file and how edits are written
// ("Writes to StatusPill.tsx as plain CSS. Your agent makes it, one undo.": no rule of its own, agent only). Its
// background set to a token and applied makes one step, and the top bar says "Edited" after the breadcrumb; Undo
// steps back past it and the badge goes. In Simple the footer names the element plainly ("Status pill’s code") with
// no file path. The page title, with a rule of its own, reads "Writes to PageHeader.css as plain CSS. No agent, …".
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-edited-badge-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("the footer says where an edit goes; Edited shows after a change and goes on Undo; Simple shows no path", async ({ page }, info) => {
  test.setTimeout(180_000);
  // Polish evidence (docs/polish.md): the badge and the footer as drawn, in the test's output folder.
  const shot = async (name: string, where: Locator) => {
    const path = info.outputPath(`${name}.png`);
    await where.first().screenshot({ path });
    await info.attach(name, { path, contentType: "image/png" });
  };
  const frame = page.frameLocator(APP_FRAME);
  const pill = frame.locator(".pill--overdue").first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const footer = page.getByTestId("write-footer");
  const badge = page.getByTestId("edited-badge");

  await test.step("select the Overdue pill: the footer names its stylesheet and how it is written", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(pill).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(footer).toHaveCount(0); // nothing selected: no footer
    await selectInApp(page, pill, "StatusPill");
    // Its className is a template (`pill pill--${status}`), so no rule of its own is found: the edit is made at its
    // own source, as the project is styled, and it has no direct-write path (#1493), so the agent makes it.
    await expect(footer).toHaveText("Writes to StatusPill.tsx as plain CSS. Your agent makes it, one undo.", { timeout: 30_000 });
    await expect(page.getByTestId("write-footer-file")).toHaveAttribute("title", "src/components/StatusPill.tsx");
    await expect(badge).toHaveCount(0);
  });

  await test.step("change its fill and apply: Edited after the breadcrumb, Hand off counts it", async () => {
    await panel.getByTestId("colour-background").click();
    await panel.getByRole("button", { name: "Background --color-success-bg", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.locator('.ip-status[role="status"]')).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(badge).toHaveText("Edited", { timeout: 20_000 });
    await shot("topbar-edited", page.locator(".ip-topbar"));
    await shot("design-footer-pro", footer);
    await expect(page.getByTestId("handoff-count")).toHaveText("1");
    await expect(badge.locator("xpath=ancestor::nav")).toHaveAttribute("aria-label", "Where you are");
  });

  await test.step("Undo steps back past the change: the badge goes", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(badge).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("handoff-count")).toHaveCount(0);
  });

  await test.step("Simple: the footer names the element, with no file path", async () => {
    await page.getByTestId("depth-switch").getByRole("button", { name: "Simple" }).click();
    await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "simple");
    await expect(footer).toHaveText("Writes to Status pill’s code. Your agent makes it, one undo.");
    await shot("design-footer-simple", footer);
    await expect(footer).not.toContainText(".tsx");
    await expect(footer).not.toContainText("src/");
    await page.getByTestId("depth-switch").getByRole("button", { name: "Pro" }).click();
    await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "pro");
  });

  await test.step("the page title, which has its own rule: the footer names its stylesheet, no agent", async () => {
    const title = frame.locator("h1.page-header__title");
    await selectInApp(page, title, "PageHeader.tsx");
    await expect(footer).toHaveText("Writes to PageHeader.css as plain CSS. No agent, one undo.", { timeout: 30_000 });
    await expect(page.getByTestId("write-footer-file")).toHaveAttribute("title", "src/layout/PageHeader.css");
    await expect(badge).toHaveCount(0);
  });
});
