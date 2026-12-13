// Playwright project `editor-overlay` (derived from this file, see e2e/projects.mjs): the new editor's overlay layer
// (#487, master doc › E06 Overlay) on examples/ledgerly's Invoices, behind `?editor=2`:
//   1. OV-1: hovering a StatusPill draws a 1 px dashed outline in the editor's own layer whose rect matches the
//      element's on-screen rect within 1 px, at 50% and at 150% zoom.
//   2. OV-3 / OV-4: a click selects it and the chip reads "◇ StatusPill"; ⇧-click adds a second, "2 layers".
//   3. SY-6: moving the pointer across 20 elements runs no main-thread task over 50 ms.
//   4. OV-3: the chip's label crossfades (.k-label-out) when its words change, a click on the chip opens Layers to the
//      selection, and SY-2 announces the frame's size and theme and "N like this".
//   5. OV-8 (#561): ⌘↓ and a drag (2 px insertion line, no long task) reorder the header's buttons in the JSX; ⌘Z.
//      Mid-drag the neighbours make room in the frame (#906's inspa:reorder-room, the CSS translate).
//   6. OV-9 (#561): a double-click on the page title types into the live app and writes the `title` prop at its call
//      site; ⌘Z reverts. Text from data says so and nothing becomes editable.
//      #1622: while a slow text lookup (held 1.5 s) runs, the chip reads "Finding the text…"; a refusal clears it.
//   7. OV-14 (#487, #912): with the app's frame holding the keyboard, a ⌘-click selects (forwarded as inspa:click, the
//      app sees none of it) and V (forwarded as inspa:key) goes back to Select.
//   8. OV-2 (#487): the selection box has handles only where the element can be resized (not on inline text).
//   9. OV-7 (#561): dragging the Hug actions row's right edge ("W Hug → N", previewed, no long task) writes a fixed
//      width in its rule; double-clicking the edge writes Hug (fit-content); ⌘Z undoes each. The same on the New
//      invoice button (◇ Button, a computed className): written at its call site (#995).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type Response } from "@playwright/test";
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
  // The first-edit hint (#1393) steps the "Add N more" pages bar down onto the top frame's header: a used project.
  await page.addInitScript(() => localStorage.setItem("inspa.hint.first-edit.Ledgerly", "1"));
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
  // The label reads the target zoom at once; the frame gets there a moment later (on CI the next read of the
  // pill's rect could land before it, at the old zoom, and the hover then missed the pill). Wait for the frame.
  await expect
    .poll(async () => {
      const a = await frameAt(page);
      await page.waitForTimeout(50);
      const b = await frameAt(page);
      return Math.abs(a.k - zoom) < 0.001 && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.k - b.k) < 0.5;
    })
    .toBe(true);
}

/** The frame's on-screen top-left and its scale (client width over layout width). */
async function frameAt(page: Page) {
  return page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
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
    // V3-03 Hover outline: a 1 px solid line on screen whatever the zoom.
    const border = await page.getByTestId("editor-hover").evaluate((el) => getComputedStyle(el).borderTopWidth + " " + getComputedStyle(el).borderTopStyle);
    expect(border).toBe("1px solid");
  }
});

test("OV-3 / OV-4: a click selects a StatusPill (◇ StatusPill), ⇧-click adds a second (2 layers)", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  const a = await pillRect(page, 0);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill");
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
  // A pill clear of the selection bar, which sits 8 px below the first one (V3-03).
  const b = await pillRect(page, 3);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("2 layers");
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-sel-bounds")).toHaveCount(2);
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
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill");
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
  await expect(page.getByTestId("editor-selbar-tag")).not.toHaveText("◇ StatusPill");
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
  // Its words, not its rendered text: header chips are hidden at rest (V3-02 T-CV-07).
  const sizeChip = ((await page.getByTestId("editor-frame-size").textContent()) ?? "").trim();
  // "Desktop · 1280" says "Desktop" (AU-4 #1193).
  const sizeWord = sizeChip.split(" · ")[0]!;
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
  // A pill clear of the selection bar, which sits 8 px below the first one (V3-03).
  const b = await pillRect(page, 3);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("2 layers");
  expect(await page.evaluate(() => (window as unknown as { __out: string[] }).__out)).toEqual(["◇ StatusPill"]);
  await expect(page.locator("[data-testid=editor-selbar-tag] .k-label-out")).toHaveCount(0);
  // SY-2: the selection is announced with its frame's size and theme, and with how many are like this.
  await expect(page.getByTestId("editor-overlay-live")).toHaveText(
    new RegExp(`^2 selected: StatusPill, component, on Invoices, ${sizeWord}, system theme\\. \\d+ like this\\.$`),
  );

  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  // The pills sit at the inspector's edge here: pan the chip clear of it first (the wheel pans).
  const chip = await rectOf(page, "editor-selbar-tag");
  await page.mouse.move(400, 450);
  await page.mouse.wheel(Math.max(0, chip.x - 400), 0);
  await expect.poll(async () => (await rectOf(page, "editor-selbar-tag")).x).toBeLessThan(420);
  await page.getByTestId("editor-selbar-tag").click();
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "layers");
  // The selection stays, and Layers opens to it (its row is selected and scrolled into view).
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("2 layers");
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
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill");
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
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill");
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
  // A component (the page header, which a click on its title selects) takes a size: four handles.
  await clickAt(page, "h1");
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(4);
  await focusCanvas(page);
  // Text never does, a table cell neither (V3-03 T-SEL-04): the table's first header cell, ⌘-clicked to reach it.
  await selectTh(page);
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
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
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill");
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
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText(`◇ ${component}`);
  await page.mouse.dblclick(m.x, m.y);
  return m;
}

