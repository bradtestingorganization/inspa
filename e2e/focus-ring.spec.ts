// Playwright project `focus-ring` (derived from this file, see e2e/projects.mjs): the focus ring (#295) on a real
// editor, with the fake agent, on a throwaway copy of examples/ledgerly; starts `inspa` itself.
//
// Master doc › Design system › Components (DS-Components): "Focus is the two-tone ring: 1 px paper, 2 px blue",
// `box-shadow: 0 0 0 1px var(--paper), 0 0 0 3px var(--sel)`. Tab from the top of the page to a kit Button, then on
// to the side panel's tab and its Find layer field; each one's computed box-shadow is exactly that ring, in light, on a dark OS and with the
// editor pinned to Dark (<html data-theme="dark">), at 1x and 2x. A focused Button, Field and Tab are attached as
// screenshots in each theme and scale (the PR's polish evidence).
// #360: the ring also fits its control. Read from the real screenshot, the focused tab shows, above and left of it,
// 1 px of --paper and then 2 px of --sel (its clipping tab track leaves room for the whole band), and the focused
// field is paper and the ring only: its border is not blue ("a fill or a line, never both").
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, APP_FRAME, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-focus-ring-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

// --paper and --sel (DS-Foundations; DS-Dark lifts both), as Chromium computes a box-shadow.
const RING = {
  light: "rgb(250, 250, 250) 0px 0px 0px 1px, rgb(47, 91, 255) 0px 0px 0px 3px",
  dark: "rgb(33, 31, 28) 0px 0px 0px 1px, rgb(91, 125, 255) 0px 0px 0px 3px",
} as const;
/** The same two colours as [r, g, b], for reading screenshot pixels. */
const BANDS = {
  light: { paper: [250, 250, 250], sel: [47, 91, 255] },
  dark: { paper: [33, 31, 28], sel: [91, 125, 255] },
} as const;
type Rgb = readonly [number, number, number];

interface Stop {
  kitButton: boolean;
  tab: boolean;
  field: boolean;
  label: string;
  shadow: string;
}

/**
 * What has focus on the editor page and its computed box-shadow. A kit Button is the kit's own `.ip-kit-btn` or one of
 * the buttons kit.css styles as kit buttons (`.ip-toggle`: the top bar's Settings is the first in Tab order).
 */
const current = (page: Page): Promise<Stop> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { kitButton: false, tab: false, field: false, label: "(nothing)", shadow: "none" };
    return {
      kitButton: el.matches(".ip-kit-btn, .ip-toggle"),
      tab: el.getAttribute("role") === "tab",
      field: el.classList.contains("ip-kit-input") || el.matches("input[type=search], input[type=text]"),
      label: `${el.tagName.toLowerCase()}.${el.className.split(" ").join(".")} "${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? ""}"`,
      shadow: getComputedStyle(el).boxShadow,
    };
  });

/** Press Tab until `want` matches, at most `max` times; the stop it lands on. */
async function tabTo(page: Page, want: (s: Stop) => boolean, max = 40): Promise<Stop> {
  const seen: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const stop = await current(page);
    seen.push(stop.label);
    if (want(stop)) return stop;
  }
  throw new Error(`Tab never reached the target in ${max} presses: ${seen.join(" → ")}`);
}

