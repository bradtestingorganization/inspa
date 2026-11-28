// Playwright project `forced-colors` (derived from this file, see e2e/projects.mjs): Windows High Contrast (#1237): with forcedColors "active", tabbing to a button, a workspace tab and a layer row shows a real outline, and the selected layer row stands out; screenshots light and dark; starts `inspa` itself
//
// E2E for forced colours (#1237): box-shadow focus rings and bevels don't render in Windows High Contrast,
// so packages/ui/src/forced-colors.css swaps them for outlines and system colours. With Playwright's
// `forcedColors: "active"` emulation, keyboard focus on a toolbar button, a panel tab and a Layers row
// each has a computed outline-style other than `none`, and the selected layer row's background differs
// from an unselected row's. Full-page screenshots, light and dark, are attached to the report.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.use({ forcedColors: "active" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-forced-colors-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/**
 * From the Layers filter, press Tab (or Shift+Tab) until the focused element matches `selector` (keyboard
 * focus, so :focus-visible applies). It starts in a field because Tab on the canvas cycles the selection.
 */
async function tabTo(page: Page, selector: string, key: "Tab" | "Shift+Tab" = "Tab", max = 120): Promise<void> {
  await page.getByRole("searchbox", { name: "Find layer" }).focus();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
  }
  const seen = await page.evaluate(() => { const e = document.activeElement; return e ? `${e.tagName}.${e.className} role=${e.getAttribute("role")}` : "none"; });
  throw new Error(`(last: ${seen}) Tab never reached ${selector} in ${max} presses`);
}

const focusedOutline = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const cs = getComputedStyle(el);
    return { visible: el.matches(":focus-visible"), style: cs.outlineStyle, width: cs.outlineWidth };
  });

async function expectOutlined(page: Page, what: string): Promise<void> {
  const o = await focusedOutline(page);
  expect(o.visible, `${what} should have :focus-visible`).toBe(true);
  expect(o.style, `${what} outline-style`).not.toBe("none");
  expect(parseFloat(o.width), `${what} outline-width`).toBeGreaterThan(0);
}

test("forced colors: focused button, tab and layer row show an outline; the selected layer row stands out", async ({ page }) => {
  test.setTimeout(180_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const tree = page.getByRole("tree", { name: "Page layers" });

  await test.step("open the editor with forced colors on", async () => {
    await page.goto(inspaUrl);
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, frame.getByRole("heading", { level: 1 }).first(), "PageHeader.tsx");
    await openPanel(page, "layers");
    await expect(tree.getByRole("treeitem").first()).toBeVisible({ timeout: 15_000 });
    await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1, { timeout: 15_000 });
  });

  await test.step("Tab to a button: outline, not a box-shadow ring", async () => {
    await tabTo(page, 'button:not([role="tab"]):not([role="treeitem"])', "Shift+Tab");
    await expectOutlined(page, "button");
  });

  await test.step("Tab to a panel tab: outline", async () => {
    await tabTo(page, '[role="tab"]', "Shift+Tab");
    await expectOutlined(page, "tab");
  });

  await test.step("Tab to a layer row: outline", async () => {
    await tabTo(page, '[role="treeitem"]');
    await expectOutlined(page, "layer row");
  });

  await test.step("the selected layer row's background differs from an unselected row's", async () => {
    const bg = (sel: string) => tree.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const selected = await bg('[role="treeitem"][aria-selected="true"]');
    const other = await bg('[role="treeitem"]:not([aria-selected="true"])');
    expect(selected).not.toBe(other);
  });

  for (const scheme of ["light", "dark"] as const) {
    await test.step(`screenshot (${scheme})`, async () => {
      await page.emulateMedia({ colorScheme: scheme, forcedColors: "active" });
      await tabTo(page, '[role="treeitem"]');
      const path = test.info().outputPath(`forced-colors-${scheme}.png`);
      await page.screenshot({ path, fullPage: true });
      await test.info().attach(`forced-colors-${scheme}.png`, { path, contentType: "image/png" });
    });
  }
});