/** A click on the empty canvas beside the frame (it clears the selection). */
async function focusCanvas(page: Page) {
  const f = await page.locator("iframe.ed-app").boundingBox();
  if (!f) throw new Error("no frame");
  await page.mouse.click(f.x > 60 ? f.x - 30 : f.x + f.width + 30, f.y + f.height / 2);
}

/** The answer to the next POST to `path` (an edit's own request). Call it before the gesture that sends it. */
function editAnswer(page: Page, path: RegExp) {
  return page.waitForResponse((r) => r.request().method() === "POST" && path.test(new URL(r.url()).pathname));
}

/**
 * ⌘Z on the canvas once `edit` has answered. The file is written, and hot-reloaded, before the edit's step is
 * recorded, and the daemon refuses an undo while an edit runs (409 `busy`, a toast; nothing retries). So a ⌘Z
 * sent as soon as the file changes can be dropped on a slow machine: wait for the edit, then check the undo took.
 */
async function undoAfter(page: Page, edit: Promise<Response>) {
  expect((await edit).status()).toBe(200);
  await focusCanvas(page);
  const undone = page.waitForResponse((r) => /\/api\/(session\/)?undo$/.test(new URL(r.url()).pathname));
  await page.keyboard.press("ControlOrMeta+z");
  const res = await undone;
  expect(res.status(), await res.text()).toBe(200);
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
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ Button");
  const moved = editAnswer(page, /^\/api\/move$/);
  await page.keyboard.press("ControlOrMeta+ArrowDown");
  // The JSX is rewritten in the new order (no agent), and the app re-renders it.
  await expect.poll(exportLast, { timeout: 15_000 }).toBe(true);
  const app2 = page.frameLocator("iframe.ed-app");
  await expect(app2.locator("header button").first()).toHaveText("New invoice", { timeout: 15_000 });
  // ⌘Z reverts the move.
  await undoAfter(page, moved);
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
  await expect(app2.locator("header button").first()).toHaveText("Export", { timeout: 15_000 });
});

test("OV-8: dragging the selected header button past its neighbour shows the insertion line and reorders the JSX", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.5);
  await bringToMiddle(page, "h1");
  const before = source();
  const m = await clickAt(page, ".page-header__actions > :nth-child(1)");
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ Button");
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
  // The neighbours make room (#906, inspa:reorder-room): "New invoice" slides left into the first place, by the CSS
  // `translate` only, while "Export" slides right.
  const drawnX = (n: number) =>
    page
      .frameLocator("iframe.ed-app")
      .locator(`.page-header__actions > :nth-child(${n})`)
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).translate.split(" ")[0] || "0") || 0);
  await expect.poll(() => drawnX(2), { timeout: 5_000 }).toBeLessThan(-10);
  await expect.poll(() => drawnX(1), { timeout: 5_000 }).toBeGreaterThan(10);
  const moved = editAnswer(page, /^\/api\/move$/);
  await page.mouse.up();
  await expect(line).toBeHidden();
  await expect.poll(exportLast, { timeout: 15_000 }).toBe(true);
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(
    long.filter((d) => d > 50),
    `long tasks ${long.join(", ")}`,
  ).toEqual([]);
  await undoAfter(page, moved);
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
  await expect(page.getByTestId("editor-selbar-tag")).not.toContainText("inside");
  const app2 = page.frameLocator("iframe.ed-app");
  // The frame's own overlay makes the title editable in place, and the frame takes the keyboard.
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  // No handles while typing, and the chip says so (E06 OV-9).
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("Editing text · Esc keeps");
  // The chip sits on the title's box (its left edge), not at the window's corner: just above it, or, the title being at
  // the frame's top (the header lane stays clear, V3-02 T-CV-06), below it and the bar. Never on the text (#1502).
  await expect
    .poll(async () => {
      const [c, s] = [await rectOf(page, "editor-selbar-tag"), await rectOf(page, "editor-sel")];
      return Math.abs(c.x - s.x) <= 2 && (Math.abs(c.y + c.height - s.y) <= 8 || c.y >= s.y + s.height);
    })
    .toBe(true);
  await expect(page.getByTestId("editor-resize-handle")).toHaveCount(0);
  await expect(page.getByTestId("editor-spacing-handle")).toHaveCount(0);
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Bills");
  const typed = editAnswer(page, /^\/api\/text-edit$/);
  await page.keyboard.press("Enter");
  // Typing is over: the chip names the element again. It is text, so it still has no handles (V3-03 T-SEL-04).
  await expect(page.getByTestId("editor-selbar-tag")).not.toContainText("Editing text");
  await expect(page.locator("[data-testid=editor-sel] > i")).toHaveCount(0);
  await expect.poll(source, { timeout: 15_000 }).toContain('title="Bills"');
  await expect(app2.locator("h1")).toHaveText("Bills", { timeout: 15_000 });
  // Typing is over: the editor has the keyboard back from the frame, so ⌘Z is the editor's.
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("IFRAME");
  await undoAfter(page, typed);
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
  await expect(app2.locator("h1")).toHaveText("Invoices", { timeout: 15_000 });
});

