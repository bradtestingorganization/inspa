// Playwright project `element-bar` (derived from this file, see e2e/projects.mjs): the element bar (in-place editing): select the page title → a bar of text options appears just above it, not over it → Smaller text applies at once (the Design tab's direct edit) → hot reload → Undo → Esc hides the bar; a layout box gets padding and fill instead; starts `inspa` itself
//
// E2E for the element bar, in a CSS token project (the Invoices demo), with the fake agent: select the page
// title (`<h1>`, font-size var(--font-size-xl) = 24px) → the bar shows next to it in the frame, naming it `h1`,
// with Edit text, size, weight, colour, alignment and Ask… → it sits above the title (or below it) and never
// covers it → "Smaller text" is the Design tab's chip: one step, applied at once with no Apply, the title
// hot-reloads at 18px → Undo restores the file → Esc hides the bar until the next selection → a layout box
// (the page's `<main>`) gets the container options (padding, radius, fill) instead.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, readText, removeDir, selectInApp, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-element-bar-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

/** The two boxes do not overlap (page coordinates; a pixel of rounding allowed). */
async function apart(a: Locator, b: Locator): Promise<boolean> {
  const x = await a.boundingBox();
  const y = await b.boundingBox();
  if (!x || !y) return false;
  return x.y + x.height <= y.y + 1 || y.y + y.height <= x.y + 1 || x.x + x.width <= y.x + 1 || y.x + y.width <= x.x + 1;
}

test("the bar offers the selection's options next to it, and a size click is a direct edit at once", async ({ page }) => {
  test.setTimeout(240_000);
  const header = join(tmp, "src", "layout", "PageHeader.tsx");
  const headerCss = join(tmp, "src", "layout", "PageHeader.css");
  const before = { tsx: readText(header), css: readText(headerCss) };
  const app = page.frameLocator(APP_FRAME);
  const title = app.getByRole("heading", { level: 1 });
  const bar = page.getByTestId("element-bar");
  const status = page.locator('.ip-status[role="status"][data-state]');
  const fontSize = () => title.evaluate((el) => getComputedStyle(el).fontSize);

  await test.step("select the page title: the bar shows its text options, beside it and not over it", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, title, "PageHeader.tsx:14");
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await expect(bar).toHaveAttribute("data-kind", "text");
    await expect(bar.locator(".ip-ebar-chip")).toHaveText("h1");
    for (const id of ["ebar-select-parent", "ebar-font-size", "ebar-weight", "ebar-color", "ebar-align-left", "ebar-more"]) await expect(page.getByTestId(id), id).toBeVisible();
    await expect(page.getByTestId("ebar-font-size").locator(".ip-ebar-value")).toHaveAttribute("title", "Size: font-size-xl", { timeout: 15_000 });
    await expect.poll(() => apart(bar, title), { timeout: 10_000 }).toBe(true);
    expect(await fontSize()).toBe("24px");
  });

  await test.step("one click from the open Weight menu opens More, with no animation (docs/polish.md 'Menus, popovers')", async () => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(() => {
      const w = window as unknown as { __kitRuns: string[] };
      w.__kitRuns = [];
      document.addEventListener("transitionrun", (e) => {
        if ((e.target as Element).classList?.contains("ip-kit-popup")) w.__kitRuns.push(`${(e.target as Element).getAttribute("aria-label")}:${e.propertyName}`);
      });
    });
    const runs = () => page.evaluate(() => (window as unknown as { __kitRuns: string[] }).__kitRuns);
    const weight = page.getByTestId("ebar-weight");
    const more = page.getByTestId("ebar-more");
    await weight.click();
    await expect(page.getByRole("menu", { name: "Weight" })).toBeVisible();
    await expect.poll(runs).not.toEqual([]); // a fresh open animates
    await page.evaluate(() => ((window as unknown as { __kitRuns: string[] }).__kitRuns = []));
    const box = await more.boundingBox();
    if (!box) throw new Error("ebar-more has no box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // a real press, wherever it lands
    await expect(page.getByRole("menu", { name: "More actions" })).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("menu", { name: "Weight" })).toHaveCount(0);
    await page.waitForTimeout(300); // longer than any popup transition
    await expect(page.getByRole("menu", { name: "More actions" })).toBeVisible(); // opened once, not open-then-shut
    expect(await runs()).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  await test.step("Smaller text applies at once, with no Apply: the title hot-reloads one step smaller", async () => {
    await page.getByTestId("ebar-font-size-less").click();
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Apply styles" })).toHaveCount(0);
    await expect.poll(() => readText(header) + readText(headerCss), { timeout: 30_000 }).toContain("--font-size-lg");
    await expectInApp(page, () => expect.poll(fontSize, { timeout: 20_000 }).toBe("18px"), 75_000);
  });

  await test.step("Undo restores the file", async () => {
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => ({ tsx: readText(header), css: readText(headerCss) }), { timeout: 60_000 }).toEqual(before);
    await expectInApp(page, () => expect.poll(fontSize, { timeout: 20_000 }).toBe("24px"), 75_000);
  });

  await test.step("Esc hides the bar until the next selection", async () => {
    await selectInApp(page, title, "PageHeader.tsx:14");
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await bar.locator(".ip-ebar-chip").click(); // focus in the editor, not the composer
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
  });

  await test.step("a layout box gets the container options instead", async () => {
    const main = app.locator("main").first();
    await expect(async () => {
      await main.click({ position: { x: 4, y: 4 } });
      await expect(bar).toHaveAttribute("data-kind", "container", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    for (const id of ["ebar-padding", "ebar-radius", "ebar-background-color", "ebar-select-parent"]) await expect(page.getByTestId(id), id).toBeVisible();
    await expect(page.getByTestId("ebar-font-size")).toHaveCount(0);
  });
});
