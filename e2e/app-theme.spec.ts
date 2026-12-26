// The theme the person's app is looked at in: a page looks the same live and as a picture, whatever theme Inspa itself
// wears; the switch beside the zoom puts every page in light or dark; and a color changed on a page shown dark is the
// dark theme's. The app follows the computer (`prefers-color-scheme`), and nothing in it sets a theme.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const screen = (id: string, route: string, x: number) => ({ id, route, label: route.slice(1), viewport: "desktop", x, y: 0, w: 1280, h: 800 });
const WORKSPACE = { schemaVersion: 2, screens: [screen("s1", "/invoices", 0), screen("s2", "/customers", 1400)], sections: [], flows: [] };

test.setTimeout(120_000);
// Playwright's own color scheme would be every frame's, and hide what a frame takes from the page round it.
test.use({ colorScheme: null, viewport: { width: 1440, height: 900 } });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-app-theme-");
  const tokens = join(app, "src/tokens.css");
  const css = readFileSync(tokens, "utf8");
  const at = css.indexOf(':root[data-theme="dark"] {');
  const end = css.indexOf("}", at) + 1;
  const dark = css.slice(at, end).replace(':root[data-theme="dark"]', ":root");
  writeFileSync(tokens, `${css.slice(0, at)}@media (prefers-color-scheme: dark) {\n${dark}\n}${css.slice(end)}`);
  git(app, "commit", "-qam", "dark follows the computer", "--no-gpg-sign");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const surface = (page: Page) =>
  page
    .frameLocator('[data-frame="s1"] iframe.ed-app')
    .locator("body")
    .evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-surface").trim());

/** Opens the canvas with Inspa itself dark on a light computer; returns the theme each picture was last asked for in. */
async function open(page: Page) {
  const asked = new Map<string, string | null>();
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === "/api/canvas/shot") asked.set(u.searchParams.get("route")!, u.searchParams.get("theme") ?? u.searchParams.get("scheme"));
  });
  await page.addInitScript(() => window.top === window && localStorage.setItem("inspa:chrome-theme", "dark"));
  await page.goto(new URL("/", baseUrl).toString());
  const frame = page.locator('[data-frame="s1"]');
  await frame.locator(".ed-frame").click({ timeout: 60_000 });
  await expect(frame.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  return asked;
}

test("a dark Inspa leaves the app light, live and in pictures, until the switch shows every page dark", async ({ page }) => {
  const asked = await open(page);
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
  expect(await surface(page)).toBe("#ffffff");
  await expect
    .poll(() => [...asked.entries()].sort())
    .toEqual([
      ["/customers", null],
      ["/invoices", null],
    ]);
  const theme = page.getByTestId("editor-app-theme");
  await expect(theme).toHaveAccessibleName("Show your app in dark");
  await theme.click();
  await expect(theme).toHaveAccessibleName("Show your app in light");
  await expect.poll(() => surface(page)).not.toBe("#ffffff");
  await expect.poll(() => [...asked.values()]).toEqual(["dark", "dark"]);

  // Kept for the next visit.
  await page.reload();
  await expect(theme).toHaveAccessibleName("Show your app in light", { timeout: 60_000 });
  await theme.click();
  await expect.poll(() => [...asked.values()]).toEqual(["light", "light"]);
});

test("a color changed on a page shown dark goes to the dark theme", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-app-theme").click();
  await expect.poll(() => surface(page)).not.toBe("#ffffff");
  await page.keyboard.press("f");
  await expect(page.getByTestId("open-page-bar")).toBeVisible();
  await page.keyboard.press("e");
  await expect(async () => {
    const box = await page.locator('[data-frame="s1"] iframe.ed-app').evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const b = await page
      .frameLocator('[data-frame="s1"] iframe.ed-app')
      .getByRole("button", { name: "New invoice" })
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
    await page.mouse.move(700, 860);
    await page.mouse.move(box.x + b.x * box.k, box.y + b.y * box.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "Button", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  const fill = page.getByTestId("editor-field-fill").locator("input").first();
  await fill.click({ modifiers: ["Alt"] });
  await fill.fill("#0a7d33"); // allow-raw-hex: the color typed into the person's own app
  await fill.press("Enter");
  await expect(page.getByTestId("editor-your-edits-count")).toHaveText("1 change", { timeout: 30_000 });
  const css = readFileSync(join(designDir(app), "src/components/Button.css"), "utf8");
  expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{[^@]*#0a7d33/);
});

test("the canvas is no layer of its own once it is still, so pages are drawn sharp at any zoom", async ({ page }) => {
  await open(page);
  const layer = () => page.locator(".ed-world").evaluate((el) => getComputedStyle(el).willChange);
  await page.mouse.move(700, 450);
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.wheel(0, -40);
  await page.keyboard.up("ControlOrMeta");
  await expect.poll(layer).toBe("auto");
});