function meets(a: { x: number; y: number; width: number; height: number }, b: typeof a) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("OV-9: at 80% (⇧2) and 50% the Editing text chip stays off the title near the frame's top, and off the bar (#1502)", async ({ page }) => {
  await open(page);
  // The audit's steps: select the frame by its name, ⇧2 (fit selection): 80% in a 1440 × 900 window (a point or two
  // either way with the panels the canvas restores). The name is at the header's left end: the first open fits once and
  // the pages bar never refits it (CS-1, #1665), so at that fit the "Add N more" bar sits over the header's middle.
  await page
    .getByTestId("editor-frame-header")
    .first()
    .click({ position: { x: 24, y: 12 } });
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText(/^(7[6-9]|8[0-4])%$/);
  const zoom = Number((await page.getByTestId("editor-zoom-pct").textContent())!.replace("%", "")) / 100;
  await expect
    .poll(async () => {
      const a = await frameAt(page);
      await page.waitForTimeout(50);
      const b = await frameAt(page);
      return Math.abs(a.k - zoom) < 0.01 && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 0.5;
    })
    .toBe(true);
  await focusCanvas(page);
  const before = source();
  await doubleClickText(page, "PageHeader", "h1");
  const app2 = page.frameLocator("iframe.ed-app");
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("Editing text · Esc keeps");
  // The chip meets neither the title being typed into nor the bar, whichever side it is on. (At 80% the title is
  // ~25.5 px under the frame's top on screen, a hair inside the 26 px with no room above; at 82% it is just outside.)
  const off = async (below: boolean) => {
    const [c, h, bar] = [await rectOf(page, "editor-selbar-tag"), await appRect(page, "h1"), await rectOf(page, "editor-selbar")];
    return !meets(c, h) && !meets(c, bar) && (!below || c.y >= h.y + h.height);
  };
  await expect.poll(() => off(false)).toBe(true);
  // Type: End, then " 2026". The chip still clears what is being typed.
  await page.keyboard.press("End");
  await page.keyboard.type(" 2026");
  await expect(app2.locator("h1")).toHaveText("Invoices 2026");
  await expect.poll(() => off(false)).toBe(true);
  const typed = editAnswer(page, /^\/api\/text-edit$/);
  await page.keyboard.press("Enter");
  await expect.poll(source, { timeout: 15_000 }).toContain('title="Invoices 2026"');
  await undoAfter(page, typed);
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
  await expect(app2.locator("h1")).toHaveText("Invoices", { timeout: 15_000 });
  // The no-room-above case, with margin: at 50% the title is ~16 px under the frame's top, inside the 26 px where the
  // name chip tucks into the box. While typing, the chip goes below the title and the bar instead.
  await zoomTo(page, 0.5);
  await focusCanvas(page);
  await doubleClickText(page, "PageHeader", "h1");
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("Editing text · Esc keeps");
  expect((await appRect(page, "h1")).y - (await frameAt(page)).y).toBeLessThan(26);
  await expect.poll(() => off(true)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(0);
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
});

test("OV-9: Esc keeps the typed text (written to the source), ⌘Z reverts it (#906)", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = source();
  expect(before).toContain('title="Invoices"');
  await doubleClickText(page, "PageHeader", "h1");
  const app2 = page.frameLocator("iframe.ed-app");
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Bills");
  const typed = editAnswer(page, /^\/api\/text-edit$/);
  await page.keyboard.press("Escape");
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(0);
  await expect.poll(source, { timeout: 15_000 }).toContain('title="Bills"');
  await expect(app2.locator("h1")).toHaveText("Bills", { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("IFRAME");
  await undoAfter(page, typed);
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
  await expect(page.getByTestId("editor-selbar-tag")).not.toContainText("Editing text");
  await expect(page.frameLocator("iframe.ed-app").locator("[contenteditable]")).toHaveCount(0);
  expect(source()).toBe(before);
});

/** Holds every `GET /api/text` (where the text is written) for `ms`, as a busy dev server would (#1285). */
async function slowTextLookup(page: Page, ms: number) {
  await page.route(
    (url) => url.pathname === "/api/text",
    async (route) => {
      await new Promise((r) => setTimeout(r, ms));
      await route.continue();
    },
  );
}

test("OV-9 (#1622): while a slow text lookup runs the chip says Finding the text…, then the text is editable", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = source();
  await slowTextLookup(page, 1500);
  const chip = page.getByTestId("editor-selbar-tag");
  const app2 = page.frameLocator("iframe.ed-app");
  await doubleClickText(page, "PageHeader", "h1");
  // The lookup is still running: the selection shows it is working, and nothing is editable yet.
  await expect(chip).toHaveText("Finding the text…", { timeout: 1400 });
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(0);
  // Then the lookup answers and typing begins as usual.
  await expect(app2.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
  await expect(chip).toHaveText("Editing text · Esc keeps");
  // ↵ with nothing typed ends it with no change.
  await page.keyboard.press("Enter");
  await expect(chip).not.toContainText("Editing text");
  await expect(chip).not.toContainText("Finding");
  expect(source()).toBe(before);
});

test("OV-9 (#1622): a slow lookup that is refused clears Finding the text… and says why", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = source();
  await slowTextLookup(page, 1500);
  const chip = page.getByTestId("editor-selbar-tag");
  await doubleClickText(page, "InvoiceTable", "tbody tr td.invoice-table__num");
  await expect(chip).toHaveText("Finding the text…", { timeout: 1400 });
  await expect(page.getByTestId("editor-edit-notice")).toContainText("This comes from data", { timeout: 10_000 });
  await expect(chip).not.toContainText("Finding");
  await expect(chip).not.toContainText("Editing text");
  await expect(page.frameLocator("iframe.ed-app").locator("[contenteditable]")).toHaveCount(0);
  expect(source()).toBe(before);
});

test("OV-9: text from data offers the fixture; without the proxy, Fill with sample data says the frame keeps the app's data", async ({ page }) => {
  // Ledgerly's Vite plugin opens the app directly (no Inspa proxy), so nothing can answer it from a fixture: the notice
  // offers to make one and says plainly that this frame still shows the app's own data. Opening the fixture a proxied
  // frame answers from is covered in packages/ui/src/editor2/hostEdits.test.ts.
  const sample = join(app, "inspa", "fixtures", "sample.json");
  try {
    await open(page);
    await zoomTo(page, 0.75);
    await bringToMiddle(page, "h1");
    const cell = "tbody tr td.invoice-table__num";
    const notice = page.getByTestId("editor-edit-notice");
    const offer = page.getByTestId("editor-edit-notice-offer");
    const amount = (await page.frameLocator("iframe.ed-app").locator(cell).first().textContent()) ?? "";
    expect(existsSync(sample)).toBe(false);
    await doubleClickText(page, "InvoiceTable", cell);
    await expect(notice).toContainText("This comes from data", { timeout: 10_000 });
    await expect(offer).toHaveText("Fill with sample data");
    // The notice stays while the pointer is on it (it would otherwise go after its time).
    await offer.hover();
    await page.waitForTimeout(500);
    await offer.click();
    await expect(notice).toContainText("Sample data saved in inspa/fixtures/sample.json, but this frame still shows your app's own data", {
      timeout: 15_000,
    });
    expect(JSON.parse(readFileSync(sample, "utf8"))).toBeTruthy();
    await expect(page.frameLocator("iframe.ed-app").locator(cell).first()).toHaveText(amount, { timeout: 30_000 });
    // The sample isn't what this frame is answered from, so it is never offered as "the fixture".
    let at = { x: 0, y: 0 };
    await expect(async () => {
      await focusCanvas(page);
      at = await clickAt(page, cell);
      await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ InvoiceTable", { timeout: 1500 });
    }).toPass({ timeout: 30_000 });
    await page.mouse.dblclick(at.x, at.y);
    await expect(notice).toContainText("This comes from data", { timeout: 10_000 });
    await expect(offer).toHaveText("Fill with sample data");
  } finally {
    // Leave the shared demo as it was for the other cases: no sample file.
    rmSync(sample, { force: true });
  }
});

// OV-6 spacing handles: the header's actions row is a flex row with `gap: var(--space-2)` (8 px) in its own rule.
const headerCss = () => readFileSync(join(app, "src", "layout", "PageHeader.css"), "utf8");

/** ⌘-clicks (Ctrl) the gap between the header's two buttons, selecting the actions row; returns its gap stripe. */
async function selectActionsGap(page: Page) {
  const [a, b] = [await middle(page, ".page-header__actions > :nth-child(1)"), await middle(page, ".page-header__actions > :nth-child(2)")];
  const p = { x: (a.r.x + a.r.width + b.r.x) / 2, y: a.y };
  await page.mouse.move(p.x, p.y);
  await page.keyboard.down("Control");
  await page.mouse.move(p.x, p.y + 1);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  const stripe = page.locator("[data-testid=editor-spacing-handle][data-kind=gap]");
  await expect(stripe).toHaveCount(1);
  // The inspector may ease the camera: wait for the stripe to stop moving.
  await expect
    .poll(async () => {
      const x = (await stripe.boundingBox())!.x;
      await page.waitForTimeout(100);
      return Math.abs((await stripe.boundingBox())!.x - x);
    })
    .toBeLessThan(0.5);
  return stripe;
}

/**
 * Drags the gap stripe right by `canvasPx` of the app's CSS px (⇧ held when `free`), and checks the mid-drag label.
 * Returns the answer to the write the drop sends.
 */
async function dragGap(page: Page, stripe: ReturnType<Page["locator"]>, canvasPx: number, label: string, free = false) {
  const s = (await stripe.boundingBox())!;
  const zoom = Number((await page.getByTestId("editor-zoom-pct").textContent())!.replace("%", "")) / 100;
  const from = { x: s.x + s.width / 2, y: s.y + s.height / 2 };
  await watchLongTasks(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (free) await page.keyboard.down("Shift");
  await page.mouse.move(from.x + canvasPx * zoom, from.y, { steps: 8 });
  await expect(page.getByTestId("editor-spacing-label")).toHaveText(label);
  await page.screenshot({ path: test.info().outputPath(`spacing-gap-mid-drag${free ? "-free" : ""}.png`) });
  const written = editAnswer(page, /^\/api\/(style|tailwind)-edit$/);
  await page.mouse.up();
  if (free) await page.keyboard.up("Shift");
  // A short drag is the handle's, not a canvas marquee: the selection stays.
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-marquee")).toBeHidden();
  expect(await longTasks(page)).toEqual([]);
  return { written };
}

test("OV-6: the actions row's gap stripe drags token to token, writes the token in its rule, and ⌘Z restores it", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = headerCss();
  expect(before).toMatch(/\.page-header__actions \{[^}]*gap: var\(--space-2\);/);
  const stripe = await selectActionsGap(page);
  // 8 px + 5 px lands nearest the next step on the scale: 12 · space-3.
  const { written } = await dragGap(page, stripe, 5, "12 · space-3");
  await expect.poll(headerCss, { timeout: 15_000 }).toMatch(/\.page-header__actions \{[^}]*gap: var\(--space-3\);/);
  // Only that one value changed in the file.
  const after = headerCss();
  expect(after.replace("gap: var(--space-3);", "gap: var(--space-2);")).toBe(before);
  // The app re-renders with the new gap.
  await expect
    .poll(
      () =>
        page
          .frameLocator("iframe.ed-app")
          .locator(".page-header__actions")
          .evaluate((el) => getComputedStyle(el).columnGap),
      { timeout: 15_000 },
    )
    .toBe("12px");
  await undoAfter(page, written);
  await expect.poll(headerCss, { timeout: 15_000 }).toBe(before);
});

test("OV-6: ⇧ while dragging the gap stripe writes a free px value", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = headerCss();
  const stripe = await selectActionsGap(page);
  const { written } = await dragGap(page, stripe, 5, "13", true);
  await expect.poll(headerCss, { timeout: 15_000 }).toMatch(/\.page-header__actions \{[^}]*gap: 13px;/);
  expect(headerCss().replace("gap: 13px;", "gap: var(--space-2);")).toBe(before);
  await expect
    .poll(
      () =>
        page
          .frameLocator("iframe.ed-app")
          .locator(".page-header__actions")
          .evaluate((el) => getComputedStyle(el).columnGap),
      { timeout: 15_000 },
    )
    .toBe("13px");
  await undoAfter(page, written);
  await expect.poll(headerCss, { timeout: 15_000 }).toBe(before);
});