async function open(page: Page) {
  await page.goto(inspaUrl);
  const frame = page.frameLocator(APP_FRAME);
  await expectInApp(page, () => expect(frame.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }));
  // Start the Tab walk from the top of the document.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function shoot(page: Page, name: string) {
  const box = await page.evaluate(() => {
    const r = (document.activeElement as HTMLElement).getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const pad = 24;
  const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad };
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ clip, path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/**
 * The screen pixels just outside the focused element, outward from its edge: `n` device pixels above its top edge (at
 * its horizontal middle) and `n` left of its left edge (at its vertical middle), nearest first. Decoded from a real
 * screenshot in a blank page's canvas, so no PNG library is needed.
 */
async function outside(page: Page, scale: number, n: number): Promise<{ top: Rgb[]; left: Rgb[] }> {
  const r = await page.evaluate(() => {
    const b = (document.activeElement as HTMLElement).getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });
  const pad = 8;
  const clip = { x: Math.floor(r.x) - pad, y: Math.floor(r.y) - pad, width: Math.ceil(r.width) + 2 * pad, height: Math.ceil(r.height) + 2 * pad };
  const png = (await page.screenshot({ clip })).toString("base64");
  const blank = await page.context().newPage();
  try {
    return await blank.evaluate(
      async ({ png, scale, n, ox, oy, w, h }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const at = (x: number, y: number) => {
          const d = ctx.getImageData(x, y, 1, 1).data;
          return [d[0], d[1], d[2]] as [number, number, number];
        };
        // The element's edges and middles in device pixels of the clip.
        const left = Math.round(ox * scale),
          top = Math.round(oy * scale);
        const midX = Math.round((ox + w / 2) * scale),
          midY = Math.round((oy + h / 2) * scale);
        return {
          top: Array.from({ length: n }, (_, i) => at(midX, top - 1 - i)),
          left: Array.from({ length: n }, (_, i) => at(left - 1 - i, midY)),
        };
      },
      { png, scale, n, ox: r.x - clip.x, oy: r.y - clip.y, w: r.width, h: r.height },
    );
  } finally {
    await blank.close();
  }
}

const near = (a: Rgb, b: Rgb | undefined) => !!b && a.every((v, i) => Math.abs(v - (b[i] ?? -99)) <= 3);

const themes = [
  { name: "light", colorScheme: "light", pin: null, ring: RING.light, bands: BANDS.light },
  { name: "OS dark", colorScheme: "dark", pin: null, ring: RING.dark, bands: BANDS.dark },
  { name: 'data-theme="dark"', colorScheme: "light", pin: "dark", ring: RING.dark, bands: BANDS.dark },
] as const;

// At 1x a 1 px paper band is one device pixel; at 2x it is two. Both must show the paper gap (#295).
for (const scale of [1, 2]) {
  test.describe(`${scale}x`, () => {
    test.use({ deviceScaleFactor: scale });
    for (const theme of themes) {
      test(`${theme.name}: a kit Button, a field and the side panel's tab show 1 px paper, 2 px blue`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.emulateMedia({ colorScheme: theme.colorScheme });
        if (theme.pin) await page.addInitScript((pin) => localStorage.setItem("inspa:chrome-theme", pin), theme.pin);
        await open(page);
        if (theme.pin) await expect(page.locator("html")).toHaveAttribute("data-theme", theme.pin);
        const slug = `${theme.name.replace(/\W+/g, "-")}-${scale}x`;

        const button = await tabTo(page, (s) => s.kitButton);
        expect(button.shadow, `focused kit Button ${button.label}`).toBe(theme.ring);
        await shoot(page, `button-${slug}`);

        const tab = await tabTo(page, (s) => s.tab);
        expect(tab.shadow, `focused tab ${tab.label}`).toBe(theme.ring);
        await shoot(page, `tab-${slug}`);
        // 1 px paper, then 2 px blue, in device pixels (#360): nothing of the band is clipped by the tab track.
        const { paper, sel } = theme.bands;
        const want: Rgb[] = [...Array<Rgb>(scale).fill(paper), ...Array<Rgb>(2 * scale).fill(sel)];
        const px = await outside(page, scale, 3 * scale);
        for (const side of ["top", "left"] as const) {
          expect(
            px[side].map((p, i) => near(p, want[i])),
            `focused tab ${tab.label}: ${side} band ${JSON.stringify(px[side])}, want ${JSON.stringify(want)}`,
          ).toEqual(want.map(() => true));
        }

        const field = await tabTo(page, (s) => s.field);
        expect(field.shadow, `focused field ${field.label}`).toBe(theme.ring);
        // Paper and the ring only (#360): no blue border inside the ring.
        const border = await page.evaluate(() => {
          const s = getComputedStyle(document.activeElement as HTMLElement);
          return [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor];
        });
        const blue = `rgb(${sel.join(", ")})`;
        expect(
          border.filter((c) => c === blue),
          `focused field ${field.label} border ${border.join(", ")}`,
        ).toEqual([]);
        expect(
          border.every((c) => c === "rgba(0, 0, 0, 0)" || c === "transparent"),
          `focused field ${field.label} border ${border.join(", ")} is not transparent`,
        ).toBe(true);
        await shoot(page, `field-${slug}`);
      });
    }
  });
}
