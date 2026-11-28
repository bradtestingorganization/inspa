// Playwright project `canvas-zoom` (derived from this file, see e2e/projects.mjs): canvas zoom rendering (#1366): zoom with the buttons and Ctrl + wheel to 35% and 200% → titles one size, never clipped; a live screen is redrawn sharp once the zoom settles; starts `inspa` itself
//
// E2E for #1366 (founder-reported): on the canvas home, zoomed in, a live screen was a stretched
// bitmap (blurry), and zoomed out a screen's title was cut off by its fixed-height bar.
//   - Zoom out and in with the − / + buttons and with Ctrl + wheel: at about 35% and at 200% every
//     screen title and the section's name is inside its bar, the bar is 28px tall and the text is
//     the same size on screen.
//   - Once the camera has been still for 150 ms the layer is no longer a will-change layer (at 50%
//     zoom and up), and a screenshot of the live screen at 200% has edges as hard as at 100%
//     (stretched, they are about half as hard).
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const WORKSPACE = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/settings", viewport: "phone", x: 1400, y: 0, w: 390, h: 844, label: "Settings on a phone" },
  ],
  sections: [{ id: "sec1", name: "Billing", x: -80, y: -184, w: 1950, h: 1108, screens: ["s1", "s2"] }],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-zoom-");
  seedWorkspace(tmp, WORKSPACE);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const zoomPct = async (page: Page) => parseInt((await page.getByTestId("canvas-zoom").textContent()) ?? "0", 10);

/** The canvas has been still long enough to be drawn again at its zoom (at every zoom: nothing stays a blurry bitmap). */
async function settled(page: Page) {
  const layer = page.getByTestId("canvas-layer");
  await expect(layer).not.toHaveAttribute("data-moving", "");
  expect(await layer.evaluate((el) => getComputedStyle(el).willChange)).toBe("auto");
}