// OV-7 resize handles: the actions row is Hug (its rule sets no width), so its first resize adds `width` to that
// rule (core's #867 sizing rule); double-clicking the edge writes Hug (`fit-content`) back.
test("OV-7: dragging the actions row's right edge writes a fixed width (W Hug → N), ⌘Z restores it, double-click the edge for Hug", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const before = headerCss();
  expect(before).not.toMatch(/\.page-header__actions \{[^}]*width/);
  try {
    await selectActionsGap(page);
    const handle = page.locator("[data-testid=editor-resize-edge][data-edge=e]");
    await expect(handle).toHaveCount(1);
    const css = await page
      .frameLocator("iframe.ed-app")
      .locator(".page-header__actions")
      .evaluate((el) => el.getBoundingClientRect().width);
    const h = (await handle.boundingBox())!;
    const from = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    // SY-6: no main-thread task over 50 ms while the label follows the pointer.
    await watchLongTasks(page);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // 40 of the app's CSS px at 75%.
    await page.mouse.move(from.x + 40 * 0.75, from.y, { steps: 10 });
    const label = page.getByTestId("editor-resize-label");
    await expect(label).toHaveText(/^W Hug → \d+$/);
    const to = Number((await label.textContent())!.split("→ ")[1]);
    expect(Math.abs(to - (css + 40)), `label ${to} vs ${css} + 40`).toBeLessThanOrEqual(1);
    // The frame previews the size mid-drag.
    await expect
      .poll(() =>
        page
          .frameLocator("iframe.ed-app")
          .locator(".page-header__actions")
          .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      )
      .toBe(to);
    await page.screenshot({ path: test.info().outputPath("resize-mid-drag.png") });
    const written = page.waitForResponse((r) => /\/api\/(style|tailwind)-edit$/.test(new URL(r.url()).pathname));
    await page.mouse.up();
    expect(await longTasks(page)).toEqual([]);
    await expect(page.getByTestId("editor-resize-label")).toHaveCount(0);
    expect((await written).status()).toBe(200);
    // The selection stays (a handle's drag is not a marquee), and only that rule gained a width.
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    await expect.poll(headerCss, { timeout: 15_000 }).toMatch(new RegExp(`\\.page-header__actions \\{[^}]*width: ${to}px;`));
    expect(headerCss().replace(new RegExp(`\\n\\s*width: ${to}px;`), "")).toBe(before);
    await expect
      .poll(
        () =>
          page
            .frameLocator("iframe.ed-app")
            .locator(".page-header__actions")
            .evaluate((el) => getComputedStyle(el).width),
        { timeout: 15_000 },
      )
      .toBe(`${to}px`);
    // Double-click the same edge: back to Hug.
    const h2 = (await handle.boundingBox())!;
    const hugged = page.waitForResponse((r) => /\/api\/(style|tailwind)-edit$/.test(new URL(r.url()).pathname));
    await page.mouse.dblclick(h2.x + h2.width / 2, h2.y + h2.height / 2);
    expect((await hugged).status()).toBe(200);
    await expect.poll(headerCss, { timeout: 15_000 }).toMatch(/\.page-header__actions \{[^}]*width: fit-content;/);
    // ⌘Z twice: Hug, then the fixed width, are undone; the rule is as it was.
    // Each undo waits for the last to answer: the daemon refuses an undo while one is running (409 busy).
    await focusCanvas(page);
    const undo = async () => {
      const done = page.waitForResponse((r) => /\/api\/(session\/)?undo$/.test(new URL(r.url()).pathname));
      await page.keyboard.press("ControlOrMeta+z");
      expect((await done).status()).toBe(200);
    };
    await undo();
    await expect.poll(headerCss, { timeout: 15_000 }).toMatch(new RegExp(`\\.page-header__actions \\{[^}]*width: ${to}px;`));
    await undo();
    await expect.poll(headerCss, { timeout: 15_000 }).toBe(before);
  } finally {
    // The demo copy is shared: never leave a resized header behind for the other cases.
    if (headerCss() !== before) writeFileSync(join(app, "src", "layout", "PageHeader.css"), before);
  }
});

