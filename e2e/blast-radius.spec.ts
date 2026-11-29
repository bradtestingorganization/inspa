// Playwright project `blast-radius` (derived from this file, see e2e/projects.mjs): blast radius (#233): on a canvas of Ledgerly's four routes, focus Invoices, select <PageHeader> (rendered on every screen; its edits write PageHeader.tsx) → the Design panel's Used on shows "Used on 4 screens" with a thumbnail each, all four outlined as changed, still there while a Fill is previewed → a click focuses Settings; <Button> (Invoices only) at either Applies to, and <StatusPill> (Invoices only), show no Used on; Plan first on <PageHeader> → the plan sheet shows "Changes 4 screens" (view only) before it runs, on <StatusPill> none; starts `inspa` itself
//
// E2E for the blast radius (#233; master doc › Designer panel P0-8), with the fake agent. In Ledgerly
// (examples/invoices) PageHeader renders on all four routes and StatusPill only on /invoices, so PageHeader is the
// shared component and StatusPill the single-screen one. Neither passes its props through to the DOM, so neither has a
// call site stamp nor an Applies to choice: an edit of either writes its own file. Button (Invoices only) has one.
// Each screen's live frame reports its page's srcs (`inspa:page-srcs`) to the canvas; the focused editor's Design
// panel reads them.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { canvasWorkspace, SCREEN_ROUTES } from "./canvas-screens.mjs";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-blast-radius-");
  // s1 /invoices, s2 /dashboard, s3 /customers, s4 /settings, in one row.
  seedWorkspace(tmp, canvasWorkspace(4));
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const screenFrame = (page: Page, id: string) => page.locator(`[data-testid="canvas-screen"][data-screen="${id}"] iframe`).contentFrame();

test("a shared component's edit shows the screens it changes; a single-screen one shows none", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const app = page.frameLocator(APP_FRAME);
  const strip = page.getByTestId("blast-radius");
  const scope = page.getByTestId("scope-choice");

  await test.step("the canvas: every screen runs live (each reports what its page renders)", async () => {
    await page.goto(inspaUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("canvas-screen")).toHaveCount(SCREEN_ROUTES.length);
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    for (const id of ["s1", "s2", "s3", "s4"]) {
      await expect(screenFrame(page, id).locator("h1.page-header__title")).toBeVisible({ timeout: 60_000 });
    }
  });

  await test.step("focus Invoices; <Button> (on Invoices only): no strip for this instance nor for the component", async () => {
    await page.locator('[data-testid="canvas-screen"][data-screen="s1"] .ip-screen-shield').dblclick();
    const button = app.getByRole("button", { name: "Export" }).first();
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }), 60_000);
    await expect(async () => {
      await button.click();
      await expect(scope.getByRole("radio", { name: /<Button> component/ })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(scope.getByRole("radio", { name: /This instance/ })).toBeChecked();
    // Give the other screens' reports time to arrive: still nothing, as Button is on Invoices only.
    await page.waitForTimeout(1500);
    await expect(strip).toHaveCount(0);
    await scope.getByRole("radio", { name: /<Button> component/ }).check();
    await expect(scope.getByRole("radio", { name: /<Button> component/ })).toBeChecked();
    await page.waitForTimeout(500);
    await expect(strip).toHaveCount(0);
  });

  await test.step("<StatusPill> (rendered on Invoices only): no strip", async () => {
    const pill = app.locator(".pill").first();
    await selectInApp(page, pill, "StatusPill");
    await expect(page.getByTestId("design-src")).toContainText("StatusPill.tsx");
    await page.waitForTimeout(500);
    await expect(strip).toHaveCount(0);
  });

  await test.step("<PageHeader> (on every screen; its edits write PageHeader.tsx) → Used on 4 screens, a thumbnail and a plain name each, every one changed", async () => {
    await selectInApp(page, app.locator("header.page-header"), "PageHeader");
    await expect(page.getByTestId("design-src")).toContainText("PageHeader.tsx");
    await expect(strip).toBeVisible({ timeout: 15_000 });
    await expect(strip.getByRole("heading")).toHaveText("Used on 4 screens");
    await expect(strip.getByTestId("blast-note")).toHaveText("This edit changes all 4 screens. Click one to focus it.");
    const items = strip.getByTestId("blast-screen");
    await expect(items).toHaveCount(4);
    await expect(items.locator("figcaption")).toHaveText(["/invoices", "/dashboard", "/customers", "/settings"]);
    // Every one is outlined as changed (E09 IN-11): the edit writes PageHeader.tsx itself.
    await expect(strip.locator('[data-testid="blast-screen"][data-changes]')).toHaveCount(4);
    await expect(strip).not.toContainText(".tsx");
    if (process.env.INSPA_E2E_SHOT_DIR) {
      await expect(items.locator('img[data-loaded="true"]')).toHaveCount(4, { timeout: 30_000 });
      await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "blast-radius-strip.png") });
    }
  });

  await test.step("change Fill: the strip stays while the value is previewed, and nothing is written yet", async () => {
    const panel = page.getByRole("complementary", { name: "Inspector" });
    await panel.getByTestId("colour-background").click();
    await panel.getByRole("button", { name: "Background --color-success", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect(strip).toBeVisible();
    await expect(strip.getByTestId("blast-screen")).toHaveCount(4);
    expect(git(tmp, "status", "--porcelain")).toBe("");
    await test.info().attach("blast-radius.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "blast-radius.png") });
  });

  await test.step("a thumbnail focuses its screen", async () => {
    await strip.getByRole("button", { name: "Focus /settings, changes" }).click();
    await expect(page.getByTestId("current-route")).toHaveText("/settings", { timeout: 30_000 });
    await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 30_000 }), 60_000);
  });
});

