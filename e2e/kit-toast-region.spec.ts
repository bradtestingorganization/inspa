// Playwright project `kit-toast-region` (derived from this file, see e2e/projects.mjs): the kit ToastRegion never covers the omnibar (#221): with the built editor CSS, at 1440, 640 and 480 wide, with the home tool group on one row and wrapped, at rest and in the home dock, and live as the window narrows → the toast's box never meets the omnibar's, and its bottom is 8 px above the omnibar's top
//
// Real layout in Chromium. The page is .ip-home with the canvas tool group, the resting omnibar and a ToastRegion
// holding a toast, styled by packages/ui/dist's editor CSS (run `npm run build` first). The region runs the kit's own
// followOmnibarLine: packages/ui/src/kit/omnibarLine.ts is self-contained, so its source, with the types stripped,
// runs as-is in the page (read as a file: the package boundary keeps specs from importing ui's source). And
// the bar gets its lift the way OmnibarBar sets it (the tool group's height, inline on the bar, on resize). Before
// #221's fix the region read --ip-omnibar-lift from a sibling and so never rose: at 640 wide the whole toast sat on
// the bar.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import ts from "typescript";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const assets = join(root, "packages/ui/dist/assets");

/** The editor's built stylesheet (index-*.css): tokens, kit, omnibar, canvas chrome and dock, as the app ships them. */
function editorCss(): string {
  const file = readdirSync(assets).find((f) => /^index-.*\.css$/.test(f));
  if (!file) throw new Error(`no built editor CSS in ${assets}: run npm run build`);
  return readFileSync(join(assets, file), "utf8");
}

/** kit/omnibarLine.ts as a script that puts followOmnibarLine on window. */
function omnibarLineScript(): string {
  const src = readFileSync(join(root, "packages/ui/src/kit/omnibarLine.ts"), "utf8");
  const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return `${js.replace(/^export /gm, "")}\nwindow.followOmnibarLine = followOmnibarLine;`;
}

/** Ten tools: one row at 1440, two or more once the group is narrower than the window allows. */
const TOOLS = Array.from({ length: 10 }, (_, i) => `<button class="ip-tool-btn" type="button">Tool ${i + 1}</button>`).join("");
const TOAST = `<div class="ip-kit-toasts"><div class="ip-kit-toast ip-kit-toast--ink" role="status"><span class="ip-kit-toast-text">Option B applied to the invoices header</span></div></div>`;
const REST = `<div class="ip-omnibar-rest" data-state="rest"><button class="ip-omnibar-open" type="button"><span class="ip-omnibar-text">Ask for a change…</span></button></div>`;

const LAYOUTS = {
  // The resting bar above the tool group (omnibar.css): it rises by the group's height.
  rest: `<div class="ip-home" data-testid="home">${REST}<div class="ip-tools ip-tools--home">${TOOLS}</div>${TOAST}</div>`,
  // The home dock (dock.css): the tools and the bar in one centred bar at the bottom.
  dock: `<div class="ip-home" data-testid="home"><div class="ip-dock ip-dock--home"><div class="ip-dockbar"><div class="ip-tools ip-tools--home">${TOOLS}</div>${REST}</div></div>${TOAST}</div>`,
} as const;

type Box = { x: number; y: number; width: number; height: number };
const meets = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function mount(page: Page, layout: keyof typeof LAYOUTS, width: number) {
  await page.setViewportSize({ width, height: 600 });
  await page.setContent(`<!doctype html><html data-theme="light"><head><meta charset="utf-8"></head><body style="margin:0">${LAYOUTS[layout]}</body></html>`);
  await page.addStyleTag({ content: editorCss() });
  await page.addScriptTag({ content: omnibarLineScript() });
  await page.evaluate(() => (window as unknown as { followOmnibarLine: (el: HTMLElement) => unknown }).followOmnibarLine(document.querySelector<HTMLElement>(".ip-kit-toasts")!));
  // OmnibarBar: the bar rests above the tool group, whatever height that wraps to (inline on the bar's own root).
  await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".ip-omnibar-rest")!;
    const tools = document.querySelector<HTMLElement>(".ip-tools--home")!;
    const lift = () => bar.style.setProperty("--ip-omnibar-lift", `${tools.offsetHeight}px`);
    lift();
    new ResizeObserver(lift).observe(tools);
  });
}

/** After two frames (the observers have run), the omnibar's box (the dock in the dock layout), the toast's, and the tools' height. */
async function measure(page: Page, layout: keyof typeof LAYOUTS) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const bar = (await page.locator(layout === "dock" ? ".ip-dockbar" : ".ip-omnibar-rest").boundingBox())!;
  const toast = (await page.locator(".ip-kit-toast").boundingBox())!;
  const tools = (await page.locator(".ip-tools--home").boundingBox())!;
  return { bar, toast, tools };
}

function expectClear({ bar, toast }: { bar: Box; toast: Box }) {
  expect(meets(toast, bar), `toast ${JSON.stringify(toast)} meets the omnibar ${JSON.stringify(bar)}`).toBe(false);
  expect(Math.round(bar.y - (toast.y + toast.height))).toBeGreaterThanOrEqual(8);
}

for (const layout of ["rest", "dock"] as const) {
  for (const width of [1440, 640, 480]) {
    test(`${layout} at ${width} wide: the toast stays 8 px above the omnibar`, async ({ page }) => {
      await mount(page, layout, width);
      const m = await measure(page, layout);
      // The case the fix is for: at 640 and 480 the resting bar's tool group wraps (more than one 40 px row).
      if (layout === "rest" && width < 1440) expect(m.tools.height).toBeGreaterThan(48);
      expectClear(m);
      // The region rises with the bar, never further than the gap: 8 px above its top.
      if (layout === "rest") expect(Math.round(m.bar.y - (m.toast.y + m.toast.height))).toBe(8);
      // Without the measured line (the CSS fallback alone, as before the fix) the wrapped case does overlap: the
      // check above is not passing by luck of the layout.
      if (layout === "rest" && width < 1440) {
        await page.evaluate(() => document.querySelector<HTMLElement>(".ip-kit-toasts")!.style.removeProperty("--ip-kit-toasts-line"));
        const before = await measure(page, layout);
        expect(meets(before.toast, before.bar)).toBe(true);
      }
    });
  }
}

test("rest, live: the window narrows, the tool group wraps, the bar rises and the toast rises with it", async ({ page }) => {
  await mount(page, "rest", 1440);
  const wide = await measure(page, "rest");
  expectClear(wide);
  await page.setViewportSize({ width: 480, height: 600 });
  const narrow = await measure(page, "rest");
  expect(narrow.tools.height).toBeGreaterThan(wide.tools.height);
  expect(narrow.bar.y).toBeLessThan(wide.bar.y);
  expectClear(narrow);
  await page.setViewportSize({ width: 1440, height: 600 });
  expectClear(await measure(page, "rest"));
});