// OV-7 on a component instance (#995): the New invoice button's element builds its className at run time, so its
// resize is written at its call site (a class of its own on `<Button>New invoice</Button>`), never on the shared `.btn`.
test("OV-7: dragging the New invoice button's right edge writes a fixed width at its call site (W Hug → N), double-click for Hug, ⌘Z restores it", async ({
  page,
}) => {
  await open(page);
  await zoomTo(page, 0.75);
  await bringToMiddle(page, "h1");
  const button = ".page-header__actions > :nth-child(2)";
  const cssFile = join(app, "src", "components", "Button.css");
  const pageFile = join(app, "src", "billing", "InvoicesPage.tsx");
  const before = { css: readFileSync(cssFile, "utf8"), page: source() };
  const width = () =>
    page
      .frameLocator("iframe.ed-app")
      .locator(button)
      .evaluate((el) => el.getBoundingClientRect().width);
  try {
    await clickAt(page, button);
    await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ Button");
    const handle = page.locator("[data-testid=editor-resize-edge][data-edge=e]");
    await expect(handle).toHaveCount(1);
    const natural = await width();
    const h = (await handle.boundingBox())!;
    const from = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    await watchLongTasks(page);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 40 * 0.75, from.y, { steps: 10 });
    const label = page.getByTestId("editor-resize-label");
    await expect(label).toHaveText(/^W Hug → \d+$/);
    const to = Number((await label.textContent())!.split("→ ")[1]);
    expect(Math.abs(to - (natural + 40)), `label ${to} vs ${natural} + 40`).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath("resize-instance-mid-drag.png") });
    const written = page.waitForResponse((r) => /\/api\/(style|tailwind)-edit$/.test(new URL(r.url()).pathname));
    await page.mouse.up();
    expect(await longTasks(page)).toEqual([]);
    const res = await written;
    expect(res.status(), await res.text()).toBe(200);
    // The call site gets a class of its own; the shared .btn rule keeps no width.
    await expect.poll(source, { timeout: 15_000 }).toMatch(/<Button className="[\w-]+">New invoice<\/Button>/);
    expect(readFileSync(cssFile, "utf8")).toMatch(new RegExp(`width: ${to}px;`));
    expect(readFileSync(cssFile, "utf8").match(/\.btn \{[^}]*\}/)?.[0]).toBe(before.css.match(/\.btn \{[^}]*\}/)?.[0]);
    await expect.poll(async () => Math.round(await width()), { timeout: 15_000 }).toBe(to);
    // Double-click the same edge: back to Hug.
    const h2 = (await handle.boundingBox())!;
    const hugged = page.waitForResponse((r) => /\/api\/(style|tailwind)-edit$/.test(new URL(r.url()).pathname));
    await page.mouse.dblclick(h2.x + h2.width / 2, h2.y + h2.height / 2);
    expect((await hugged).status()).toBe(200);
    await expect.poll(async () => Math.abs((await width()) - natural), { timeout: 15_000 }).toBeLessThanOrEqual(1);
    // ⌘Z twice: Hug, then the fixed width (and the call site's class) are undone.
    await focusCanvas(page);
    const undo = async () => {
      const done = page.waitForResponse((r) => /\/api\/(session\/)?undo$/.test(new URL(r.url()).pathname));
      await page.keyboard.press("ControlOrMeta+z");
      expect((await done).status()).toBe(200);
    };
    await undo();
    await undo();
    await expect.poll(source, { timeout: 15_000 }).toBe(before.page);
    await expect.poll(() => readFileSync(cssFile, "utf8"), { timeout: 15_000 }).toBe(before.css);
  } finally {
    // The demo copy is shared: never leave a resized button behind for the other cases.
    if (readFileSync(cssFile, "utf8") !== before.css) writeFileSync(cssFile, before.css);
    if (source() !== before.page) writeFileSync(pageFile, before.page);
  }
});

