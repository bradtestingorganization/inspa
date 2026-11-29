// Playwright project `focus-ring` (derived from this file, see e2e/projects.mjs): the focus ring (#295) on a real
// editor, with the fake agent, on a throwaway copy of examples/ledgerly; starts `inspa` itself.
//
// Master doc › Design system › Components (DS-Components): "Focus is the two-tone ring: 1 px paper, 2 px blue",
// `box-shadow: 0 0 0 1px var(--paper), 0 0 0 3px var(--sel)`. Tab from the top of the page to a kit Button, then on
// to the side panel's tab and its Find layer field; each one's computed box-shadow is exactly that ring, in light, on a dark OS and with the
// editor pinned to Dark (<html data-theme="dark">), at 1x and 2x. A focused Button, Field and Tab are attached as
// screenshots in each theme and scale (the PR's polish evidence).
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
  light: "rgb(251, 250, 246) 0px 0px 0px 1px, rgb(47, 91, 255) 0px 0px 0px 3px",
  dark: "rgb(33, 31, 28) 0px 0px 0px 1px, rgb(91, 125, 255) 0px 0px 0px 3px",
} as const;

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

const themes = [
  { name: "light", colorScheme: "light", pin: null, ring: RING.light },
  { name: "OS dark", colorScheme: "dark", pin: null, ring: RING.dark },
  { name: 'data-theme="dark"', colorScheme: "light", pin: "dark", ring: RING.dark },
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

        const field = await tabTo(page, (s) => s.field);
        expect(field.shadow, `focused field ${field.label}`).toBe(theme.ring);
        await shoot(page, `field-${slug}`);
      });
    }
  });
}
