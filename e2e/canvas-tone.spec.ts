// E2E for the neutral canvas (#249; master doc > Designer panel actions > P1-7), now Neutral light (#463, E14 SY-4):
// Settings > Appearance > Canvas: Neutral -> reload the canvas home -> its ground is E14's #e6e6e4 and the panels'
// paper #fafafa, on a light OS and on a dark one (Neutral light has no dark form), and the very first time the canvas
// ground is in the DOM it is already grey (no warm first frame). Warm puts Warm light's #e9e7e0 back.
// Also Settings > Appearance > Theme: a Dark pick holds from the first frame after a reload; System follows the OS.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let homeUrl = "";
let editorUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-tone-");
  const started = await startInspa(app);
  inspa = started.child;
  homeUrl = started.url;
  editorUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Records the computed ground of `.ip-canvas-space` the first moment it is attached, before any later restyle. */
async function recordFirstGround(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __firstGround?: string };
    const look = () => {
      const el = document.querySelector(".ip-canvas-space");
      if (el && w.__firstGround === undefined) w.__firstGround = getComputedStyle(el).backgroundColor;
      return !!el;
    };
    // Init scripts run before <html> is parsed, so watch the document node itself.
    const mo = new MutationObserver(() => look() && mo.disconnect());
    mo.observe(document, { childList: true, subtree: true });
  });
}

const ground = (page: Page) =>
  page
    .locator(".ip-canvas-space")
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
const firstGround = (page: Page) => page.evaluate(() => (window as unknown as { __firstGround?: string }).__firstGround);

test("Settings > Canvas: Neutral is grey behind the frames after a reload, light and dark, with no warm first frame", async ({ page }) => {
  test.setTimeout(180_000);
  await recordFirstGround(page);

  await test.step("pick Neutral in Settings > Appearance", async () => {
    await page.goto(editorUrl);
    await page.getByTestId("settings-open").click({ timeout: 30_000 });
    const appearance = page.getByTestId("settings-appearance");
    const canvas = appearance.getByRole("group", { name: "Canvas" });
    await expect(canvas.getByRole("button", { name: "Warm" })).toHaveAttribute("aria-pressed", "true");
    await canvas.getByRole("button", { name: "Neutral" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-canvas", "neutral");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  const paper = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim());
  for (const os of ["light", "dark"] as const) {
    await test.step(`reload the canvas home on a ${os} OS: #e6e6e4 from the first frame, paper #fafafa`, async () => {
      await page.emulateMedia({ colorScheme: os });
      await page.goto(homeUrl);
      await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
      expect(await firstGround(page)).toBe("rgb(230, 230, 228)");
      expect(await ground(page)).toBe("rgb(230, 230, 228)");
      expect(await paper()).toBe("#fafafa");
    });
  }

  await test.step("Warm puts the warm ground back, and it stays after a reload", async () => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(editorUrl);
    await page.getByTestId("settings-open").click({ timeout: 30_000 });
    await page.getByTestId("settings-appearance").getByRole("button", { name: "Warm" }).click();
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
    await page.goto(homeUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    expect(await ground(page)).toBe("rgb(233, 231, 224)");
  });
});

// Settings > Appearance > Theme (#249; master doc > DS-Dark > Rules > 'System by default'): Dark picked in Settings
// paints the dark --paper from the first frame after a reload on a light OS; System hands it back to the OS.
test("Settings > Theme: Dark holds from the first frame after a reload, System follows the OS again", async ({ page }) => {
  test.setTimeout(120_000);
  const DARK_PAPER = "rgb(33, 31, 28)";
  const LIGHT_PAPER = "rgb(251, 250, 246)";
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    if (window.top !== window) return; // the app frame is not ours
    const w = window as unknown as { __bgFrames: string[] };
    w.__bgFrames = [];
    let n = 0;
    const sample = () => {
      if (document.body) w.__bgFrames.push(getComputedStyle(document.body).backgroundColor);
      if (++n < 60) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const frames = () => page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames);

  await page.goto(editorUrl);
  await page.getByTestId("settings-open").click({ timeout: 30_000 });
  const theme = page.getByTestId("settings-appearance").getByRole("group", { name: "Theme" });
  await expect(theme.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
  await theme.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.goto(editorUrl);
  await expect.poll(async () => (await frames()).length).toBeGreaterThan(5);
  const after = await frames();
  expect(after[0], "the first frame with a body").toBe(DARK_PAPER);
  expect(
    after.filter((bg) => bg === LIGHT_PAPER),
    "no light frame",
  ).toEqual([]);
  await page.getByTestId("settings-open").click({ timeout: 30_000 });
  const again = page.getByTestId("settings-appearance").getByRole("group", { name: "Theme" });
  await expect(again.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");

  await again.getByRole("button", { name: "System" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(LIGHT_PAPER);
});