// OV-5, OV-10, OV-11, OV-12 (#561), restored from the specs #885 folded away (editor-measure-guides,
// editor-boundary-lock), as cases here rather than new editor-* specs (a kit change's CI plan, e2e/affected.test.mjs).
type Rect = { x: number; y: number; width: number; height: number };
const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** The rect of `selector`'s `n`th match in the app: in the app's CSS px (`css`) and on the screen. */
async function inApp(page: Page, selector: string, n = 0): Promise<{ css: Rect; screen: Rect }> {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const css = await page
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { css, screen: { x: f.x + css.x * f.k, y: f.y + css.y * f.k, width: css.width * f.k, height: css.height * f.k } };
}

/** Watches for main-thread tasks from now on (SY-6); `longTasks` reads those over 50 ms. */
async function watchLongTasks(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask" });
  });
}
const longTasks = async (page: Page) => (await page.evaluate(() => (window as unknown as { __long: number[] }).__long)).filter((d) => d > 50);

test("OV-5: hold ⌥ with a StatusPill selected and hover the next row's pill: a pink line at the real distance; releasing ⌥ clears it", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await selectPill(page);
  await page.keyboard.down("Alt");
  const next = await inApp(page, ".pill", 3);
  await page.mouse.move(center(next.screen).x, center(next.screen).y, { steps: 4 });
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  const line = page.getByTestId("editor-measure-line");
  await expect(line).toHaveCount(1);
  await expect(line).toHaveAttribute("data-side", "bottom");
  const first = await inApp(page, ".pill", 0);
  const real = next.css.y - (first.css.y + first.css.height);
  const text = (await page.getByTestId("editor-measure-label").textContent())!;
  const px = Number(text.split(" · ")[0]);
  expect(Math.abs(px - real), `label "${text}" vs real ${real}`).toBeLessThanOrEqual(1);
  // On screen the line spans the gap between the two pills, one device pixel wide.
  const l = (await line.boundingBox())!;
  expect(Math.abs(l.y - (first.screen.y + first.screen.height))).toBeLessThanOrEqual(1);
  expect(Math.abs(l.y + l.height - next.screen.y)).toBeLessThanOrEqual(1);
  expect(l.width).toBeLessThan(1.5);
  await page.screenshot({ path: test.info().outputPath("measure-gap.png") });
  await page.keyboard.up("Alt");
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
});

test("OV-5: with nothing else hovered, the lines run to the parent's edges in px and token, the same at a second zoom", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await selectPill(page);
  await page.mouse.move(5, 450);
  await page.keyboard.down("Alt");
  await expect.poll(() => page.getByTestId("editor-measure-line").count()).toBeGreaterThan(0);
  const labels = await page.getByTestId("editor-measure-label").allTextContents();
  for (const t of labels) expect(t).toMatch(/^\d+(\.\d+)?( · space-[\w-]+)?$/);
  // The pill sits on the spacing scale in its cell: at least one inset is named with its token, from /api/tokens.
  expect(
    labels.some((t) => t.includes(" · space-")),
    `labels: ${labels.join(", ")}`,
  ).toBe(true);
  await page.screenshot({ path: test.info().outputPath("measure-insets.png") });
  await page.keyboard.up("Alt");
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
  // A second zoom: the same labels, as they are the app's CSS px.
  await page.keyboard.press("Control+=");
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText("100%");
  await page.waitForTimeout(400);
  await page.keyboard.down("Alt");
  await expect.poll(async () => (await page.getByTestId("editor-measure-label").allTextContents()).join("|")).toBe(labels.join("|"));
  await page.screenshot({ path: test.info().outputPath("measure-insets-zoom2.png") });
  await page.keyboard.up("Alt");
});

