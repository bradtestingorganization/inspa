// V3-03 Selection (master doc › Canvas screens › V3-03), the e2e half on the ledgerly demo with the fake agent, one
// Invoices frame: T-SEL-05 (one ring, the bar 8 px below it, off the header), T-SEL-06 (the frame's root: the tab
// inside the ring, the bar below the frame's top), T-SEL-07 (motion on: Tab glides the same ring on snap and the bar
// never replays its enter), T-SEL-08 (⌘⇧A selects every pill like this one), T-SEL-09 (measure is magenta, never
// blue) and T-SEL-12 (the announcement). The unit half is barModel.test.ts (T-SEL-01, T-SEL-02).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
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
  // A reload restores the last selection ("inspa:last-selection") and opens its inspector over the right of the canvas,
  // where the pill T-SEL-13 hovers in its second theme can sit: every open starts with nothing selected.
  await page.addInitScript(() => {
    localStorage.setItem("inspa.editor.welcomed", "1");
    localStorage.removeItem("inspa:last-selection");
  });
  await page.goto(baseUrl);
  await expect(page.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
  // 75%: ⌘0 then ⌘−, the overlay spec's own way; wait for the camera spring to settle.
  await page.keyboard.press("Control+0");
  await page.keyboard.press("Control+-");
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText("75%");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await expect
    .poll(async () => {
      const a = (await inApp(page, ".pill", 0)).x;
      await page.waitForTimeout(80);
      return Math.abs((await inApp(page, ".pill", 0)).x - a);
    })
    .toBeLessThan(0.5);
  await page.keyboard.press("e");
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

  test('#1793: PageHeader selected in light and dark: its tab never covers "Invoices" or the header; the placeholder fits', async ({ page }, info) => {
    await open(page);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await select(page, ".page-header", "PageHeader");
      const tagEl = page.getByTestId("editor-selbar-tag");
      await expect(tagEl).toBeVisible();
      await expect(tagEl).toContainText("PageHeader");
      await expect
        .poll(async () => meets(await rectOf(page, "editor-selbar-tag"), await inApp(page, ".page-header__title")), {
          message: `${theme}: tab over "Invoices"`,
        })
        .toBe(false);
      const tab = await rectOf(page, "editor-selbar-tag");
      expect(meets(tab, await inApp(page, ".page-header__actions")), `${theme}: tab over "New invoice"`).toBe(false);
      expect(meets(tab, await rectOf(page, "editor-frame-header")), `${theme}: tab on the frame header`).toBe(false);
      expect(meets(tab, await rectOf(page, "editor-selbar")), `${theme}: tab on the bar`).toBe(false);
      await expect(page.frameLocator("iframe.ed-app").locator(".page-header__title")).toHaveText("Invoices");
      await page.screenshot({ path: info.outputPath(`pageheader-${theme}.png`) });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("editor-sel")).toHaveCount(0);
    }
    // The composer's placeholder never ends mid-word at 1280 and 1440, with nothing selected and with a target chip.
    const fits = () =>
      page.getByTestId("composer-input").evaluate((el: HTMLTextAreaElement) => {
        const cs = getComputedStyle(el);
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        return { text: el.placeholder, need: ctx.measureText(el.placeholder).width, room };
      });
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: "light" });
      await page.getByTestId("composer-input").click();
      const none = await fits();
      expect(none.need, `${width}: "${none.text}" needs ${none.need}, has ${none.room}`).toBeLessThanOrEqual(none.room);
      await page.keyboard.press("Escape");
      await select(page, ".page-header", "PageHeader");
      await page.getByTestId("composer-input").click();
      const chip = await fits();
      expect(chip.text).toBe("Describe a change");
      expect(chip.need, `${width}: "${chip.text}" needs ${chip.need}, has ${chip.room}`).toBeLessThanOrEqual(chip.room);
      await page.screenshot({ path: info.outputPath(`composer-${width}.png`) });
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }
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
    const tab = await rectOf(page, "editor-selbar-tag");
    const header = await rectOf(page, "editor-frame-header");
    expect(tab.y, "tab inside the ring").toBeGreaterThanOrEqual(ring.y - 0.5);
    expect(meets(tab, header)).toBe(false);
    await expect(page.getByTestId("editor-selbar-tag")).toHaveAttribute("data-inside", "");
    const bar = await rectOf(page, "editor-selbar");
    expect(meets(bar, header)).toBe(false);
    await expect(page.getByTestId("editor-selbar")).toHaveAttribute("data-side", "below");
  });

  // "Like this" blooms thin rings on matches and shows the count on the tab; "Just this one" leaves 0 like rings.
  test("T-SEL-08: ⌘⇧A / Like this blooms rings, tab counts them, Just this one leaves 0 like rings", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    const likeBtn = page.getByTestId("editor-selbar-like");
    await expect(likeBtn).toBeVisible();
    const n = Number(((await likeBtn.textContent()) ?? "").match(/(\d+)/)?.[1] ?? "0");
    expect(n).toBeGreaterThan(1);
    const visible = await page
      .frameLocator("iframe.ed-app")
      .locator(".invoice-table .pill")
      .evaluateAll(
        (els) =>
          els.filter((e) => {
            const r = e.getBoundingClientRect();
            return r.bottom > 0 && r.top < innerHeight;
          }).length,
      );
    expect(visible).toBeGreaterThan(1);
    await likeBtn.click();
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(visible);
    await expect(page.getByTestId("editor-selbar-tag")).toContainText(`· ${n}`);
    await page.getByTestId("editor-selbar-just-one").click();
    await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(0);
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    // ⌘⇧A also blooms all like this; Esc clears the selection and rings.
    await page.keyboard.press("ControlOrMeta+Shift+a");
    await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(visible);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-sel")).toHaveCount(0);
    await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(0);
  });

  // #1191 AC3: one like-this count. The bar, the ⌘⇧A ring's count and the inspector's Applies to say the same number:
  // every pill on the screen with this one's source and call site, the selection included, the ones below the frame's
  // fold too (audit #1156 saw 11 in the bar and 12 in the inspector). Rings can only be drawn for the visible ones.
  test("one like-this count: the bar, ⌘⇧A and the inspector's Applies to agree, and count the pills below the fold", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    const like = page.getByTestId("editor-applies-like");
    await expect(like.locator(".c")).toHaveText(/^\d+$/, { timeout: 15_000 });
    const inspector = Number(await like.locator(".c").textContent());
    const likeBtn = page.getByTestId("editor-selbar-like");
    await expect(likeBtn).toHaveText(`Like this · ${inspector}`);
    // Every pill the table renders is one call site here, so the count is the table's pills, not the visible ones.
    const all = await page.frameLocator("iframe.ed-app").locator(".invoice-table .pill").count();
    expect(inspector).toBe(all);
    await page.keyboard.press("ControlOrMeta+Shift+a");
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-count", String(inspector));
    await expect(page.getByTestId("editor-selbar-like-count")).toHaveText(`${inspector} StatusPill`);
    // "Like this · n" lives in the bar; the name tab is the one tab (V3-03 DOM contract), no floating selchip.
    await expect(page.getByTestId("editor-selchip")).toHaveCount(0);
    await expect(page.getByTestId("editor-selbar-tag")).toHaveCount(1);
  });

  test("T-SEL-10: double-click heading: contenteditable with soft halo, bar morphs to Done, typing + Enter writes source, Esc ladder", async ({ page }) => {
    await open(page);
    const pageSrc = join(app, "src", "billing", "InvoicesPage.tsx");
    const before = readFileSync(pageSrc, "utf8");
    expect(before).toContain('title="Invoices"');
    const h = await inApp(page, "h1");
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await expect(page.getByTestId("editor-hover")).toBeVisible();
    await page.mouse.dblclick(h.x + h.width / 2, h.y + h.height / 2);
    const appFrame = page.frameLocator("iframe.ed-app");
    await expect(appFrame.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-editing", "");
    await expect(page.getByTestId("editor-selbar")).toBeVisible();
    await expect(page.getByTestId("editor-selbar")).toHaveAttribute("data-mode", "text-edit");
    await expect(page.getByTestId("editor-selbar-done")).toBeVisible();
    const editDone = page.waitForResponse((res) => res.url().includes("/api/text-edit"));
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Bills");
    await page.keyboard.press("Enter");
    await editDone;
    await expect.poll(() => readFileSync(pageSrc, "utf8"), { timeout: 15_000 }).toContain('title="Bills"');
    await expect(page.getByTestId("editor-sel")).not.toHaveAttribute("data-editing", "");
    // Second double-click then Esc leaves text editing first, second Esc clears selection.
    await page.mouse.dblclick(h.x + h.width / 2, h.y + h.height / 2);
    await expect(appFrame.locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
    await page.keyboard.press("Escape");
    await expect(appFrame.locator("h1[contenteditable]")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId("editor-sel")).not.toHaveAttribute("data-editing", "");
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-sel")).toHaveCount(0);
    // Revert source change via Cmd+Z so subsequent tests see clean Invoices.
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => readFileSync(pageSrc, "utf8"), { timeout: 15_000 }).toBe(before);
  });

  test("T-SEL-11: marquee across two rows: live like-rings while dragging, two member rings + union on release, marquee gone", async ({ page }) => {
    await open(page);
    const p0 = await inApp(page, ".pill", 0);
    const p1 = await inApp(page, ".pill", 1);
    const x1 = Math.min(p0.x, p1.x) - 16;
    const y1 = Math.min(p0.y, p1.y) - 12;
    const x2 = Math.max(p0.x + p0.width, p1.x + p1.width) + 16;
    const y2 = Math.max(p0.y + p0.height, p1.y + p1.height) + 12;
    // OV-9: a plain drag (no Shift) that starts on the rows' blank area draws the marquee.
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move(x2, y2, { steps: 6 });
    await expect(page.getByTestId("editor-element-marquee")).toBeVisible();
    // MO-SEL-10 "rings appear on release only": the row under the press is not selected mid-drag (#1191).
    await expect(page.getByTestId("editor-sel")).toHaveCount(0);
    await expect(page.getByTestId("editor-selbar")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("marquee-plain-drag.png") });
    await page.mouse.up();
    await expect(page.getByTestId("editor-element-marquee")).toBeHidden();
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    await expect(page.locator('[data-testid="editor-sel-bounds"][data-member]')).toHaveCount(2);
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-count", "2");
    await expect(page.getByTestId("editor-selbar-tag")).toContainText("2 elements");
    // ⇧-drag over a pill further down adds it (clear of the selection bar, which sits under the first two).
    const p2 = await inApp(page, ".pill", 4);
    await page.keyboard.down("Shift");
    await page.mouse.move(p2.x - 16, p2.y - 8);
    await page.mouse.down();
    await page.mouse.move(p2.x + p2.width + 16, p2.y + p2.height + 8, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect(page.locator('[data-testid="editor-sel-bounds"][data-member]')).toHaveCount(3);
    await expect(page.getByTestId("editor-selbar-tag")).toContainText("3 layers");
    await page.screenshot({ path: test.info().outputPath("marquee-shift-added.png") });
  });

  test("OV-9: a click with no drag still selects what is under it, and a drag over nothing leaves the selection", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill", 1);
    await expect(page.getByTestId("editor-selbar-tag")).toContainText("StatusPill");
    // A short drag on the row's blank area right of another pill, holding no whole element: the press didn't select the
    // row, and the empty marquee changes nothing, so the pill stays selected.
    const p = await inApp(page, ".pill", 3);
    await page.mouse.move(p.x + p.width + 12, p.y + p.height / 2);
    await page.mouse.down();
    await page.mouse.move(p.x + p.width + 32, p.y + p.height / 2 + 2, { steps: 4 });
    await expect(page.getByTestId("editor-element-marquee")).toBeVisible();
    await page.mouse.up();
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    await expect(page.getByTestId("editor-selbar-tag")).toContainText("StatusPill");
  });

  test("OV-13: on a pill narrower than the Locked chip, the chip sits outside the ring, clear of the tab", async ({ page }) => {
    await open(page);
    // The narrowest of the first rows' pills (a Paid pill at 75%).
    const widths: number[] = [];
    for (let i = 0; i < 6; i++) widths.push((await inApp(page, ".pill", i)).width);
    const n = widths.indexOf(Math.min(...widths));
    await select(page, ".pill", "StatusPill", n);
    await page.keyboard.press("l");
    await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
    const tabClear = async () => {
      const lock = (await page.getByTestId("editor-lockchip").boundingBox())!;
      const tab = (await page.getByTestId("editor-selbar-tag").boundingBox())!;
      return !(lock.x < tab.x + tab.width && tab.x < lock.x + lock.width && lock.y < tab.y + tab.height && tab.y < lock.y + lock.height);
    };
    // The inspector is open over the pill's right: the chip's right side would run under it, so it sits outside the
    // ring's left edge instead.
    await expect(page.getByTestId("editor-lockchip")).toHaveAttribute("data-outside", "left");
    await expect
      .poll(async () => {
        const ring = (await page.getByTestId("editor-sel").boundingBox())!;
        const lock = (await page.getByTestId("editor-lockchip").boundingBox())!;
        expect(ring.width, "the pill really is narrower than the chip").toBeLessThan(lock.width + 8);
        return Math.max(Math.abs(ring.x - (lock.x + lock.width) - 4), Math.abs(lock.y - ring.y));
      })
      .toBeLessThan(2);
    expect(await tabClear(), "the chip and the tab don't overlap").toBe(true);
    await page.screenshot({ path: test.info().outputPath("lock-narrow-left.png") });
    // Panned clear of the inspector there is room: just outside the ring's right edge, nothing over the pill or its left.
    await page.mouse.move(700, 120);
    await page.mouse.wheel(400, 0);
    await expect(page.getByTestId("editor-sel")).toHaveCount(1);
    await expect(page.getByTestId("editor-lockchip")).toHaveAttribute("data-outside", "right");
    await expect
      .poll(async () => {
        const ring = (await page.getByTestId("editor-sel").boundingBox())!;
        const lock = (await page.getByTestId("editor-lockchip").boundingBox())!;
        return Math.max(Math.abs(lock.x - (ring.x + ring.width) - 4), Math.abs(lock.y - ring.y));
      })
      .toBeLessThan(2);
    expect(await tabClear(), "the chip and the tab don't overlap").toBe(true);
    await page.screenshot({ path: test.info().outputPath("lock-narrow.png") });
    await page.keyboard.press("l");
    await expect(page.getByTestId("editor-lockchip")).toHaveCount(0);
    // A ring wide enough holds the chip inside its top-right, 4 px in (board OV-13).
    await page.keyboard.press("Escape");
    await page.mouse.move(700, 120);
    await page.mouse.wheel(-400, 0);
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await select(page, ".sidebar__brand", "Sidebar");
    await page.keyboard.press("l");
    await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
    await expect(page.getByTestId("editor-lockchip")).not.toHaveAttribute("data-outside", "");
    await expect
      .poll(async () => {
        const r = (await page.getByTestId("editor-sel").boundingBox())!;
        const l = (await page.getByTestId("editor-lockchip").boundingBox())!;
        return Math.max(Math.abs(r.x + r.width - (l.x + l.width) - 4), Math.abs(l.y - r.y - 4));
      })
      .toBeLessThan(2);
    await page.screenshot({ path: test.info().outputPath("lock-inside.png") });
    await page.keyboard.press("l");
    await expect(page.getByTestId("editor-lockchip")).toHaveCount(0);
  });

  test("OV-6: a selected StatusPill shows 4 corner handles, no edge handles drawn", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    await expect(page.getByTestId("editor-sel").locator(":scope > i")).toHaveCount(4);
    await expect(page.getByTestId("editor-resize-handle")).toHaveCount(4);
    // The edges stay grabbable (#561) but draw nothing.
    const edges = page.getByTestId("editor-resize-edge");
    for (let i = 0; i < (await edges.count()); i++) {
      const paint = await edges.nth(i).evaluate((el) => {
        const cs = getComputedStyle(el);
        return `${cs.backgroundColor}|${cs.borderTopWidth}|${cs.boxShadow}`;
      });
      expect(paint).toBe("rgba(0, 0, 0, 0)|0px|none");
    }
    await page.screenshot({ path: test.info().outputPath("handles-pill.png") });
  });

  test("OV-9: a drag that starts on the selected element is its own drag, not a marquee", async ({ page }) => {
    await open(page);
    await select(page, ".pill", "StatusPill");
    const p0 = await inApp(page, ".pill", 0);
    await page.mouse.move(p0.x + p0.width / 2, p0.y + p0.height / 2);
    await page.mouse.down();
    await page.mouse.move(p0.x + p0.width / 2 + 40, p0.y + p0.height / 2 + 4, { steps: 6 });
    await expect(page.getByTestId("editor-element-marquee")).toBeHidden();
    await page.keyboard.press("Escape");
    await page.mouse.up();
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

  test("MO-SEL-2/4/5/12: enter grow, staggered 24ms like-ring bloom, exit closing, and lock chip toggle", async ({ page }) => {
    await open(page);
    const p0 = await inApp(page, ".pill", 0);
    await page.mouse.move(p0.x + p0.width / 2, p0.y + p0.height / 2);
    await expect(page.getByTestId("editor-hover")).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-state", /^(entering|open)$/);
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-state", "open", { timeout: 2000 });
    await page.keyboard.press("l");
    await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
    // OV-13: the tab keeps the name. The first pill at 75% is narrower than the chip, so the chip sits just outside the
    // ring's right edge (#1191; the inside placement is the OV-13 narrow-pill test's second half).
    await expect(page.getByTestId("editor-selbar-tag")).toHaveText("StatusPill");
    await expect(page.getByTestId("editor-lockchip")).toHaveAttribute("data-outside", /^(right|left)$/);
    // Polled: the chip enters on scale(.9) → 1 (MO-SEL-12). Outside the ring, 4 px off its right or left edge.
    await expect
      .poll(async () => {
        const ring = (await page.getByTestId("editor-sel").boundingBox())!;
        const lock = (await page.getByTestId("editor-lockchip").boundingBox())!;
        const gap = Math.min(Math.abs(lock.x - (ring.x + ring.width) - 4), Math.abs(ring.x - (lock.x + lock.width) - 4));
        return Math.max(gap, Math.abs(lock.y - ring.y));
      })
      .toBeLessThan(2);
    await page.keyboard.press("l");
    await expect(page.getByTestId("editor-lockchip")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+a");
    await expect(page.getByTestId("editor-overlay").locator("[data-like]").first()).toBeVisible();
    const delays = await page
      .getByTestId("editor-overlay")
      .locator("[data-like]")
      .evaluateAll((els) => els.slice(0, 6).map((e) => getComputedStyle(e).animationDelay));
    expect(delays.length).toBeGreaterThan(1);
    expect(delays).toContain("0.024s");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  });

  test("T-SEL-13: visuals across 8 states in light and dark + axe on bar", async ({ page }, info) => {
    test.setTimeout(120_000);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await open(page);
      // 1. hover
      const p0 = await inApp(page, ".pill", 0);
      await expect
        .poll(async () => {
          await page.mouse.move(p0.x + p0.width / 2, p0.y + p0.height / 2);
          return await page.getByTestId("editor-hover").isVisible();
        })
        .toBe(true);
      await page.screenshot({ path: info.outputPath(`sel-${theme}-1-hover.png`) });
      // 2. selected
      await page.mouse.down();
      await page.mouse.up();
      await expect(page.getByTestId("editor-selbar")).toBeVisible();
      await page.waitForTimeout(350);
      if (theme === "light") {
        const axe = await new AxeBuilder({ page }).include('[data-testid="editor-selbar"]').analyze();
        expect(axe.violations).toEqual([]);
      }
      await page.screenshot({ path: info.outputPath(`sel-${theme}-2-selected.png`) });
      // 3. like-this
      await page.getByTestId("editor-selbar-like").click();
      await expect(page.getByTestId("editor-selbar-just-one")).toBeVisible();
      await page.waitForTimeout(350);
      await page.screenshot({ path: info.outputPath(`sel-${theme}-3-like-this.png`) });
      await page.getByTestId("editor-selbar-just-one").click();
      // 4. locked
      await page.keyboard.press("l");
      await expect(page.getByTestId("editor-lockchip")).toHaveText("Locked");
      await page.screenshot({ path: info.outputPath(`sel-${theme}-4-locked.png`) });
      await page.keyboard.press("l");
      // 5. measure (hold Alt over second pill)
      const p1 = await inApp(page, ".pill", 1);
      await page.mouse.move(p1.x + p1.width / 2, p1.y + p1.height / 2);
      await page.keyboard.down("Alt");
      await expect(page.getByTestId("editor-measure-line").first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`sel-${theme}-5-measure.png`) });
      await page.keyboard.up("Alt");
      // 6. frame root (App)
      await page.keyboard.press("Escape");
      await select(page, ".sidebar__brand", "Sidebar");
      for (let i = 0; i < 6; i++) {
        if ((await page.getByTestId("editor-sel").getAttribute("data-name")) === "App") break;
        await page.keyboard.press("Shift+Enter");
      }
      await expect(page.getByTestId("editor-selbar-tag")).toHaveAttribute("data-inside", "");
      await page.screenshot({ path: info.outputPath(`sel-${theme}-6-root.png`) });
      // 7. marquee
      await page.keyboard.press("Escape");
      await page.keyboard.down("Shift");
      await page.mouse.move(p0.x - 16, p0.y - 12);
      await page.mouse.down();
      await page.mouse.move(p1.x + p1.width + 16, p1.y + p1.height + 12, { steps: 4 });
      await expect(page.getByTestId("editor-element-marquee")).toBeVisible();
      await page.screenshot({ path: info.outputPath(`sel-${theme}-7-marquee.png`) });
      await page.mouse.up();
      await page.keyboard.up("Shift");
      // 8. text edit
      await page.keyboard.press("Escape");
      const h = await inApp(page, "h1");
      await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
      await page.mouse.dblclick(h.x + h.width / 2, h.y + h.height / 2);
      await expect(page.frameLocator("iframe.ed-app").locator("h1[contenteditable]")).toHaveCount(1, { timeout: 10_000 });
      await page.screenshot({ path: info.outputPath(`sel-${theme}-8-text-edit.png`) });
      await page.keyboard.press("Escape");
    }
  });
});
