// Playwright project `kit-shell-rows` (derived from this file, see e2e/projects.mjs): kit craft follow-ups carried on #563 in real Chromium: the crit deck's slide rows line up (one column for the "What I want feedback on" field, one centre line per row), a screen's ⋯ menu items are at least 24 px, and the blast radius strip's thumbnails get a pointer and a focus ring when they focus a screen and a default cursor when view only; starts `inspa` itself
//
// Master doc › Polish › POL-Feel › Visual craft ("Cursors mean something") and the polish-pass check "hit targets of
// 24 px or more". The crit deck and the screen menu run on the demo app with the fake agent. The blast strip needs a
// component on several screens and a selection in the editor, so its markup (BlastRadiusStrip.tsx, copied here) is
// checked on a page that loads the shell's built stylesheet, the same file the app ships.
import type { ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import { killTree, makeDemoCopy, menuClick, removeDir, reveal, seedWorkspace, startInspa } from "./helpers";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const screenEl = (page: Page, id: string) => page.locator(`[data-testid="canvas-screen"][data-screen="${id}"]`);

test.describe("on the demo app", () => {
  let tmp = "";
  let inspa: ChildProcess | undefined;
  let url = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    tmp = makeDemoCopy(".e2e-kit-shell-rows-");
    seedWorkspace(tmp, canvasWorkspace(3));
    const started = await startInspa(tmp);
    inspa = started.child;
    url = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (tmp) await removeDir(tmp);
  });

  test("a screen's ⋯ menu items are 24 px or taller; the crit deck's slide rows share columns and a centre line", async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(url);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("canvas-screen")).toHaveCount(3);
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");

    await screenEl(page, "s1").locator(".ip-screen-shield").click();
    await screenEl(page, "s2")
      .locator(".ip-screen-shield")
      .click({ modifiers: ["Shift"] });
    await screenEl(page, "s3")
      .locator(".ip-screen-shield")
      .click({ modifiers: ["Shift"] });
    await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(3);

    const crit = screenEl(page, "s2").getByTestId("canvas-crit-deck");
    await reveal(crit, "screen-more-s2");
    const heights = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".ip-menu[data-open] .ip-menu-pop .ip-link-btn")).map((b) => b.getBoundingClientRect().height),
    );
    expect(heights.length).toBeGreaterThan(2);
    for (const h of heights) expect(h).toBeGreaterThanOrEqual(24);

    await crit.click();
    const sheet = page.getByTestId("crit-deck");
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByTestId("crit-slides").locator("li")).toHaveCount(3);
    const rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".ip-crit .ip-sheet-step")).map((li) => {
        const box = (sel: string) => li.querySelector(sel)!.getBoundingClientRect();
        const mid = (r: DOMRect) => r.top + r.height / 2;
        const label = box(":scope > label");
        const up = box(":scope > button:nth-of-type(1)");
        const ask = box(":scope > input");
        return { labelMid: mid(label), upMid: mid(up), askMid: mid(ask), upX: up.left, askX: ask.left, askW: ask.width };
      }),
    );
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      // One centre line per row: label text, arrows and field.
      expect(Math.abs(r.labelMid - r.upMid)).toBeLessThanOrEqual(1);
      expect(Math.abs(r.askMid - r.upMid)).toBeLessThanOrEqual(1);
      // Same columns on every row, whatever the screen's name.
      expect(Math.abs(r.upX - rows[0]!.upX)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(r.askX - rows[0]!.askX)).toBeLessThanOrEqual(0.5);
      expect(r.askW).toBeGreaterThanOrEqual(200);
    }
    await sheet.screenshot({ path: test.info().outputPath("crit-rows.png") });
  });
});

test("blast radius thumbnails: pointer and a focus ring when they focus a screen, default when view only", async ({ page }) => {
  const assets = join(root, "packages", "ui", "dist", "assets");
  const css = readdirSync(assets).find((f) => /^index-.*\.css$/.test(f));
  expect(css, "the shell's built stylesheet (npm run build)").toBeTruthy();
  const ORIGIN = "http://shell.test";
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/shell.css") return route.fulfill({ contentType: "text/css", body: readFileSync(join(assets, css!), "utf8") });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta charset="utf-8"><title>blast</title><link rel="stylesheet" href="/shell.css">
<body style="padding:24px;width:320px">
<section class="ip-quick ip-quick-section" data-testid="used-on"><h3>Used on 3 screens</h3>
  <div class="ip-shots" data-of="screen">
    <figure class="ip-shot"><button type="button" class="ip-shot-btn ip-shot-none" id="focus">A</button><figcaption>A</figcaption></figure>
    <figure class="ip-shot"><button type="button" class="ip-shot-btn ip-shot-none" id="off" disabled>B</button><figcaption>B</figcaption></figure>
    <figure class="ip-shot"><div class="ip-shot-btn ip-shot-none" id="more">+2</div><figcaption>C, D</figcaption></figure>
  </div>
</section>
<section class="ip-history-body"><div class="ip-shots"><figure class="ip-shot"><button type="button" class="ip-shot-btn" id="change">before</button></figure></div></section>
<div class="ip-blast"><div class="ip-shots"><figure class="ip-shot"><button type="button" class="ip-blast-shot" id="named">A<span class="ip-blast-hit" id="hit"></span></button></figure></div></div>
</body>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  const style = (id: string, prop: string) =>
    page.evaluate(([i, p]) => getComputedStyle(document.getElementById(i!)!).getPropertyValue(p!), [id, prop] as const);

  expect(await style("focus", "cursor")).toBe("pointer");
  expect(await style("focus", "position")).toBe("relative");
  expect(await style("off", "cursor")).toBe("default");
  expect(await style("more", "cursor")).toBe("default");
  expect(await style("more", "position")).toBe("relative");
  // Changes' own thumbnails still zoom.
  expect(await style("change", "cursor")).toBe("zoom-in");
  // The kit names: a thumbnail button with a pointer, the hit line laid over it.
  expect(await style("named", "cursor")).toBe("pointer");
  expect(await style("named", "height")).toBe("64px");
  expect(await style("hit", "position")).toBe("absolute");
  expect(await style("hit", "pointer-events")).toBe("none");

  // The focus ring outside History: keyboard focus on a Used on thumbnail draws it.
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Tab");
  await expect(page.locator("#focus")).toBeFocused();
  expect(await style("focus", "box-shadow")).not.toBe(await style("more", "box-shadow"));
});