/** The spread (max − min) of the grey levels of the window's pixels in `r`: a 35% dim leaves about 35% of it. */
async function spread(page: Page, r: Rect): Promise<number> {
  const png = await page.screenshot({ clip: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return hi - lo;
  }, png.toString("base64"));
}

test("OV-10: ↵ enters a StatusPill: purple edge, the frame outside dims to ~35%, chip 'inside', hover stays in; Esc leaves", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await selectPill(page);
  // Another pill, outside the one we enter, to read the hover on; the dim is read on the fourth row's customer cell,
  // which sits wholly in the frame (the Status column runs under the inspector, which is never dimmed). Rows 2 and 3 are
  // under the selection bar, which sits 8 px below the selected pill (V3-03).
  const other = (await inApp(page, ".pill", 3)).screen;
  const cell = "tbody tr:nth-child(4) td:first-child";
  const dimAt = (await inApp(page, cell)).screen;
  const before = await spread(page, dimAt);
  expect(before, "the cell has some contrast to dim").toBeGreaterThan(40);

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill · inside");
  await expect(page.getByTestId("editor-overlay-live")).toHaveText(/Inside StatusPill/);
  near(await rectOf(page, "editor-boundary"), (await inApp(page, ".pill", 0)).screen);
  // The clip is the frame's rect, so the dim never leaves the frame.
  const frame = await page.locator("iframe.ed-app").boundingBox();
  if (!frame) throw new Error("no frame");
  near(await rectOf(page, "editor-boundary-clip"), frame);
  const edge = await page.getByTestId("editor-boundary").evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(edge).toBe("1px");
  // Outside the instance the frame reads at about 35%: its contrast shrinks to about a third (same region: the camera
  // stayed put).
  const now = (await inApp(page, cell)).screen;
  expect(Math.abs(now.x - dimAt.x) + Math.abs(now.y - dimAt.y), "the camera stayed put").toBeLessThan(1);
  const ratio = (await spread(page, now)) / before;
  expect(ratio, `contrast ratio ${ratio}`).toBeGreaterThan(0.25);
  expect(ratio, `contrast ratio ${ratio}`).toBeLessThan(0.45);
  await page.screenshot({ path: test.info().outputPath("boundary-inside.png") });

  // Hover is confined inside: the other pill doesn't outline, and a press there keeps the selection inside.
  await page.mouse.move(center(other).x, center(other).y);
  await page.waitForTimeout(150);
  await expect(page.getByTestId("editor-hover")).toBeHidden();
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill · inside");

  // Esc leaves the boundary only: the selection stays, and the whole frame hovers again.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ StatusPill");
  await expect(page.getByTestId("editor-overlay-live")).toHaveText("Left StatusPill");
  await page.mouse.move(center(other).x, center(other).y + 1);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
});

/** Selects the PageHeader instance by its own padding, left of the title; returns that point once the camera settles. */
async function selectHeader(page: Page) {
  const r = (await inApp(page, ".page-header")).screen;
  await page.mouse.move(r.x + 4, r.y + r.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "PageHeader");
  await page.mouse.down();
  await page.mouse.up();
  // The ring names the selection (a locked one's chip says only "Locked").
  await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "PageHeader");
  // The inspector may ease the camera: wait for the header to stop moving.
  await expect
    .poll(async () => {
      const x = (await inApp(page, ".page-header")).screen.x;
      await page.waitForTimeout(100);
      return Math.abs((await inApp(page, ".page-header")).screen.x - x);
    })
    .toBeLessThan(0.5);
  const r2 = (await inApp(page, ".page-header")).screen;
  return { x: r2.x + 4, y: r2.y + r2.height / 2 };
}

/** ⌘-click (Ctrl) the first table header cell, the deepest element there: literal text, not an instance. */
async function selectTh(page: Page) {
  // A selection at the frame's top (the PageHeader) has its bar below it, on the table's header row: its header lane
  // is never covered (V3-02 T-CV-06). Clear the selection first so the press reaches the cell.
  if (await page.getByTestId("editor-selbar").isVisible()) {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-selbar")).toBeHidden();
  }
  const th = center((await inApp(page, "th")).screen);
  await page.mouse.move(th.x, th.y);
  await page.keyboard.down("Control");
  await page.mouse.move(th.x + 1, th.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("th");
}

test("OV-10: double-click on a selected instance (not its text) enters; ↵ on an element that isn't an instance doesn't", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await selectHeader(page);
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ PageHeader");
  // The empty space above the actions (the row aligns to the bottom of the taller title) is the instance itself, not
  // text and not its gap stripe: a double-click there enters it (on its title it would edit the text, OV-9).
  const [head, actions] = [(await inApp(page, ".page-header")).screen, (await inApp(page, ".page-header__actions")).screen];
  expect(actions.y - head.y, "room above the actions").toBeGreaterThan(6);
  const at = { x: actions.x + actions.width / 2, y: (head.y + actions.y) / 2 };
  await page.mouse.move(at.x, at.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "PageHeader");
  await page.mouse.dblclick(at.x, at.y);
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ PageHeader · inside");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);

  await selectTh(page);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await expect(page.getByTestId("editor-selbar-tag")).not.toHaveText(/inside/);
});

async function controls(page: Page): Promise<string[]> {
  const res = await page.request.get(new URL("/api/controls", baseUrl).toString());
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { locks: string[] }).locks;
}