// Part 2 (#233): the same strip in the agent's plan (Plan first, #736), before anything runs. The fake agent's plan
// touches the selection's file: PageHeader.tsx (every screen) shows the four; StatusPill.tsx (Invoices only) none.
test("an agent's plan that touches a shared component shows the screens it changes before it runs", async ({ page }) => {
  test.setTimeout(240_000);
  // A laptop window: the strip makes the plan taller, and Run plan must still be in reach.
  await page.setViewportSize({ width: 1280, height: 800 });
  const app = page.frameLocator(APP_FRAME);
  const sheet = page.getByTestId("edit-plan");
  const strip = sheet.getByTestId("plan-blast-radius");

  const planFor = async (prompt: string) => {
    const input = page.getByLabel("Describe the change");
    await input.fill(prompt);
    // A broad prompt: Inspa suggests planning first (the toggle itself is in the agent menu); it stays on after.
    const toggle = page.getByTestId("plan-toggle");
    if (!(await toggle.isChecked())) {
      await page.getByTestId("plan-suggest").getByRole("button", { name: "Plan first" }).click();
      await expect(toggle).toBeChecked();
    }
    const planned = page.waitForResponse((r) => r.url().endsWith("/api/edit-plan") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    return (await (await planned).json()) as { plan?: { files: string[] } };
  };

  await test.step("the canvas: every screen runs live; focus Invoices", async () => {
    await page.goto(inspaUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    for (const id of ["s1", "s2", "s3", "s4"]) {
      await expect(screenFrame(page, id).locator("h1.page-header__title")).toBeVisible({ timeout: 60_000 });
    }
    await page.locator('[data-testid="canvas-screen"][data-screen="s1"] .ip-screen-shield').dblclick();
    await expectInApp(page, () => expect(app.locator("header.page-header")).toBeVisible({ timeout: 30_000 }), 60_000);
  });

  await test.step("plan a change to <PageHeader>: the plan shows Changes 4 screens, view only, and nothing is written", async () => {
    await selectInApp(page, app.locator("header.page-header"), "PageHeader");
    const body = await planFor("make this header feel more premium");
    expect(body.plan?.files).toEqual(["src/layout/PageHeader.tsx"]);
    await expect(sheet).toBeVisible();
    await expect(strip).toBeVisible({ timeout: 15_000 });
    await expect(strip.getByRole("heading")).toHaveText("Changes 4 screens");
    await expect(strip.getByTestId("blast-screen").locator("figcaption")).toHaveText(["/invoices", "/dashboard", "/customers", "/settings"]);
    await expect(strip.getByRole("button")).toHaveCount(0);
    await expect(strip).not.toContainText(".tsx");
    await expect(sheet.getByTestId("edit-plan-run")).toBeInViewport();
    expect(git(tmp, "status", "--porcelain")).toBe("");
    await test.info().attach("blast-radius-plan.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) {
      await expect(strip.locator('img[data-loaded="true"]')).toHaveCount(4, { timeout: 30_000 });
      await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "blast-radius-plan.png") });
    }
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await expect(sheet).toBeHidden();
  });

  await test.step("plan a change to <StatusPill> (Invoices only): the plan shows no strip", async () => {
    await selectInApp(page, app.locator(".pill").first(), "StatusPill");
    const body = await planFor("make these pills feel more premium");
    expect(body.plan?.files).toEqual(["src/components/StatusPill.tsx"]);
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(500);
    await expect(strip).toHaveCount(0);
    expect(git(tmp, "status", "--porcelain")).toBe("");
  });
});
