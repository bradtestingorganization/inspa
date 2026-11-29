// Playwright project `float-depth` (derived from this file, see e2e/projects.mjs): menus float one step lighter than the panel under them in dark (#297), and sit on the same light --paper in light; starts `inspa` itself
//
// E2E for master doc > Design system > Dark theme (DS-Dark) > Depth without shadows, "Lighter is closer": the canvas is
// darkest, panels sit one step up, menus and popovers one more. A kit Menu (the canvas outline's "Add to the canvas")
// opens over the side panel; its computed background is compared with the panel's, by relative luminance, in an OS
// dark, an OS light, and a light OS with the editor pinned to Dark (`inspa:chrome-theme`, kit/appearance.ts). The
// highlighted item is one more step up again (--fill-hover in dark). Runs against a throwaway copy of the demo app.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

// --paper #fafafa light (Neutral light, #596), #211f1c dark (DS-Dark); --raised #292724 dark (the floating ground there).
const LIGHT_PAPER = "rgb(250, 250, 250)";
const DARK_PAPER = "rgb(33, 31, 28)";
const DARK_FLOAT = "rgb(41, 39, 36)";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-float-depth-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The colour an element paints over: its own background, or the first ancestor's that is not transparent. */
function ground(target: Locator): Promise<string> {
  return target.evaluate((el) => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      if (bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
    }
    return getComputedStyle(document.body).backgroundColor;
  });
}

/** WCAG relative luminance of an `rgb()` / `rgba()` string. */
function luminance(colour: string): number {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(colour);
  if (!m) throw new Error(`not an rgb colour: ${colour}`);
  const [r, g, b] = [m[1], m[2], m[3]].map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function storeTheme(page: Page, theme: "dark" | null) {
  await page.addInitScript((t) => {
    if (window.top !== window) return;
    try {
      if (t) localStorage.setItem("inspa:chrome-theme", t);
      else localStorage.removeItem("inspa:chrome-theme");
    } catch {
      /* storage blocked: System */
    }
  }, theme);
}

/** Open the outline's kit Menu and read the menu's, the panel's and a highlighted item's backgrounds. */
async function openMenuOverPanel(page: Page) {
  await page.goto(inspaUrl);
  const panel = page.getByTestId("canvas-outline");
  await expect(panel).toBeVisible({ timeout: 60_000 });
  const menu = page.getByRole("menu", { name: "Add to the canvas" });
  await expect(async () => {
    if (!(await menu.isVisible())) await page.getByTestId("outline-add").click();
    await expect(menu).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 20_000 });
  const item = menu.getByRole("menuitem", { name: "Section" });
  await item.hover();
  await expect(item).toHaveAttribute("data-highlighted", "");
  return { panel: await ground(panel), menu: await ground(menu), item: await ground(item) };
}

test.describe("on a dark OS (System)", () => {
  test.use({ colorScheme: "dark" });

  test("the menu is one step lighter than the panel under it, and its highlight one more", async ({ page }) => {
    await storeTheme(page, null);
    const bg = await openMenuOverPanel(page);
    expect(bg.panel).toBe(DARK_PAPER);
    expect(bg.menu).toBe(DARK_FLOAT);
    expect(luminance(bg.menu)).toBeGreaterThan(luminance(bg.panel));
    expect(luminance(bg.item)).toBeGreaterThan(luminance(bg.menu));
  });
});

test.describe("on a light OS", () => {
  test.use({ colorScheme: "light" });

  test("the menu and the panel are both the light --paper", async ({ page }) => {
    await storeTheme(page, null);
    const bg = await openMenuOverPanel(page);
    expect(bg.panel).toBe(LIGHT_PAPER);
    expect(bg.menu).toBe(LIGHT_PAPER);
    expect(luminance(bg.item)).toBeLessThan(luminance(bg.menu));
  });

  test('pinned Dark ([data-theme="dark"]): the menu is still one step lighter than the panel', async ({ page }) => {
    await storeTheme(page, "dark");
    const bg = await openMenuOverPanel(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(bg.panel).toBe(DARK_PAPER);
    expect(bg.menu).toBe(DARK_FLOAT);
    expect(luminance(bg.item)).toBeGreaterThan(luminance(bg.menu));
  });
});
