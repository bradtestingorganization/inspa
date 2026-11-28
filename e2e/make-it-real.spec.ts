// Playwright project `make-it-real` (derived from this file, see e2e/projects.mjs): Simple's way out (#136): Simple shows "Make it real" and no "Hand off", clicking it opens the hand-off sheet; Pro shows "Hand off" and no "Make it real"; the canvas bar follows the same choice; starts `inspa` itself
//
// E2E with the fake agent on a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under
// examples/). One inspector edit gives the session a change, so both ways out are enabled; nothing is handed off.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let canvasUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-make-it-real-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
  canvasUrl = new URL("/?view=canvas", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("Pro leaves by Hand off, Simple by Make it real, which opens the hand-off sheet", async ({ page }, info) => {
  test.setTimeout(180_000);
  const rel = "src/billing/InvoicesPage.tsx";
  const useLine =
    readFileSync(join(app, rel), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes(">New invoice</Button>")) + 1;
  expect(useLine).toBeGreaterThan(0);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const topbar = page.locator(".ip-topbar");

  await test.step("Pro (the default): Hand off, no Make it real", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "pro");
    await expect(page.getByTestId("topbar-handoff")).toBeVisible();
    await expect(page.getByTestId("topbar-make-it-real")).toHaveCount(0);
    await expect(topbar.getByText("Make it real")).toHaveCount(0);
  });

  await test.step("make one change, so there is something to send", async () => {
    await openPanel(page, "inspector");
    await expect(async () => {
      await target.click();
      await expect(panel).toContainText(`InvoicesPage.tsx:${useLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await panel.getByLabel("Padding", { exact: true }).fill("var(--space-3)");
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect(page.getByTestId("topbar-handoff")).toBeEnabled({ timeout: 15_000 });
    await info.attach("topbar-pro", { body: await topbar.screenshot(), contentType: "image/png" });
  });

  await test.step("Simple: Make it real, no Hand off; clicking it opens the hand-off sheet", async () => {
    await page.getByTestId("depth-switch").getByRole("button", { name: "Simple" }).click();
    const real = page.getByTestId("topbar-make-it-real");
    await expect(real).toBeVisible();
    await expect(real).toHaveText(/Make it real/);
    await expect(page.getByTestId("topbar-handoff")).toHaveCount(0);
    await expect(topbar.getByRole("button", { name: /^Hand off/ })).toHaveCount(0);
    // No Cloud link in this run: no "Ask a teammate" control at all.
    await expect(page.getByTestId("make-it-real-ask")).toHaveCount(0);
    await info.attach("topbar-simple", { body: await topbar.screenshot(), contentType: "image/png" });
    await expect(real).toBeEnabled();
    await real.click();
    await expect(page.getByTestId("session-handoff")).toBeVisible();
    await info.attach("make-it-real-sheet", { body: await page.screenshot(), contentType: "image/png" });
  });

  await test.step("back to Pro: Hand off again, at once", async () => {
    await page.keyboard.press("Escape");
    await page.getByTestId("depth-switch").getByRole("button", { name: "Pro" }).click();
    await expect(page.getByTestId("topbar-handoff")).toBeVisible();
    await expect(page.getByTestId("topbar-make-it-real")).toHaveCount(0);
  });
});

test("the canvas bar follows the same choice", async ({ page }) => {
  await page.goto(canvasUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const bar = page.getByRole("toolbar", { name: "Canvas" });
  await expect(bar.getByTestId("canvas-handoff")).toHaveCount(1);
  await expect(bar.getByTestId("canvas-make-it-real")).toHaveCount(0);
  await bar.getByTestId("depth-switch").getByRole("button", { name: "Simple" }).click();
  await expect(bar.getByTestId("canvas-make-it-real")).toHaveCount(1);
  await expect(bar.getByTestId("canvas-handoff")).toHaveCount(0);
});
