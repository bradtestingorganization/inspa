// Playwright project `editor-theme` (derived from this file, see e2e/projects.mjs): the editor's own theme (#218, #596): Light on a dark OS paints from the first frame, every old light value boots into Light, System follows the OS live, Light and Dark switch live, Dark never reaches the app frame; starts `inspa` itself
//
// E2E for master doc > DS-Dark > Rules, with the fake agent:
//   'System by default': System, Light or Dark; System follows the OS and switches live, with no reload and no flash.
//   'The user's app is never recoloured': inspa's theme never reaches inside a frame.
// and master doc > E14 System > SY-4 'Two themes' (#596): Light is Neutral light (data-theme="light", paper #fafafa,
// canvas #e6e6e4), light on a dark OS too; Warm light is gone; #463's stored values and the old canvas tone migrate.
// The choice is the per-viewer `inspa:chrome-theme` key (kit/appearance.ts, chromeTheme.ts), set here before load as a
// returning viewer would have it. Runs against a throwaway copy of examples/invoices.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

// E14 SY-4: --paper #fafafa in Light (neutral); DS-Dark: #211f1c dark. The editor's body is --ip-bg (--paper).
const LIGHT_PAPER = "rgb(250, 250, 250)";
const DARK_PAPER = "rgb(33, 31, 28)";
// The old Warm light paper (#fbfaf6): no frame may show it any more.
const WARM_PAPER = "rgb(251, 250, 246)";
// The demo app's own page ground (--color-surface-muted, light): it has no OS-following dark mode of its own.
const APP_LIGHT_PAGE = "rgb(244, 245, 247)";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-theme-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Before any page script: store the viewer's theme, and sample the editor body's background on every early frame. */
async function bootWith(page: Page, theme: "light" | "dark" | "neutral" | null, tone: "neutral" | null = null) {
  await page.addInitScript(
    ([t, c]) => {
      if (window.top !== window) return; // the app frame is not ours to touch
      try {
        if (t) localStorage.setItem("inspa:chrome-theme", t);
        else localStorage.removeItem("inspa:chrome-theme");
        if (c) localStorage.setItem("inspa:canvas-tone", c);
        else localStorage.removeItem("inspa:canvas-tone");
      } catch {
        /* storage blocked: System */
      }
      const w = window as unknown as { __bgFrames: string[] };
      w.__bgFrames = [];
      let n = 0;
      const sample = () => {
        if (document.body) w.__bgFrames.push(getComputedStyle(document.body).backgroundColor);
        if (++n < 120) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    [theme, tone] as const,
  );
}

const paper = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim());
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const token = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

test.describe("on a dark OS", () => {
  test.use({ colorScheme: "dark" });

  test("Light: the first painted frame is already the light --paper, with no dark flash", async ({ page }) => {
    await bootWith(page, "light");
    await page.goto(inspaUrl);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames.length)).toBeGreaterThan(5);
    const frames = await page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames);
    expect(frames[0], "the first frame with a body").toBe(LIGHT_PAPER);
    expect(
      frames.filter((bg) => bg === DARK_PAPER),
      "no frame shows the dark --paper",
    ).toEqual([]);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await paper(page)).toBe("#fafafa");
  });

  test("#463's Neutral light boots straight into Light: neutral --paper on every frame, never warm or dark", async ({ page }) => {
    await bootWith(page, "neutral");
    await page.goto(inspaUrl);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames.length)).toBeGreaterThan(5);
    const frames = await page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames);
    expect(frames[0], "the first frame with a body").toBe(LIGHT_PAPER);
    expect(
      frames.filter((bg) => bg !== LIGHT_PAPER),
      "every frame is the neutral --paper",
    ).toEqual([]);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
    expect(await token(page, "--canvas")).toBe("#e6e6e4");
    expect(await token(page, "--ink")).toBe("#1c1b18"); // ink and signals are unchanged
    expect(await token(page, "--sel")).toBe("#2f5bff");
    expect(await page.evaluate(() => localStorage.getItem("inspa:chrome-theme"))).toBe("light");
  });

  test("the old canvas tone boots straight into Light and is folded into the theme key", async ({ page }) => {
    await bootWith(page, null, "neutral");
    await page.goto(inspaUrl);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames.length)).toBeGreaterThan(5);
    const frames = await page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames);
    expect(frames[0], "the first frame with a body").toBe(LIGHT_PAPER);
    expect(
      frames.filter((bg) => bg === WARM_PAPER || bg === DARK_PAPER),
      "no warm or dark frame",
    ).toEqual([]);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
    const stored = await page.evaluate(() => [localStorage.getItem("inspa:chrome-theme"), localStorage.getItem("inspa:canvas-tone")]);
    expect(stored).toEqual(["light", null]);
  });

  test("System: the dark --paper, no data-theme", async ({ page }) => {
    await bootWith(page, null);
    await page.goto(inspaUrl);
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
    await expect.poll(() => bodyBg(page)).toBe(DARK_PAPER);
  });
});

test("System follows the OS live: light → dark → light changes --paper with no reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await bootWith(page, null);
  await page.goto(inspaUrl);
  await expect.poll(() => paper(page)).toBe("#fafafa");
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));

  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => paper(page)).toBe("#211f1c");
  await expect.poll(() => bodyBg(page)).toBe(DARK_PAPER);

  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => paper(page)).toBe("#fafafa");
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument), "no reload").toBe(true);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
});

test("Dark never reaches the app frame: the user's app keeps its own light page", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await bootWith(page, "dark");
  await page.goto(inspaUrl);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => bodyBg(page)).toBe(DARK_PAPER);

  const frame = page.frameLocator('iframe[title="Your app"]');
  await expect(frame.locator("body")).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator(".page-header__subtitle").first()).toBeVisible({ timeout: 30_000 });
  expect(await frame.locator("html").getAttribute("data-theme")).toBeNull();
  await expect.poll(() => frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(APP_LIGHT_PAGE);
});

// #596: Light and Dark switch live from Settings > Appearance > Theme, with no reload, and never reach inside the app
// frame. Light is the neutral set (canvas #e6e6e4), Dark DS-Dark's (canvas #141311).
test("Light and Dark switch live and back, and never reach the app frame", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await bootWith(page, null);
  await page.goto(inspaUrl);
  const frame = page.frameLocator('iframe[title="Your app"]');
  await expect(frame.locator(".page-header__subtitle").first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => bodyBg(page)).toBe(LIGHT_PAPER);
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));

  await page.getByTestId("settings-open").click({ timeout: 30_000 });
  const theme = page.getByTestId("settings-appearance").getByRole("group", { name: "Theme" });
  await theme.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => bodyBg(page)).toBe(DARK_PAPER);
  expect(await token(page, "--canvas")).toBe("#141311");
  expect(await frame.locator("html").getAttribute("data-theme")).toBeNull();
  await expect.poll(() => frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(APP_LIGHT_PAGE);

  await theme.getByRole("button", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
  await expect.poll(() => bodyBg(page)).toBe(LIGHT_PAPER);
  expect(await token(page, "--canvas")).toBe("#e6e6e4");
  expect(await frame.locator("html").getAttribute("data-theme")).toBeNull();
  await expect.poll(() => frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(APP_LIGHT_PAGE);
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument), "no reload").toBe(true);
});