test("OV-11: L locks the PageHeader from agents: grey chip on selection and hover, the agent is refused; L unlocks", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  expect(await controls(page)).toEqual([]);
  await selectHeader(page);
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ PageHeader");

  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
  await expect(page.getByTestId("editor-lockchip")).toHaveClass(/k-selchip--lock/);
  await expect(page.getByTestId("editor-overlay-live")).toHaveText("PageHeader locked from agents");
  await expect.poll(() => controls(page)).toHaveLength(1);
  const [key] = await controls(page);
  expect(key).toMatch(/\.tsx:\d+$/);
  // The selection box stays blue: a locked element is still yours to edit.
  await expect(page.getByTestId("editor-sel")).not.toHaveClass(/lock/);
  // The editor draws the mark itself; the in-frame overlay draws no second one.
  await expect(page.frameLocator("iframe.ed-app").locator('[data-inspa-overlay="lock-marker"]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("lock-selected.png") });

  // An agent edit on it is refused before the agent runs (core's check, not re-implemented). Posted from the editor's
  // page: the server takes edits only from the Inspa UI's origin.
  const refused = await page.evaluate(async (src) => {
    const res = await fetch("/api/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ selection: { src }, prompt: "make it bold" }),
    });
    return res.text();
  }, `${key}:1`);
  expect(refused).toContain("locked from the agent");

  // Hover on it with something else selected: the grey outline and the lock chip.
  await selectPill(page);
  const head = (await inApp(page, ".page-header")).screen;
  await page.mouse.move(head.x + 4, head.y + head.height / 2);
  await expect(page.getByTestId("editor-hover")).toHaveClass(/k-hover--lock/);
  await expect(page.getByTestId("editor-lockchip-hover")).toBeVisible();
  await expect(page.getByTestId("editor-lockchip-hover")).toHaveText("Locked");
  await page.screenshot({ path: test.info().outputPath("lock-hover.png") });
  // An unlocked element's hover stays blue, with no lock chip.
  const pill = center((await inApp(page, ".pill", 3)).screen);
  await page.mouse.move(pill.x, pill.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await expect(page.getByTestId("editor-hover")).not.toHaveClass(/k-hover--lock/);
  await expect(page.getByTestId("editor-lockchip-hover")).toBeHidden();

  // L again unlocks.
  await selectHeader(page);
  await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("◇ PageHeader");
  await expect(page.getByTestId("editor-overlay-live")).toHaveText("PageHeader unlocked for agents");
  await expect.poll(() => controls(page)).toEqual([]);
});

test("OV-11: the frame menu's Lock from agents locks the frame's root element; the agent is refused; Unlock undoes it", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  expect(await controls(page)).toEqual([]);
  // The frame's root: the first element its page stamps (what `inspa:page-srcs` lists first).
  const root = await page.frameLocator("iframe.ed-app").locator("[data-inspa-src]").first().getAttribute("data-inspa-src");
  expect(root).toMatch(/\.tsx:\d+/);
  const rootKey = root!.split(":").slice(0, 2).join(":");
  const frame = page.locator('[data-frame="s2"]');
  const menuRow = (name: RegExp) => page.getByTestId("editor-frame-menu").getByRole("menuitem", { name });
  const openMenu = async () => {
    await frame.hover();
    await frame.getByTestId("editor-frame-menu-chip").click();
    await expect(page.getByTestId("editor-frame-menu")).toBeVisible();
  };
  try {
    // The page's srcs arrive after it settles; until then the row says there is no page to lock. Retry until it locks.
    await expect(async () => {
      // A lock that landed on an earlier attempt (its announcement was slow) is done: don't toggle it back.
      if ((await controls(page)).includes(rootKey)) return;
      await openMenu();
      await expect(menuRow(/^Lock from agents/)).not.toHaveAttribute("aria-disabled", "true");
      await page.screenshot({ path: test.info().outputPath("frame-lock-menu.png") });
      await menuRow(/^Lock from agents/).click();
      await expect(page.getByTestId("editor-overlay-live")).toHaveText("Invoices locked from agents", { timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
    await expect.poll(() => controls(page)).toEqual([rootKey]);

    // An agent edit on the root is refused before the agent runs (core's check).
    const refused = await page.evaluate(async (src) => {
      const res = await fetch("/api/edit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ selection: { src }, prompt: "make it bold" }),
      });
      return res.text();
    }, root!);
    expect(refused).toContain("locked from the agent");

    // The menu now offers the way back, and it unlocks.
    await openMenu();
    await expect(menuRow(/^Unlock from agents/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("frame-unlock-menu.png") });
    await menuRow(/^Unlock from agents/).click();
    await expect(page.getByTestId("editor-overlay-live")).toHaveText("Invoices unlocked for agents");
    await expect.poll(() => controls(page)).toEqual([]);
  } finally {
    // Leave no lock behind for the other cases in this worker.
    await page.evaluate(() => fetch("/api/controls", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locks: [] }) }));
  }
});

test("OV-11: a locked element is still yours: its text is edited by hand", async ({ page }) => {
  await open(page);
  await zoomTo(page, 0.75);
  await selectTh(page);
  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
  await expect.poll(() => controls(page)).toHaveLength(1);

  const src = await page.frameLocator("iframe.ed-app").locator("th").first().getAttribute("data-inspa-src");
  expect(src).toBeTruthy();
  const file = join(app, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(file, "utf8");
  const edit = (text: string, was: string) =>
    page.evaluate(
      async (b) => {
        const r = await fetch("/api/text-edit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ src: b.src, text: b.text, expect: b.was }),
        });
        return { status: r.status, body: await r.text() };
      },
      { src: src!, text, was },
    );
  const res = await edit("Client", "Customer");
  expect(res.body, "a hand edit is never refused for the lock").not.toMatch(/lock/i);
  expect(res.status).toBe(200);
  await expect.poll(() => readFileSync(file, "utf8")).toContain(">Client</th>");

  // Put the copy back for the other tests, and unlock.
  expect((await edit("Customer", "Client")).status).toBe(200);
  await expect.poll(() => readFileSync(file, "utf8")).toBe(before);
  await page.keyboard.press("l");
  await expect.poll(() => controls(page)).toEqual([]);
});
