// V3-03 Selection (master doc › Canvas screens › V3-03), the e2e half on the ledgerly demo with the fake agent, one
// Invoices frame: T-SEL-05 (one ring, the bar 8 px below it, off the header), T-SEL-06 (the frame's root: the tab
// inside the ring, the bar below the frame's top), T-SEL-07 (motion on: Tab glides the same ring on snap and the bar
// never replays its enter), T-SEL-08 (⌘⇧A selects every pill like this one), T-SEL-09 (measure is magenta, never
// blue) and T-SEL-12 (the announcement). The unit half is barModel.test.ts (T-SEL-01, T-SEL-02).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-selection-");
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

type Rect = { x: number; y: number; width: number; height: number };

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(baseUrl);
  await expect(page.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  // 75%: ⌘0 then ⌘−, the overlay spec's own way.
  await page.keyboard.press("Control+0");
  await page.keyboard.press("Control+-");
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText("75%");
}

/** The on-screen rect of `selector`'s `n`th match in the app frame. */
async function inApp(page: Page, selector: string, n = 0): Promise<Rect> {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

async function rectOf(page: Page, testId: string): Promise<Rect> {
  return page
    .getByTestId(testId)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
}

const meets = (a: Rect, b: Rect) => a.x < b.x + b.width - 0.5 && a.x + a.width > b.x + 0.5 && a.y < b.y + b.height - 0.5 && a.y + a.height > b.y + 0.5;

/** Hover `selector`'s match until the overlay names it, then click; waits for the camera to settle. */
async function select(page: Page, selector: string, name: string, n = 0) {
  const r = await inApp(page, selector, n);
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect
    .poll(async () => {
      const x = (await inApp(page, selector, n)).x;
      await page.waitForTimeout(100);
      return Math.abs((await inApp(page, selector, n)).x - x);
    })
    .toBeLessThan(0.5);
}

test.describe("reduced motion", () => {
  test("T-SEL-05: a click on a pill: exactly one ring; the bar sits 8 px below it and off the frame's header", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    await expect(page.locator('[data-glide="sel-ring"]')).toHaveCount(1);
    const ring = await rectOf(page, "editor-sel");
    await expect(page.getByTestId("editor-selbar")).toBeVisible();
    await expect(page.getByTestId("editor-selbar")).toHaveAttribute("data-side", "below");
    const bar = await rectOf(page, "editor-selbar");
    expect(Math.abs(bar.y - (ring.y + ring.height + 8)), `bar top ${bar.y} vs ring bottom ${ring.y + ring.height} + 8`).toBeLessThanOrEqual(1);
    expect(meets(bar, await rectOf(page, "editor-frame-header"))).toBe(false);
    await expect(page.getByTestId("editor-selbar")).toHaveAttribute("role", "toolbar");
  });

  test("T-SEL-06: the frame's root: the tab is inside the ring, off the header; the bar is below", async ({ page }) => {
    await open(page);
    // The app's root fills the frame: Shift+Enter from the sidebar's brand walks up to it.
    await select(page, ".sidebar__brand", "Sidebar");
    for (let i = 0; i < 6; i++) {
      const name = await page.getByTestId("editor-sel").getAttribute("data-name");
      if (name === "App") break;
      await page.keyboard.press("Shift+Enter");
    }
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "App");
    const ring = await rectOf(page, "editor-sel");
    const tab = await rectOf(page, "editor-selchip");
    const header = await rectOf(page, "editor-frame-header");
    expect(tab.y, "tab inside the ring").toBeGreaterThanOrEqual(ring.y - 0.5);
    expect(meets(tab, header)).toBe(false);
    await expect(page.getByTestId("editor-selchip")).toHaveAttribute("data-inside", "");
    const bar = await rectOf(page, "editor-selbar");
    expect(meets(bar, header)).toBe(false);
    await expect(page.getByTestId("editor-selbar")).toHaveAttribute("data-side", "below");
  });

  // "Like this" here is what the editor means by it everywhere (OV-4 ⌘⇧A, the inspector's Applies to › Like this): the
  // elements on the frame written where this one is. The board's example counts only the Overdue pills (same props);
  // that reading is a founder call on #1089.
  test("T-SEL-08: ⌘⇧A on a pill: one ring per pill like it, the tab and the announcement count them; Esc clears", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    await expect(page.getByTestId("editor-overlay-live")).toContainText(/\d+ like this/);
    const n = Number((await page.getByTestId("editor-overlay-live").textContent())!.match(/(\d+) like this/)![1]);
    expect(n).toBeGreaterThan(1);
    await page.keyboard.press("ControlOrMeta+Shift+a");
    await expect(page.getByTestId("editor-sel")).toHaveCount(n);
    await expect(page.getByTestId("editor-selchip")).toHaveText(`${n} · StatusPill`);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  });

  test("T-SEL-09: hold ⌥ over a second pill: the measure line is magenta, never blue, and its label is a number", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    const b = await inApp(page, ".pill", 1);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.keyboard.down("Alt");
    const line = page.getByTestId("editor-measure-line").first();
    await expect(line).toBeVisible();
    const colour = await line.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.borderTopColor, s.borderLeftColor, s.color].find((c) => c && c !== "rgba(0, 0, 0, 0)" && c !== "rgb(0, 0, 0)") ?? "";
    });
    expect(colour).toBe("rgb(224, 54, 122)");
    await expect(page.getByTestId("editor-measure-label").first()).toHaveText(/\d/);
    await page.keyboard.up("Alt");
  });

  test("T-SEL-12: selecting a pill announces it with its frame", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    await expect(page.getByTestId("editor-overlay-live")).toContainText("StatusPill");
    await expect(page.getByTestId("editor-overlay-live")).toContainText("on Invoices");
  });
});

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-SEL-07: Tab glides the same ring on snap, transform only, and the bar never replays its enter", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    await expect(page.getByTestId("editor-selbar")).toBeVisible();
    await page.waitForTimeout(600);
    // Mark the ring and the bar nodes, then Tab: the same nodes, the ring moving on transform only.
    await page.evaluate(() => {
      (document.querySelector('[data-glide="sel-ring"]') as HTMLElement & { __mark?: number }).__mark = 1;
      (document.querySelector('[data-testid="editor-selbar"]') as HTMLElement & { __mark?: number }).__mark = 1;
    });
    const seen = page.evaluate(
      () =>
        new Promise<{ props: string[]; motion: string | null; barFade: boolean; same: boolean }>((resolve) => {
          const props = new Set<string>();
          let barFade = false;
          let motion: string | null = null;
          const t0 = performance.now();
          const tick = () => {
            const ring = document.querySelector<HTMLElement>('[data-glide="sel-ring"]');
            const bar = document.querySelector<HTMLElement>('[data-testid="editor-selbar"]');
            if (ring) {
              motion = ring.dataset.motion ?? motion;
              for (const a of ring.getAnimations())
                for (const k of (a.effect as KeyframeEffect).getKeyframes())
                  for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) props.add(p);
            }
            if (bar)
              for (const a of bar.getAnimations())
                for (const k of (a.effect as KeyframeEffect).getKeyframes()) if (k.opacity !== undefined && Number(k.opacity) === 0) barFade = true;
            if (performance.now() - t0 > 700)
              return resolve({
                props: [...props],
                motion,
                barFade,
                same: (ring as (HTMLElement & { __mark?: number }) | null)?.__mark === 1 && (bar as (HTMLElement & { __mark?: number }) | null)?.__mark === 1,
              });
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.keyboard.press("Tab");
    const r = await seen;
    expect(r.same, "the ring and the bar are the same nodes").toBe(true);
    expect(r.motion).toBe("snap");
    for (const p of r.props) expect(["transform", "translate", "scale"]).toContain(p);
    expect(r.barFade, "the bar does not fade in again").toBe(false);
  });
});
