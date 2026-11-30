// Playwright project `editor-overlay` (derived from this file, see e2e/projects.mjs): the new editor's overlay layer
// (#487, master doc › E06 Overlay) on examples/ledgerly's Invoices, behind `?editor=2`:
//   1. OV-1: hovering a StatusPill draws a 1 px dashed outline in the editor's own layer whose rect matches the
//      element's on-screen rect within 1 px, at 50% and at 150% zoom.
//   2. OV-3 / OV-4: a click selects it and the chip reads "◇ StatusPill"; ⇧-click adds a second, "2 · StatusPill".
//   3. SY-6: moving the pointer across 20 elements runs no main-thread task over 50 ms.
//   4. OV-3: the chip's label crossfades (.k-label-out) when its words change, a click on the chip opens Layers to the
//      selection, and SY-2 announces the frame's size and theme and "N like this".
//   5. OV-8 (#561): ⌘↓ and a drag (2 px insertion line, no long task) reorder the header's buttons in the JSX; ⌘Z.
//   6. OV-9 (#561): a double-click on the page title types into the live app and writes the `title` prop at its call
//      site; ⌘Z reverts. Text from data says so and nothing becomes editable.
//   7. OV-14 (#487, #912): with the app's frame holding the keyboard, a ⌘-click selects (forwarded as inspa:click, the
//      app sees none of it) and V (forwarded as inspa:key) goes back to Select.
//   8. OV-2 (#487): the selection box has handles only where the element can be resized (not on inline text).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  app = makeDemoCopy(".e2e-editor-overlay-");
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

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const iframe = page.locator("iframe.ed-app");
  await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const frame = page.frameLocator("iframe.ed-app");
  await expect(frame.locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  // The overlay layer has the frame's box tree.
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** ⌘= / ⌘− step through these (E03 SH-2; ZOOM_PRESETS in packages/editor/src/camera.ts). */
const ZOOM_PRESETS = [0.04, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4];

/** Sets the camera to the preset `zoom` with the frame's top-left at (40, 60), through ⌘0 / ⌘= / ⌘− (the canvas's own keys). */
async function zoomTo(page: Page, zoom: number) {
  const at = ZOOM_PRESETS.indexOf(zoom);
  if (at < 0) throw new Error(`${zoom} is not a zoom preset`);
  await page.keyboard.press("Control+0");
  const steps = at - ZOOM_PRESETS.indexOf(1);
  for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(steps > 0 ? "Control+=" : "Control+-");
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText(`${Math.round(zoom * 100)}%`);
}

/** The on-screen rect of the `n`th `.pill` inside the frame: the iframe's client rect plus the element's, times the zoom. */
async function pillRect(page: Page, n: number) {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(".pill")
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

async function rectOf(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
}

function near(a: { x: number; y: number; width: number; height: number }, b: typeof a) {
  expect(Math.abs(a.x - b.x), `x ${a.x} vs ${b.x}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.y - b.y), `y ${a.y} vs ${b.y}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.width - b.width), `width ${a.width} vs ${b.width}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.height - b.height), `height ${a.height} vs ${b.height}`).toBeLessThanOrEqual(1);
}

test("OV-1: hovering a StatusPill outlines it at its on-screen rect, at 50% and 150% zoom", async ({ page }) => {
  await open(page);
  for (const zoom of [0.5, 1.5]) {
    await zoomTo(page, zoom);
    // Bring the pill to the middle of the window (the wheel pans).
    const at = await pillRect(page, 0);
    await page.mouse.move(720, 450);
    await page.mouse.wheel(at.x - 720, at.y - 450);
    await expect.poll(async () => Math.abs((await pillRect(page, 0)).x - 720)).toBeLessThan(2);
    const pill = await pillRect(page, 0);
    await page.mouse.move(pill.x + pill.width / 2, pill.y + pill.height / 2);
    await expect(page.getByTestId("editor-hover")).toBeVisible();
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
    near(await rectOf(page, "editor-hover"), pill);
    // A 1 px dashed line on screen whatever the zoom.
    const border = await page.getByTestId("editor-hover").evaluate((el) => getComputedStyle(el).borderTopWidth + " " + getComputedStyle(el).borderTopStyle);
    expect(border).toBe("1px dashed");
  }
});

test("OV-3 / OV-4: a click selects a StatusPill (◇ StatusPill), ⇧-click adds a second (2 · StatusPill)", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  const a = await pillRect(page, 0);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  // The inspector opens with the selection, and the camera eases the pill clear of it when it was under it (#545, E02
  // Geometry, 220 ms): once the camera has settled, the box is on the pill.
  await expect
    .poll(async () => {
      const x = (await pillRect(page, 0)).x;
      await page.waitForTimeout(100);
      return Math.abs((await pillRect(page, 0)).x - x);
    })
    .toBeLessThan(0.5);
  near(await rectOf(page, "editor-sel"), await pillRect(page, 0));
  // The element's frame is selected with it.
  await expect(page.getByTestId("editor-frame")).toHaveAttribute("data-selected", "");
  const b = await pillRect(page, 1);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("editor-selchip")).toHaveText("2 · StatusPill");
  await expect(page.getByTestId("editor-sel")).toHaveCount(2);
  // Each box of a multi-selection is drawn without handles.
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
  // Escape clears the selection, the frame's and the elements'.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
});

test("SY-6: hovering across 20 elements runs no main-thread task over 50 ms", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask" });
  });
  const f = await page.locator("iframe.ed-app").boundingBox();
  if (!f) throw new Error("no frame");
  for (let i = 0; i < 20; i++) {
    await page.mouse.move(f.x + 40 + i * ((f.width - 80) / 19), f.y + 120 + (i % 5) * ((f.height - 200) / 4), { steps: 3 });
  }
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(
    long.filter((d) => d > 50),
    `long tasks ${long.join(", ")}`,
  ).toEqual([]);
});

/** Selects the first StatusPill with a click, and waits for the camera to settle (the inspector may ease it clear). */
async function selectPill(page: Page) {
  const a = await pillRect(page, 0);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  await expect
    .poll(async () => {
      const x = (await pillRect(page, 0)).x;
      await page.waitForTimeout(100);
      return Math.abs((await pillRect(page, 0)).x - x);
    })
    .toBeLessThan(0.5);
}

test("OV-2: ⇧↵ selects the parent; Tab walks to a sibling and ⇧Tab back", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await selectPill(page);
  const pill = await pillRect(page, 0);
  await page.keyboard.press("Shift+Enter");
  await expect(page.getByTestId("editor-selchip")).not.toHaveText("◇ StatusPill");
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  // The parent holds the pill and is larger than it (the tree is by containment, from the box tree).
  await expect
    .poll(async () => {
      const r = await rectOf(page, "editor-sel");
      return (
        r.x <= pill.x + 1 &&
        r.y <= pill.y + 1 &&
        r.x + r.width >= pill.x + pill.width - 1 &&
        r.y + r.height >= pill.y + pill.height - 1 &&
        r.width * r.height > pill.width * pill.height + 1
      );
    })
    .toBe(true);
  const parent = await rectOf(page, "editor-sel");
  // Tab: a sibling of the parent, somewhere else; ⇧Tab comes back to it.
  await page.keyboard.press("Tab");
  await expect
    .poll(async () => Math.abs((await rectOf(page, "editor-sel")).x - parent.x) + Math.abs((await rectOf(page, "editor-sel")).y - parent.y))
    .toBeGreaterThan(2);
  await page.keyboard.press("Shift+Tab");
  await expect
    .poll(async () => Math.abs((await rectOf(page, "editor-sel")).x - parent.x) + Math.abs((await rectOf(page, "editor-sel")).y - parent.y))
    .toBeLessThan(1);
});

test("OV-3: the chip's label crossfades when its words change, and a click on the chip shows it in Layers", async ({ page }) => {
  // The project runs with reduced motion, where the words swap at once (unit-tested); this one runs with motion.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  await zoomTo(page, 0.75);
  // SY-2 says the frame's size and theme in its header chips' words: wait for the chips (the frame facts) before the
  // selection that is announced. Ledgerly has a dark mode, so the theme chip shows, reading System.
  await expect(page.getByTestId("editor-frame-theme")).toHaveAttribute("data-theme-value", "system");
  const sizeChip = (await page.getByTestId("editor-frame-size").innerText()).trim();
  // "md · 1280" says "md", a preset says its name, a bare width says "1280 px".
  const sizeWord = /^\d+$/.test(sizeChip) ? `${sizeChip} px` : sizeChip.split(" · ")[0]!;
  await selectPill(page);
  // Record every outgoing label the chip keys in (the kit's .k-label-out, gone after its 80 ms fade).
  await page.getByTestId("editor-overlay").evaluate((el) => {
    const w = window as unknown as { __out: string[] };
    w.__out = [];
    new MutationObserver((list) => {
      for (const m of list)
        for (const n of Array.from(m.addedNodes)) if (n instanceof HTMLElement && n.classList.contains("k-label-out")) w.__out.push(n.textContent ?? "");
    }).observe(el, { childList: true, subtree: true });
  });
  const b = await pillRect(page, 1);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("editor-selchip")).toHaveText("2 · StatusPill");
  expect(await page.evaluate(() => (window as unknown as { __out: string[] }).__out)).toEqual(["◇ StatusPill"]);
  await expect(page.locator("[data-testid=editor-selchip] .k-label-out")).toHaveCount(0);
  // SY-2: the selection is announced with its frame's size and theme, and with how many are like this.
  await expect(page.getByTestId("editor-overlay-live")).toHaveText(
    new RegExp(`^2 selected: StatusPill, component, on Invoices, ${sizeWord}, system theme\\. \\d+ like this\\.$`),
  );

  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  // The pills sit at the inspector's edge here: pan the chip clear of it first (the wheel pans).
  const chip = await rectOf(page, "editor-selchip");
  await page.mouse.move(400, 450);
  await page.mouse.wheel(Math.max(0, chip.x - 400), 0);
  await expect.poll(async () => (await rectOf(page, "editor-selchip")).x).toBeLessThan(420);
  await page.getByTestId("editor-selchip").click();
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "layers");
  // The selection stays, and Layers opens to it (its row is selected and scrolled into view).
  await expect(page.getByTestId("editor-selchip")).toHaveText("2 · StatusPill");
  await expect(page.locator("[data-testid=editor-panel] [aria-selected=true]").first()).toBeVisible({ timeout: 15_000 });
});

test("OV-14: I enters Interact (the app takes clicks, a banner says so), ⌘-click still selects, V returns to Select", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  // The pointer over the pill first, so the frame's boxes are the page's loaded ones.
  const a = await pillRect(page, 0);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.keyboard.press("i");
  const banner = page.getByTestId("editor-interact-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Interact · clicks go to the app · ⌘-click selects");
  // ⌘-click (Ctrl on Windows and Linux) still selects while the editor has the keyboard.
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  await expect(banner).toBeVisible();
  // A plain click reaches the app: its sidebar links navigate inside the frame.
  const app = page.frameLocator("iframe.ed-app");
  const linkAt = async (name: string) => {
    const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await app.getByRole("link", { name, exact: true }).evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
  };
  let p = await linkAt("Customers");
  await page.mouse.click(p.x, p.y);
  await expect(app.locator("h1")).toHaveText("Customers");
  p = await linkAt("Invoices");
  await page.mouse.click(p.x, p.y);
  await expect(app.locator("h1")).toHaveText("Invoices");
  await expect(app.locator(".pill").first()).toBeVisible();
  // No hover outline in Interact.
  await expect(page.getByTestId("editor-hover")).toBeHidden();
  // The keyboard is the app's now; a click on the empty canvas gives it back, and V returns to Select.
  const f = await page.locator("iframe.ed-app").boundingBox();
  if (!f) throw new Error("no frame");
  const below = f.y + f.height + 30 < 880;
  await page.mouse.click(below ? f.x + f.width / 2 : f.x + f.width + 30, below ? f.y + f.height + 30 : f.y + f.height / 2);
  await page.keyboard.press("v");
  await expect(banner).toBeHidden();
  // Clicks select again.
  const b = await pillRect(page, 0);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  // The banner's button goes back to Select from anywhere.
  await page.keyboard.press("i");
  await expect(banner).toBeVisible();
  await page.getByTestId("editor-interact-exit").click();
  await expect(banner).toBeHidden();
});

test("OV-14: with the app's frame holding the keyboard, ⌘-click selects there (the app sees none of it) and V returns", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await page.keyboard.press("i");
  const banner = page.getByTestId("editor-interact-banner");
  await expect(banner).toBeVisible();
  // A plain click on the app gives its frame the keyboard: the editor's own window no longer hears ⌘ or V.
  const app = page.frameLocator("iframe.ed-app");
  const t = await appRect(page, "h1");
  await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
  // The app counts the presses it gets on the pill: a ⌘-click must not reach it.
  await app
    .locator(".pill")
    .first()
    .evaluate((el) => {
      (window as unknown as { pillPresses: number }).pillPresses = 0;
      el.addEventListener("click", () => (window as unknown as { pillPresses: number }).pillPresses++);
    });
  const a = await pillRect(page, 0);
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2);
  await page.keyboard.up("ControlOrMeta");
  // The in-frame overlay forwards it as inspa:click; the editor selects the deepest element at that point.
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "StatusPill");
  near(await rectOf(page, "editor-sel"), await pillRect(page, 0));
  await expect(banner).toBeVisible();
  expect(
    await app
      .locator(".pill")
      .first()
      .evaluate(() => (window as unknown as { pillPresses: number }).pillPresses),
  ).toBe(0);
  // The keyboard is still the app's: V, forwarded as inspa:key, goes back to Select.
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
  await page.keyboard.press("v");
  await expect(banner).toBeHidden();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
});

test("OV-2: the selection box has handles only where the element can be resized", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  // A block element (the page title) takes a size: four handles.
  await clickAt(page, "h1");
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(4);
  await focusCanvas(page);
  // Inline text doesn't: the pills made inline in the live app (computed display: inline) get the box alone.
  const app = page.frameLocator("iframe.ed-app");
  await app.locator("body").evaluate((body) => {
    const s = document.createElement("style");
    s.id = "e2e-inline-pills";
    s.textContent = ".pill { display: inline !important; }";
    body.append(s);
  });
  await clickAt(page, ".pill");
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
  await expect(page.getByTestId("editor-resize-handle")).toHaveCount(0);
  await focusCanvas(page);
  // Back to inline-block: its handles come back.
  await app.locator("#e2e-inline-pills").evaluate((s) => s.remove());
  await clickAt(page, ".pill");
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(4);
});

// Direct edits on the live app (#561, master doc › E06 Overlay). These change the demo copy's code, so each puts it
// back with ⌘Z before it ends (the other tests read the same copy).
const source = () => readFileSync(join(app, "src", "billing", "InvoicesPage.tsx"), "utf8");

/** The on-screen rect of `selector`'s first match inside the frame (the iframe's rect plus the element's, times the zoom). */
async function appRect(page: Page, selector: string) {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

/** Pans the canvas (the wheel) so `selector`'s element sits at the middle of the window. */
async function bringToMiddle(page: Page, selector: string) {
  const at = await appRect(page, selector);
  await page.mouse.move(720, 450);
  await page.mouse.wheel(at.x + at.width / 2 - 720, at.y + at.height / 2 - 450);
  await expect
    .poll(async () => {
      const r = await appRect(page, selector);
      return Math.abs(r.y + r.height / 2 - 450);
    })
    .toBeLessThan(2);
}

/** The middle of `selector`'s first match on screen. */
async function middle(page: Page, selector: string) {
  const r = await appRect(page, selector);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, r };
}

/** A click at the middle of `selector`'s first match: it selects what the overlay hits there. */
async function clickAt(page: Page, selector: string) {
  const m = await middle(page, selector);
  await page.mouse.move(m.x, m.y);
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  // The inspector opens with the selection and may ease the camera to keep it clear: wait for the camera to settle,
  // then say where the element is now.
  await expect
    .poll(async () => {
      const x = (await appRect(page, selector)).x;
      await page.waitForTimeout(100);
      return Math.abs((await appRect(page, selector)).x - x);
    })
    .toBeLessThan(0.5);
  return middle(page, selector);
}

/**
 * Double-clicks the text at `selector`, which sits inside the component instance `component`: the first click selects
 * the instance, and the double-click goes to the text under the pointer (OV-9 wins over entering, OV-10).
 */
async function doubleClickText(page: Page, component: string, selector: string) {
  const m = await clickAt(page, selector);
  await expect(page.getByTestId("editor-selchip")).toHaveText(`◇ ${component}`);
  await page.mouse.dblclick(m.x, m.y);
  return m;
}

/** A click on the empty canvas beside the frame (it clears the selection). */
async function focusCanvas(page: Page) {
  const f = await page.locator("iframe.ed-app").boundingBox();
  if (!f) throw new Error("no frame");
  await page.mouse.click(f.x > 60 ? f.x - 30 : f.x + f.width + 30, f.y + f.height / 2);
}

/** Whether the page header's "Export" button is written after "New invoice" (the first of each in the file). */
const exportLast = () => source().indexOf(">Export</Button>") > source().indexOf("<Button>New invoice</Button>");

test("OV-8: ⌘↓ moves the selected header button after its neighbour in the JSX, ⌘Z puts it back", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = source();
  expect(exportLast()).toBe(false);
  await clickAt(page, ".page-header__actions > :nth-child(1)");
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ Button");
  await page.keyboard.press("ControlOrMeta+ArrowDown");
  // The JSX is rewritten in the new order (no agent), and the app re-renders it.
  await expect.poll(exportLast, { timeout: 15_000 }).toBe(true);
  const app2 = page.frameLocator("iframe.ed-app");
  await expect(app2.locator("header button").first()).toHaveText("New invoice", { timeout: 15_000 });
  // ⌘Z reverts the move.
  await focusCanvas(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
  await expect(app2.locator("header button").first()).toHaveText("Export", { timeout: 15_000 });
});

test("OV-8: dragging the selected header button past its neighbour shows the insertion line and reorders the JSX", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.5);
  await bringToMiddle(page, "h1");
  const before = source();
  const m = await clickAt(page, ".page-header__actions > :nth-child(1)");
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ Button");
  const next = await middle(page, ".page-header__actions > :nth-child(2)");
  // SY-6: no main-thread task over 50 ms during the drag.
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask" });
  });
  await page.mouse.move(m.x, m.y);
  await page.mouse.down();
  await page.mouse.move(m.x + 12, m.y, { steps: 3 });
  // Past the middle of "New invoice", the drop is after it.
  await page.mouse.move(next.x + next.r.width / 4, m.y, { steps: 12 });
  const line = page.getByTestId("editor-reorder-line");
  await expect(line).toBeVisible();
  // The buttons sit in a row, so the 2 px insertion line stands upright, and the lifted box follows the pointer.
  await expect(line).toHaveClass(/k-insert--v/);
  await expect(page.getByTestId("editor-reorder-ghost")).toBeVisible();
  await page.mouse.up();
  await expect(line).toBeHidden();
  await expect.poll(exportLast, { timeout: 15_000 }).toBe(true);
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(
    long.filter((d) => d > 50),
    `long tasks ${long.join(", ")}`,
  ).toEqual([]);
  await focusCanvas(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
});

test("OV-9: double-click the page title and type: the source string changes, ⌘Z reverts it", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = source();
  expect(before).toContain('title="Invoices"');
  await doubleClickText(page, "PageHeader", "h1");
  // It is not entered: the title is the selection, and the chip doesn't say inside.
  await expect(page.getByTestId("editor-selchip")).not.toContainText("inside");
  const app2 = page.frameLocator("iframe.ed-app");
  // The frame's own overlay makes the title editable in place, and the frame takes the keyboard.
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  // No handles while typing, and the chip says so (E06 OV-9).
  await expect(page.getByTestId("editor-selchip")).toHaveText("Editing text · ↵ keeps");
  // The chip sits on the title's box (its left edge, just above it), not at the window's corner.
  await expect
    .poll(async () => {
      const [c, s] = [await rectOf(page, "editor-selchip"), await rectOf(page, "editor-sel")];
      return Math.abs(c.x - s.x) <= 2 && Math.abs(c.y + c.height - s.y) <= 8;
    })
    .toBe(true);
  await expect(page.getByTestId("editor-resize-handle")).toHaveCount(0);
  await expect(page.getByTestId("editor-spacing-handle")).toHaveCount(0);
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Bills");
  await page.keyboard.press("Enter");
  // Typing is over: the chip names the element again and its handles come back.
  await expect(page.getByTestId("editor-selchip")).not.toContainText("Editing text");
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(4);
  await expect.poll(source, { timeout: 15_000 }).toContain('title="Bills"');
  await expect(app2.locator("h1")).toHaveText("Bills", { timeout: 15_000 });
  // Typing is over: the editor has the keyboard back from the frame, so ⌘Z is the editor's.
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("IFRAME");
  await focusCanvas(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
  await expect(app2.locator("h1")).toHaveText("Invoices", { timeout: 15_000 });
});

test("OV-9: double-click text that comes from data says so, and nothing becomes editable", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = source();
  // The first row's amount is rendered from the invoices data (`{formatAmount(inv.amountCents)}`), not written in the JSX.
  await doubleClickText(page, "InvoiceTable", "tbody tr td.invoice-table__num");
  await expect(page.getByTestId("editor-edit-notice")).toContainText("This comes from data", { timeout: 10_000 });
  await expect(page.getByTestId("editor-selchip")).not.toContainText("Editing text");
  await expect(page.frameLocator("iframe.ed-app").locator("[contenteditable]")).toHaveCount(0);
  expect(source()).toBe(before);
});
