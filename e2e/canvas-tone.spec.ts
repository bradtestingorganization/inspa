// E2E for the migration of the old canvas tone (#216, #249) and #463's four choices to two themes (#596; master doc >
// E14 System > SY-4 "Two themes", Decisions > Themes, 29 Nov): a viewer who stored any old light value (the canvas
// tone "neutral", Warm light "light", Neutral light "neutral", "warm", "warm-light", "neutral-light") opens the canvas
// home on E14's grey #e6e6e4 from the very first time the ground is in the DOM, on a light OS and on a dark one, with
// the panels' paper #fafafa; storage is rewritten to "light" and the tone key dropped. data-canvas is never written.
// Also Settings > Appearance > Theme: a Dark pick holds from the first frame after a reload; System follows the OS.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let homeUrl = "";
let editorUrl = "";

const GREY_CANVAS = "rgb(230, 230, 228)";
const WARM_CANVAS = "rgb(233, 231, 224)";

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

/** Seeds storage as a returning viewer had it (once per test), and records the canvas ground the moment it attaches. */
async function seedAndRecord(page: Page, theme: string | null, tone: string | null) {
  await page.addInitScript(
    ([t, c]) => {
      if (window.top !== window) return;
      try {
        if (!sessionStorage.getItem("seeded")) {
          sessionStorage.setItem("seeded", "1");
          localStorage.clear();
          if (t) localStorage.setItem("inspa:chrome-theme", t);
          if (c) localStorage.setItem("inspa:canvas-tone", c);
        }
      } catch {
        /* storage blocked */
      }
      const w = window as unknown as { __firstGround?: string };
      const look = () => {
        const el = document.querySelector(".ip-canvas-space");
        if (el && w.__firstGround === undefined) w.__firstGround = getComputedStyle(el).backgroundColor;
        return !!el;
      };
      // Init scripts run before <html> is parsed, so watch the document node itself.
      const mo = new MutationObserver(() => look() && mo.disconnect());
      mo.observe(document, { childList: true, subtree: true });
    },
    [theme, tone] as const,
  );
}

const ground = (page: Page) =>
  page
    .locator(".ip-canvas-space")
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
const firstGround = (page: Page) => page.evaluate(() => (window as unknown as { __firstGround?: string }).__firstGround);
const paper = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim());
const stored = (page: Page) => page.evaluate(() => [localStorage.getItem("inspa:chrome-theme"), localStorage.getItem("inspa:canvas-tone")]);

const OLD_LIGHTS: [string | null, string | null][] = [
  [null, "neutral"], // #216's canvas tone
  ["light", "warm"], // #463's Warm light with the tone still stored
  ["neutral", null], // #463's Neutral light
  ["warm-light", null],
];

for (const [theme, tone] of OLD_LIGHTS) {
  for (const os of ["light", "dark"] as const) {
    test(`theme ${theme} / tone ${tone} on a ${os} OS: Light, grey from the first frame, storage migrated`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.emulateMedia({ colorScheme: os });
      await seedAndRecord(page, theme, tone);
      await page.goto(homeUrl);
      await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
      expect(await firstGround(page)).toBe(GREY_CANVAS);
      expect(await ground(page)).toBe(GREY_CANVAS);
      expect(await paper(page)).toBe("#fafafa");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
      expect(await stored(page)).toEqual(["light", null]);
    });
  }
}

test("nothing stored on a light OS is System, and its ground is the grey too: no warm canvas anywhere", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await seedAndRecord(page, null, null);
  await page.goto(homeUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  expect(await firstGround(page)).toBe(GREY_CANVAS);
  expect(await ground(page)).not.toBe(WARM_CANVAS);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
  expect(await stored(page)).toEqual([null, null]);
});

// Settings > Appearance > Theme (#249; master doc > DS-Dark > Rules > 'System by default'): Dark picked in Settings
// paints the dark --paper from the first frame after a reload on a light OS; System hands it back to the OS.
test("Settings > Theme: Dark holds from the first frame after a reload, System follows the OS again", async ({ page }) => {
  test.setTimeout(120_000);
  const DARK_PAPER = "rgb(33, 31, 28)";
  const LIGHT_PAPER = "rgb(250, 250, 250)";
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