/** Ctrl + wheel over `at` until the canvas is at `target` (the wheel zooms by exp(-deltaY / 100)). */
async function wheelTo(page: Page, at: { x: number; y: number }, target: number) {
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down("Control");
  for (let i = 0; i < 12 && (await zoomPct(page)) !== Math.round(target * 100); i++) {
    const z = (await zoomPct(page)) / 100;
    // The wheel glides to its zoom. A notch (>= 50px) zooms by exp(-delta * 0.0016), at most 200px a step; a smaller delta
    // is a pinch step, exp(-delta / 100).
    const want = -Math.log(target / z);
    const mouse = Math.abs(want / 0.0016) >= 50;
    await page.mouse.wheel(0, mouse ? Math.max(-200, Math.min(200, want / 0.0016)) : want * 100);
    await page.waitForTimeout(700); // let the glide land before reading the zoom
  }
  await page.keyboard.up("Control");
  expect(await zoomPct(page)).toBe(Math.round(target * 100));
  await settled(page);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const inside = (inner: Box, outer: Box, slack = 0.75) =>
  inner.x >= outer.x - slack && inner.y >= outer.y - slack && inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;

/** Every screen title and the section's name: text inside its bar, the bar 28px tall, the text one size on screen. */
async function expectTitlesWhole(page: Page, where: string) {
  const bars: Array<[string, Locator, Locator]> = [
    ["the /invoices title", page.locator('[data-screen="s1"]').getByTestId("canvas-screen-title"), page.locator('[data-screen="s1"] .ip-screen-name')],
    ["the phone screen's title", page.locator('[data-screen="s2"]').getByTestId("canvas-screen-title"), page.locator('[data-screen="s2"] .ip-screen-name')],
    ["the section's name", page.getByTestId("canvas-section-label"), page.locator(".ip-section-name")],
  ];
  for (const [what, bar, name] of bars) {
    const b = (await bar.boundingBox())!;
    const n = (await name.boundingBox())!;
    expect(inside(n, b), `${what} at ${where}: text ${JSON.stringify(n)} is inside its bar ${JSON.stringify(b)}`).toBe(true);
    expect(Math.abs(b.height - 28), `${what} at ${where}: the bar is 28px tall on screen (${b.height})`).toBeLessThan(0.75);
    // One line of 12px text: about 16px tall on screen, at every zoom.
    expect(n.height, `${what} at ${where}: text height on screen`).toBeGreaterThan(13);
    expect(n.height, `${what} at ${where}: text height on screen`).toBeLessThan(19);
    // A phone screen is only ~125px wide at 32%: its name yields to the Open and ⋯ buttons (flex-shrink), down to nothing.
    if (b.width > 220) expect(n.width, `${what} at ${where}: the text is there`).toBeGreaterThan(8);
  }
  // The title sits on its screen: its bar ends where the screen begins.
  const title = (await page.locator('[data-screen="s1"]').getByTestId("canvas-screen-title").boundingBox())!;
  const body = (await page.locator('[data-screen="s1"] .ip-screen-body').boundingBox())!;
  expect(Math.abs(title.y + title.height - body.y), `the title's bar ends at the screen's top at ${where}`).toBeLessThan(1.5);
}

/**
 * How hard the edges in a screenshot are: the size of the average luminance step between
 * neighbouring pixels, weighted towards the big ones. Sharp text has steps near black-to-white;
 * a bitmap stretched 2× spreads each edge over twice the pixels, so its steps are about half.
 */
async function edgeHardness(page: Page, clip: Box): Promise<number> {
  // The whole viewport as it is on screen, cropped here: a clipped screenshot makes the browser draw
  // that region again, which would hide a stretched bitmap.
  const png = await page.screenshot();
  return page.evaluate(async ({ b64, clip }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = clip.width;
    c.height = clip.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, clip.x, clip.y, clip.width, clip.height, 0, 0, clip.width, clip.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const lum = (i: number) => 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
    let sum = 0;
    let squares = 0;
    for (let y = 0; y < c.height; y++)
      for (let x = 1; x < c.width; x++) {
        const step = Math.abs(lum((y * c.width + x) * 4) - lum((y * c.width + x - 1) * 4));
        if (step <= 8) continue;
        sum += step;
        squares += step * step;
      }
    return sum ? squares / sum : 0;
  }, { b64: png.toString("base64"), clip });
}

test("zoom with the buttons and Ctrl + wheel: titles are never clipped and keep one size; live screens are sharp once the zoom settles", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const invoices = page.locator('[data-screen="s1"]');
  await expect(invoices.locator("iframe").contentFrame().getByRole("heading", { name: "Invoices" })).toBeVisible({ timeout: 30_000 });
  await settled(page);
  await expectTitlesWhole(page, "zoom to fit");

  await test.step("the − and + buttons: out to about 35%, in to 200%", async () => {
    for (let i = 0; i < 12 && (await zoomPct(page)) > 37; i++) await menuClick(page.getByRole("button", { name: "Zoom out" }), "canvas-zoom-menu");
    const out = await zoomPct(page);
    expect(out).toBeGreaterThanOrEqual(28);
    expect(out).toBeLessThanOrEqual(37);
    await settled(page);
    await expectTitlesWhole(page, `${out}% (buttons)`);
    for (let i = 0; i < 12 && (await zoomPct(page)) < 200; i++) await menuClick(page.getByRole("button", { name: "Zoom in" }), "canvas-zoom-menu");
    expect(await zoomPct(page)).toBe(200);
    await settled(page);
    await expectTitlesWhole(page, "200% (buttons)");
  });

  await test.step("Ctrl + wheel: 35%, then 100% and 200% about the screen's corner, where the app's text is", async () => {
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    const space = (await page.getByTestId("canvas-space").boundingBox())!;
    await wheelTo(page, { x: space.x + space.width / 2, y: space.y + space.height / 2 }, 0.35);
    await expectTitlesWhole(page, "35% (wheel)");
    await test.info().attach("canvas-35.png", { body: await page.screenshot(), contentType: "image/png" });

    // Zoom about the screen's top-left corner, so the same part of the app stays in view.
    const corner = async () => {
      const b = (await invoices.locator(".ip-screen-body").boundingBox())!;
      return { x: b.x + 2, y: b.y + 2 };
    };
    await wheelTo(page, await corner(), 1);
    const at = await corner();
    const clip = { x: Math.round(at.x) + 4, y: Math.round(at.y) + 4, width: 600, height: 400 };
    // Measured on the first screenshot after the zoom: taking one can itself make the browser redraw.
    const at100 = await edgeHardness(page, clip);
    await test.info().attach("canvas-100.png", { body: await page.screenshot(), contentType: "image/png" });

    await wheelTo(page, at, 2);
    const at200 = await edgeHardness(page, clip);
    await expectTitlesWhole(page, "200% (wheel)");
    await test.info().attach("canvas-200.png", { body: await page.screenshot(), contentType: "image/png" });
    console.log(`canvas-zoom (#1366): edge hardness at 100% ${at100.toFixed(1)}, at 200% ${at200.toFixed(1)}`);
    // Redrawn at 200%, the screen's edges are as hard as at 100% (measured 137 vs 127). Stretched from
    // a bitmap drawn at a smaller zoom they were 56 vs 101: far below this line.
    expect(at100).toBeGreaterThan(60);
    expect(at200, `edges at 200% (${at200.toFixed(1)}) are as hard as at 100% (${at100.toFixed(1)})`).toBeGreaterThan(at100 * 0.8);
  });

  await test.step("the section's name field keeps its size too (#1138)", async () => {
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    await settled(page);
    await page.getByTestId("canvas-section-label").hover();
    await page.keyboard.press("Escape"); // close the zoom menu: its help text sits over the section's label
    await expect(page.getByTestId("canvas-zoom-help")).toBeHidden();
    await page.getByTestId("canvas-section-label").hover();
    await page.getByRole("button", { name: "Section actions: Billing" }).click();
    // By keyboard: a mouse click on this menu's item is eaten by the section label's drag handler (app fix in CanvasSections.tsx, needs a rebuild).
    await page.getByRole("menuitem", { name: /^Rename/ }).focus();
    await page.keyboard.press("Enter");
    const field = page.getByLabel("Section name", { exact: true });
    await expect(field).toBeFocused();
    const box = (await field.boundingBox())!;
    expect(box.height, "the name field is a normal control on screen").toBeGreaterThanOrEqual(20);
    expect(box.width).toBeGreaterThan(80);
    await field.press("Escape");
  });
});
