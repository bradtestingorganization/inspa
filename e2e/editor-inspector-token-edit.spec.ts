// Playwright project `editor-inspector-token-edit` (derived from this file, see e2e/projects.mjs): TK-2 (#1534, master
// doc › PM-Specs-TK, "Inspector colour rows say the token's name and offer Edit token or Just this one") on
// examples/ledgerly. A colour field on a token opens the picker with "Just this one | Edit token"; Edit token changes
// the token's own value (one line of tokens.css, its light value only), so every pill that uses it changes, and the
// component's CSS is untouched. Just this one is the picker as before.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-inspector-token-edit-");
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

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const frame = page.locator(`[data-frame="s1"] iframe.ed-app`);
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".invoice-table .pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** Hovers the first `sel` of frame `id` until the overlay names it `name` (its boxes may still be the loading
 * screen's), then clicks it. */
async function select(page: Page, id: string, sel: string, name: string) {
  await expect(async () => {
    const f = await page.locator(`[data-frame="${id}"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(`[data-frame="${id}"] iframe.ed-app`)
      .locator(sel)
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 12, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
}

test("TK-2: Edit token changes the token everywhere; Just this one keeps the element picker", async ({ page }) => {
  await open(page);
  const tokensCss = join(app, "src/tokens.css");
  const pillCss = join(app, "src/components/StatusPill.css");
  const tokensBefore = readFileSync(tokensCss, "utf8");
  const pillBefore = readFileSync(pillCss, "utf8");
  await select(page, "s1", ".invoice-table .pill", "StatusPill");
  const colour = page.getByTestId("editor-design-colour-head");
  await expect(colour).toBeVisible({ timeout: 15_000 });
  if ((await colour.getAttribute("aria-expanded")) !== "true") await colour.click();
  const fill = page.getByTestId("editor-field-fill");
  await expect(fill).toHaveAttribute("data-state", "token", { timeout: 15_000 });
  // The row names the token (never a raw var(--…)).
  const token = (await fill.getAttribute("data-token"))!;
  expect(token).toMatch(/^--color-(success|warning|danger)-bg$/);
  const label = token.replace(/^--/, "");
  await expect(fill.locator("input")).toHaveValue(label);

  await fill.locator("input").click({ modifiers: ["Alt"] });
  const picker = page.getByTestId("editor-tokpick");
  await expect(picker).toBeVisible();
  // Just this one is the default: the swatches, as before.
  await expect(page.getByTestId("editor-tokpick-one")).toHaveAttribute("aria-pressed", "true");
  await expect(picker.locator('[role="option"][data-token]').first()).toBeVisible();
  if (process.env.INSPA_POLISH_DIR) await page.screenshot({ path: join(process.env.INSPA_POLISH_DIR, "tk2-just-this-one.png") });

  // Edit token: the form names the token and what it will change.
  await page.getByTestId("editor-tokpick-edit").click();
  await expect(page.getByTestId("editor-tokpick-edit")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("editor-tokpick-edit")).toHaveAttribute("title", `Edit token ${label}`);
  const form = page.getByTestId("editor-tokpick-editform");
  await expect(form).toBeVisible();
  await expect(page.getByTestId("editor-tokpick-edit-says")).toHaveText(`Changes ${label} on every screen that uses it.`);
  const valueInput = page.getByTestId("editor-tokpick-edit-value");
  await expect(valueInput).toBeFocused();
  // An unchanged or unusable value can't be written.
  await expect(page.getByTestId("editor-tokpick-edit-apply")).toBeDisabled();
  await valueInput.fill("12px");
  await expect(page.getByTestId("editor-tokpick-edit-apply")).toBeDisabled();
  await valueInput.fill("#123456");
  await expect(page.getByTestId("editor-tokpick-edit-apply")).toBeEnabled();
  // Instant preview, before the write: every pill on this token shows the new value on the frame; the pills on other
  // tokens don't, and nothing is written yet.
  const app$ = page.frameLocator(`[data-frame="s1"] iframe.ed-app`);
  const status = token.replace(/^--color-|-bg$/g, "");
  const cls = status === "success" ? "paid" : status === "warning" ? "pending" : "overdue";
  const bgs = (sel: string) => app$.locator(sel).evaluateAll((els) => [...new Set(els.map((el) => getComputedStyle(el).backgroundColor))]);
  await expect.poll(() => bgs(`.invoice-table .pill--${cls}`), { timeout: 5_000 }).toEqual(["rgb(18, 52, 86)"]);
  const others = await bgs(`.invoice-table .pill:not(.pill--${cls})`);
  expect(others).not.toContain("rgb(18, 52, 86)");
  expect(readFileSync(tokensCss, "utf8")).toBe(tokensBefore);
  if (process.env.INSPA_POLISH_DIR) await page.screenshot({ path: join(process.env.INSPA_POLISH_DIR, "tk2-edit-token.png") });
  await page.getByTestId("editor-tokpick-edit-apply").click();
  await expect(picker).toBeHidden({ timeout: 15_000 });

  // The source: exactly one line of tokens.css changed (the token's light value); the dark one and the component's CSS
  // are untouched.
  await expect.poll(() => readFileSync(tokensCss, "utf8"), { timeout: 15_000 }).not.toBe(tokensBefore);
  const before = tokensBefore.split("\n");
  const after = readFileSync(tokensCss, "utf8").split("\n");
  expect(after.length).toBe(before.length);
  const changed = after.map((l, i) => (l === before[i] ? -1 : i)).filter((i) => i >= 0);
  expect(changed).toHaveLength(1);
  expect(after[changed[0]!]!.trim()).toBe(`${token}: #123456;`);
  const darkLine = before.findIndex((l, i) => i > changed[0]! && l.trim().startsWith(`${token}:`));
  expect(darkLine).toBeGreaterThan(changed[0]!);
  expect(after[darkLine]).toBe(before[darkLine]);
  expect(readFileSync(pillCss, "utf8")).toBe(pillBefore);

  // After the write (and once the preview is cleared), the source's value holds: every pill on that token keeps it, the
  // others are as they were.
  await expect.poll(() => app$.locator("html").evaluate((el) => el.style.length), { timeout: 5_000 }).toBe(0);
  await expect.poll(() => bgs(`.invoice-table .pill--${cls}`), { timeout: 15_000 }).toEqual(["rgb(18, 52, 86)"]);
  expect(await bgs(`.invoice-table .pill:not(.pill--${cls})`)).toEqual(others);

  // Polish evidence only: Edit token in dark at 1024 and light at 1280 (V3-12 widths).
  if (process.env.INSPA_POLISH_DIR) {
    for (const [scheme, width] of [
      ["dark", 1024],
      ["light", 1280],
    ] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 800 });
      await fill.locator("input").click({ modifiers: ["Alt"] });
      await expect(picker).toBeVisible();
      await page.getByTestId("editor-tokpick-edit").click();
      await expect(page.getByTestId("editor-tokpick-editform")).toBeVisible();
      await page.screenshot({ path: join(process.env.INSPA_POLISH_DIR, `tk2-edit-token-${scheme}-${width}.png`) });
      await page.keyboard.press("Escape");
      await expect(picker).toBeHidden();
    }
  }
});
