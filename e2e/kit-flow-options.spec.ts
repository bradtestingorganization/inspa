// Playwright project `kit-flow-options` (derived from this file, see e2e/projects.mjs): @inspa/kit/flow-options.css
// (#768) in real Chromium on its fixture page (packages/kit/test/fixtures/flow-options.html): C06's Options screen (four
// option rows of two screens, the Options panel open) in light and dark; rows arrive 40 ms apart; a vote moves the --sel
// bar to the new leader; a mix field changes the mix row's "from" tags; Keep the mix folds the takes and FLIPs the mix;
// under reduced motion nothing animates; panel targets are 28 px and every control shows the focus ring.
//
// Master doc › PANEL-Actions P1-2, E11 RN-8, E15 RN-13, POL-Motion "Options arrive" / "Pick an option". The page is
// served from packages/kit itself through page.route, so the stylesheets run exactly as the package ships them.
import { readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const kit = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "kit");
const ORIGIN = "http://kit.test";
const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

async function open(page: Page, query = ""): Promise<void> {
  await page.setViewportSize({ width: 1040, height: 900 });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = normalize(new URL(route.request().url()).pathname.slice(1));
    const type = TYPES[extname(path)];
    if (!type || path.startsWith("..")) return route.fulfill({ status: 404, body: "" });
    try {
      return route.fulfill({ contentType: type, body: readFileSync(join(kit, path), "utf8") });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto(`${ORIGIN}/test/fixtures/flow-options.html${query}`);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
}

const barColour = (page: Page, o: string) =>
  page.evaluate((opt) => getComputedStyle(document.querySelector(`[data-vote="${opt}"] .bar > i`) as Element).backgroundColor, o);
const token = (page: Page, name: string) =>
  page.evaluate((n) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${n})`;
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);

const shot = async (page: Page, path: string) => {
  await page.screenshot({ path, fullPage: true });
  return path;
};

async function voteMixKeep(page: Page): Promise<void> {
  // Vote: B leads (2 to 1); Pick A, and a teammate follows live, so A leads 3 to 2.
  expect(await barColour(page, "B")).toBe(await token(page, "--sel"));
  await page.click('[data-pick="A"]');
  await expect(page.locator('[data-vote="A"] .n')).toHaveText("3");
  await expect(page.locator('[data-vote="A"]')).toHaveClass(/v-vote--lead/);
  expect(await barColour(page, "A")).toBe(await token(page, "--sel"));
  expect(await barColour(page, "B")).toBe(await token(page, "--muted"));
  await expect(page.locator('[data-vote="C"] .n')).toHaveText("-");
  await expect(page.locator('[data-pick="A"]')).toHaveClass(/v-act--primary/);
  // Mix: Invoices from B → from A, Detail from A → from B; the mix row shows where each screen came from.
  await page.click('[data-mix="Invoices"]');
  await page.click('[data-mix="Detail"]');
  await expect(page.locator('[data-mix="Invoices"]')).toHaveText("from A");
  await expect(page.locator('[data-mix="Detail"]')).toHaveText("from B");
  await expect(page.locator('[data-row="mix"] [data-from="Invoices"]')).toHaveText("from A");
  await expect(page.locator('[data-row="mix"] [data-from="Detail"]')).toHaveText("from B");
  await expect(page.locator('[data-row="mix"] [data-mixsum]')).toHaveText("Invoices from A, Detail from B");
  // Keep: the takes fold, the mix lands in their place, picked.
  await page.click("[data-keep]");
  await expect(page.locator("body")).toHaveAttribute("data-kept", "true");
  for (const o of ["A", "B", "C"]) await expect(page.locator(`[data-row="${o}"]`)).toBeHidden();
  await expect(page.locator('[data-row="mix"]')).toHaveClass(/v-optrow--picked/);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`flow-level options, ${theme} (#768)`, () => {
    test.use({ contextOptions: { reducedMotion: "no-preference" } });

    test("C06's Options screen: four rows of two screens, panel open; rows 40 ms apart; vote → mix → keep", async ({ page }, info) => {
      await open(page, theme === "dark" ? "?dark" : "");
      await expect(page.locator(".v-optrow:not([hidden])")).toHaveCount(4);
      for (const o of ["O", "A", "B", "C"]) await expect(page.locator(`[data-row="${o}"] .v-optframe`)).toHaveCount(2);
      const delays = await page.$$eval(".v-optrow:not([hidden])", (rows) => rows.map((r) => getComputedStyle(r).animationDelay));
      expect(delays).toEqual(["0s", "0.04s", "0.08s", "0.12s"]);
      await page.waitForTimeout(500);
      await info.attach(`options-${theme}.png`, { path: await shot(page, info.outputPath(`options-${theme}.png`)), contentType: "image/png" });

      // Panel targets are 28 px; the tabs read the kit's segmented look.
      for (const sel of [".v-cmp > button", ".v-mixf", "[data-keep]"])
        for (const b of await page.locator(sel).all()) expect((await b.boundingBox())!.height, sel).toBeGreaterThanOrEqual(28);

      // Focus ring on every control kind (keyboard focus).
      const sel = await token(page, "--sel");
      for (const target of ['[data-pick="A"]', ".v-cmp > button >> nth=1", '[data-mix="Invoices"]', "[data-keep]"]) {
        await page.locator(target).focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        const shadow = await page.locator(target).evaluate((el) => getComputedStyle(el).boxShadow);
        expect(shadow, target).toContain(sel);
      }

      await voteMixKeep(page);
      // The kept mix FLIPs from where it stood into the takes' place (flipTo returned an Animation).
      await expect(page.locator("body")).toHaveAttribute("data-flip", "ran");
      await page.waitForTimeout(600);
      await info.attach(`kept-${theme}.png`, { path: await shot(page, info.outputPath(`kept-${theme}.png`)), contentType: "image/png" });
    });
  });
}

test.describe("reduced motion (#768)", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("rows arrive, the takes fold and the mix lands with no animation", async ({ page }, info) => {
    await open(page);
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
    await info.attach("options-reduced.png", { path: await shot(page, info.outputPath("options-reduced.png")), contentType: "image/png" });
    await voteMixKeep(page);
    await expect(page.locator("body")).toHaveAttribute("data-flip", "none");
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
});

test("polish video: vote → mix → keep (#768)", async ({ browser }, info) => {
  const dir = info.outputPath("video");
  const context = await browser.newContext({ reducedMotion: "no-preference", recordVideo: { dir, size: { width: 1040, height: 900 } } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const w = window as unknown as { longTasks: number[] };
    w.longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.longTasks.push(e.duration);
    }).observe({ type: "longtask", buffered: true });
  });
  await open(page);
  await page.waitForTimeout(600);
  await voteMixKeep(page);
  await page.waitForTimeout(800);
  // POL-Feel: no task over 50 ms while the rows arrive, the vote lands, the mix changes and the keep FLIPs.
  expect(await page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks.filter((d) => d > 50))).toEqual([]);
  const video = page.video();
  await context.close();
  if (video) await info.attach("vote-mix-keep.webm", { path: await video.path(), contentType: "video/webm" });

  // The same screen at deviceScaleFactor 2 (hairlines, the 4 px bars and the chevron stay crisp).
  const hi = await browser.newContext({ reducedMotion: "no-preference", deviceScaleFactor: 2 });
  const hiPage = await hi.newPage();
  await open(hiPage);
  await hiPage.waitForTimeout(600);
  await info.attach("options-light@2x.png", { path: await shot(hiPage, info.outputPath("options-light@2x.png")), contentType: "image/png" });
  await hi.close();
});
