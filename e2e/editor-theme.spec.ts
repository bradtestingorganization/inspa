// Playwright project `editor-theme` (derived from this file, see e2e/projects.mjs): the editor's own theme (#218): Light on a dark OS paints light from the first frame, System follows the OS live, Dark never reaches the app frame; starts `inspa` itself
//
// E2E for master doc > DS-Dark > Rules, with the fake agent:
//   'System by default': System, Light or Dark; System follows the OS and switches live, with no reload and no flash.
//   'The user's app is never recoloured': inspa's theme never reaches inside a frame.
// The choice is the per-viewer `inspa:chrome-theme` key (kit/appearance.ts, chromeTheme.ts), set here before load as a
// returning viewer would have it. Runs against a throwaway copy of examples/invoices.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

// DS-Dark: --paper #fbfaf6 light, #211f1c dark. The editor's body is --ip-bg, which is --paper.
const LIGHT_PAPER = "rgb(251, 250, 246)";
const DARK_PAPER = "rgb(33, 31, 28)";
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
async function bootWith(page: Page, theme: "light" | "dark" | null) {
  await page.addInitScript((t) => {
    if (window.top !== window) return; // the app frame is not ours to touch
    try {
      if (t) localStorage.setItem("inspa:chrome-theme", t);
      else localStorage.removeItem("inspa:chrome-theme");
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
  }, theme);
}

const paper = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim());
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test.describe("on a dark OS", () => {
  test.use({ colorScheme: "dark" });

  test("Light: the first painted frame is already the light --paper, with no dark flash", async ({ page }) => {
    await bootWith(page, "light");
    await page.goto(inspaUrl);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames.length)).toBeGreaterThan(5);
    const frames = await page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames);
    expect(frames[0], "the first frame with a body").toBe(LIGHT_PAPER);
    expect(frames.filter((bg) => bg === DARK_PAPER), "no frame shows the dark --paper").toEqual([]);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await paper(page)).toBe("#fbfaf6");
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
  await expect.poll(() => paper(page)).toBe("#fbfaf6");
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));

  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => paper(page)).toBe("#211f1c");
  await expect.poll(() => bodyBg(page)).toBe(DARK_PAPER);

  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => paper(page)).toBe("#fbfaf6");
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
