// Playwright project `theme` (derived from this file, see e2e/projects.mjs): theme preview (#289): toolbar Theme → Dark → page + Inspector show the dark tokens → System; starts `inspa` itself
//
// E2E for the theme preview (#289), with the fake agent: the demo has a dark theme under
// `[data-theme="dark"]`. The canvas Theme control (found by the overlay, no setup) switches
// the app to Dark without a reload or a source change, the Inspector reads the dark values
// and names the dark token, every Breakpoints frame follows, and System puts it back.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { git, killTree, makeDemoCopy, openPanel, removeDir, startInspa, menuClick } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-theme-");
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

test("switch the canvas to Dark → the page and the Inspector show the dark tokens → System restores", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.locator(".page-header__subtitle").first();
  const theme = page.locator('[role="group"][aria-label="Theme"]'); // inside the frame header's Theme menu
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const pageBg = () => frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor);
  // --color-surface-muted: #f4f5f7 light, #0f1115 dark; --color-ink-muted: #5b6070 / #a0a6b4.
  const LIGHT_PAGE = "rgb(244, 245, 247)";
  const DARK_PAGE = "rgb(15, 17, 21)";
  const DARK_INK_MUTED = "rgb(160, 166, 180)";

  await test.step("the overlay finds the demo's theme and the toolbar offers it", async () => {
    await page.goto(inspaUrl);
    await expect(target).toBeVisible({ timeout: 30_000 });
    // Theme is a menu on the frame header (ui-revamp §10.2).
    await page.getByTestId("theme-menu").click({ timeout: 15_000 });
    await expect(theme).toBeVisible({ timeout: 15_000 });
    await expect(theme.getByRole("button")).toHaveText(["System", "Light", "Dark"]);
    await expect.poll(pageBg).toBe(LIGHT_PAGE);
  });

  await test.step("Dark forces the theme in the app, without a reload or a source change", async () => {
    await frame.locator("body").evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
    await menuClick(theme.getByRole("button", { name: "Dark" }), "theme-menu");
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect.poll(pageBg).toBe(DARK_PAGE);
    expect(await frame.locator("body").evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("select an element: the Inspector shows its dark value and the dark token", async () => {
    await openPanel(page, "inspector");
    await expect(async () => {
      await target.click();
      await expect(panel.getByTestId("inspector-target")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(panel.getByLabel("Colour", { exact: true })).toHaveValue(DARK_INK_MUTED);
    await expect(panel.getByTestId("token-color")).toHaveText("--color-ink-muted");
  });

  await test.step("every Breakpoints frame shows the forced theme", async () => {
    await menuClick(page.getByRole("button", { name: "Breakpoints", exact: true }), "viewport-menu");
    const frames = page.locator('iframe[title^="Your app at "]');
    await expect(frames).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      await expect(page.frameLocator('iframe[title^="Your app at "]').nth(i).locator("html")).toHaveAttribute("data-theme", "dark", {
        timeout: 20_000,
      });
    }
    await menuClick(page.getByRole("button", { name: "Breakpoints", exact: true }), "viewport-menu");
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark", { timeout: 20_000 });
  });

  await test.step("the forced theme survives a CSS hot reload", async () => {
    const css = join(app, "src/tokens.css");
    const original = readFileSync(css, "utf8");
    writeFileSync(css, original.replace("--color-surface-muted: #0f1115;", "--color-surface-muted: #101010;"));
    await expect.poll(pageBg, { timeout: 20_000 }).toBe("rgb(16, 16, 16)");
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
    writeFileSync(css, original);
    await expect.poll(pageBg, { timeout: 20_000 }).toBe(DARK_PAGE);
  });

  await test.step("System clears the forced theme", async () => {
    await menuClick(theme.getByRole("button", { name: "System" }), "theme-menu");
    await expect(frame.locator("html")).not.toHaveAttribute("data-theme", /.*/);
    await expect.poll(pageBg).toBe(LIGHT_PAGE);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  // #596 (E14 SY-4 "Never themed"): the editor's own Light theme is not the app's theme. With the editor pinned Light
  // (here from #463's stored "neutral", which migrates to Light) the app keeps its own light page, the app's Dark
  // preview still works inside the frame, and System puts it back; the editor's attributes never reach the frame.
  await test.step("the editor on Light and back: the app's theme is only the frame's own", async () => {
    await page.evaluate(() => localStorage.setItem("inspa:chrome-theme", "neutral"));
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
    await expect(target).toBeVisible({ timeout: 30_000 });
    await expect.poll(pageBg).toBe(LIGHT_PAGE);
    expect(await frame.locator("html").getAttribute("data-canvas")).toBeNull();
    expect(await frame.locator("html").getAttribute("data-theme")).toBeNull();

    await menuClick(theme.getByRole("button", { name: "Dark" }), "theme-menu");
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect.poll(pageBg).toBe(DARK_PAGE);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light"); // the editor stays Light
    await menuClick(theme.getByRole("button", { name: "System" }), "theme-menu");
    await expect.poll(pageBg).toBe(LIGHT_PAGE);

    await page.evaluate(() => localStorage.removeItem("inspa:chrome-theme"));
    await page.reload();
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
    await expect(target).toBeVisible({ timeout: 30_000 });
    await expect.poll(pageBg).toBe(LIGHT_PAGE);
    expect(git(app, "status", "--porcelain")).toBe("");
  });
});
