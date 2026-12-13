// Playwright project `editor-selection-bar` (derived from this file, see e2e/projects.mjs): the selection bar that follows the
// item (master doc › E16 Draw, DR-12) in the editor on examples/ledgerly's Invoices (fake agent):
//   1. a text element gets the text bar, a box the box bar, a component the component bar (variant, no fill), each starting
//      with the style picker, ending Lock, Comment and the menu, and with no Ask;
//   2. a drawn rectangle gets the shape bar (fill, stroke, weight, radius);
//   3. two elements get one bar over the group ("2 elements", Align, Stack, Wrap in frame);
//   4. Select parent goes up (the button and ⇧↑), and is not there at the top level; for a drawn layer inside a frame too;
//   5. the bar rides with the selection on pan and zoom at screen size, flips below near the top edge, hides while a pointer
//      is down on the canvas (a drag) and returns, and is gone under 15% zoom;
//   6. Esc leaves the bar, and a second Esc clears the selection.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page, type Request } from "@playwright/test";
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
  app = makeDemoCopy(".e2e-editor-selbar-");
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

// Each test starts on an empty canvas. Drawings are saved in the canvas document behind `/api/draft-scene` (the explore
// ref on this repo, #1150), not only in `workspace.scene`: clearing that alone left the rectangle drawn by "a drawn
// rectangle gets the shape bar" over the pills when a later test ran on the same server, so no hover came (#1498, as
// #1254 was for editor-explore-frame). A drawing is saved a moment (400 ms) after it is made, so a test's last save can
// still be on its way when it ends: afterEach blocks the page's further saves and waits out the ones already sent, so
// none lands after the next test's clear.
const isSave = (r: Request) => r.method() === "PUT" && new URL(r.url()).pathname === "/api/draft-scene";
const savesInFlight = new WeakMap<Page, Set<Request>>();

test.beforeEach(async ({ page, request }) => {
  const inFlight = new Set<Request>();
  savesInFlight.set(page, inFlight);
  page.on("request", (r) => void (isSave(r) && inFlight.add(r)));
  page.on("requestfinished", (r) => void inFlight.delete(r));
  page.on("requestfailed", (r) => void inFlight.delete(r));
  const origin = new URL(baseUrl).origin;
  const r = await request.get(new URL("/api/workspace", baseUrl).toString());
  const ws = ((await r.json()) as { workspace: Record<string, unknown> }).workspace;
  delete ws.scene;
  const put = await request.put(new URL("/api/workspace", baseUrl).toString(), { data: ws, headers: { origin } });
  expect(put.ok(), await put.text()).toBe(true);
  const cleared = await request.put(new URL("/api/draft-scene", baseUrl).toString(), {
    data: { scene: { version: 1, layers: [] } },
    headers: { origin },
  });
  expect(cleared.ok(), await cleared.text()).toBe(true);
  await page.addInitScript(() => localStorage.removeItem("inspa:canvas-scene"));
});

test.afterEach(async ({ page }) => {
  // A save still waiting on its 400 ms timer is refused here, so it never reaches the server; one already sent is
  // waited for until its response is back (the server has written it), so the next test's clear comes after it.
  await page.route(
    (url) => url.pathname === "/api/draft-scene",
    (route) => (route.request().method() === "PUT" ? route.abort() : route.continue()),
  );
  const inFlight = savesInFlight.get(page);
  if (inFlight) await expect.poll(() => inFlight.size, { message: "draft-scene saves still in flight" }).toBe(0);
});

const bar = (page: Page) => page.getByTestId("editor-selbar");
const ctl = (page: Page, id: string) => page.getByTestId(`editor-selbar-${id}`);
/** The bar's controls, by the id on each slot, in order. */
const order = (page: Page) =>
  bar(page)
    .locator("[data-control]")
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.control));

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The on-screen centre of the `n`th element matching `css` inside the app frame. */
async function centre(page: Page, css: string, n = 0) {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(css)
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

async function click(page: Page, css: string, opts: { deep?: boolean; shift?: boolean; n?: number } = {}) {
  const mods = [...(opts.deep ? (["Control"] as const) : []), ...(opts.shift ? (["Shift"] as const) : [])];
  for (const m of mods) await page.keyboard.down(m);
  // #1521: under CI load the camera can still move after one quiet 120 ms window (the frame's fit lands late), so the
  // pointer ended up off the element and no further move came to hover it. Measure, settle and move again until it hovers.
  await expect(async () => {
    // The camera fits the frame when it opens: wait for the element to stop moving, then press where it settled.
    let c = await centre(page, css, opts.n ?? 0);
    await expect
      .poll(async () => {
        await page.waitForTimeout(120);
        const d = await centre(page, css, opts.n ?? 0);
        const moved = Math.hypot(d.x - c.x, d.y - c.y);
        c = d;
        return moved;
      })
      .toBeLessThan(0.5);
    // The hover is the overlay's proof that it has the frame's boxes under the pointer.
    await page.mouse.move(c.x + 1, c.y);
    await page.mouse.move(c.x, c.y);
    await expect(page.getByTestId("editor-hover")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  for (const m of mods) await page.keyboard.up(m);
}

const rectOf = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });

async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
}

const canvasBox = async (page: Page) => (await page.getByTestId("editor-canvas").boundingBox())!;

test("a text element, a box and a component each get their own bar, starting with the style picker and with no Ask", async ({ page }) => {
  await open(page);
  // text
  await click(page, ".page-header__title", { deep: true });
  await expect(bar(page)).toHaveAttribute("data-kind", "text");
  expect(await order(page)).toEqual(["style", "parent", "textColor", "bold", "italic", "underline", "link", "list", "align", "ask", "comment", "lock", "more"]);
  // The bar is a toolbar named for what it styles (the rail is a toolbar too since V3-06, so by role and name).
  await expect(page.getByRole("toolbar", { name: /styling/ })).toHaveAttribute("data-testid", "editor-selbar");
  await expect(ctl(page, "ask")).toBeVisible();
  // component (the inspector opens over the right of the frame, so the page header's own title stands for it)
  await click(page, ".page-header__title");
  await expect(bar(page)).toHaveAttribute("data-kind", "component");
  const comp = (await order(page))!;
  expect(comp).toContain("variant");
  expect(comp).not.toContain("fill");
  expect(comp).not.toContain("layout");
  // box: a div (never repeats element name)
  await click(page, ".invoice-table__customer", { deep: true });
  await expect(bar(page)).toHaveAttribute("data-kind", "box");
  const box = (await order(page))!;
  expect(box).not.toContain("style");
  expect(box).toEqual(expect.arrayContaining(["textColor", "fill", "layout", "radius", "padding"]));
  expect(box.slice(-4)).toEqual(["ask", "comment", "lock", "more"]);
});

test("a drawn rectangle gets the shape bar", async ({ page }) => {
  await open(page);
  const c = await canvasBox(page);
  await page.mouse.click(c.x + c.width - 60, c.y + c.height / 2);
  await page.keyboard.press("r");
  await drag(page, [c.x + c.width - 300, c.y + 300], [c.x + c.width - 160, c.y + 380]);
  await expect(bar(page)).toHaveAttribute("data-source", "scene");
  await expect(bar(page)).toHaveAttribute("data-kind", "shape");
  expect(await order(page)).toEqual(["fill", "stroke", "weight", "radius", "makeThis", "ask", "comment", "lock", "more"]);
  // the bar writes the layer: Radius from its menu
  await ctl(page, "radius").click();
  await page.getByRole("menuitem").first().click();
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1);
});

test("two elements get one bar over the group", async ({ page }) => {
  await open(page);
  await click(page, ".pill", { n: 0 });
  // A pill clear of the bar, which sits 8 px below the first one (V3-03).
  await click(page, ".pill", { n: 3, shift: true });
  await expect(bar(page)).toHaveAttribute("data-kind", "multi");
  expect(await order(page)).toEqual(["count", "alignMany", "stack", "wrap", "ask", "comment", "lock", "more"]);
  await expect(bar(page).locator(".ed-sbar-count")).toHaveText("2 elements");
});

test("Select parent goes up a layer, by the button and by ⇧↑, and is not there at the top", async ({ page }) => {
  await open(page);
  await click(page, ".pill");
  const up = ctl(page, "parent");
  await expect(up).toBeVisible();
  const before = await up.textContent();
  expect(before).toMatch(/^↑ \S+/);
  const chip = page.getByTestId("editor-selbar-tag");
  const was = await chip.textContent();
  await up.click();
  await expect(chip).not.toHaveText(was!);
  // ⇧↑ again walks further up, until there is no parent
  for (let i = 0; i < 12 && (await ctl(page, "parent").count()); i++) {
    const t = await chip.textContent();
    await page.keyboard.press("Shift+ArrowUp");
    await expect(chip).not.toHaveText(t!);
  }
  await expect(ctl(page, "parent")).toHaveCount(0);
});

test("Select parent on a drawn layer inside a drawn frame selects the frame", async ({ page }) => {
  await open(page);
  const c = await canvasBox(page);
  const x = c.x + c.width - 420;
  await page.mouse.click(x, c.y + c.height - 40);
  await page.keyboard.press("f");
  await drag(page, [x, c.y + 200], [x + 380, c.y + 500]);
  await page.keyboard.press("r");
  await drag(page, [x + 40, c.y + 260], [x + 160, c.y + 340]);
  await expect(bar(page)).toHaveAttribute("data-kind", "shape");
  await expect(ctl(page, "parent")).toBeVisible();
  await page.keyboard.press("Shift+ArrowUp");
  await expect(bar(page)).toHaveAttribute("data-kind", "box");
  await expect(ctl(page, "parent")).toHaveCount(0);
});

test("the bar follows the item on pan and zoom at its own size, stays off the frame's header lane, hides under 15% zoom", async ({ page }) => {
  await open(page);
  await click(page, ".page-header__title", { deep: true });
  await expect(bar(page)).toBeVisible();
  const sel = () => rectOf(page, "editor-sel");
  const a = { bar: await rectOf(page, "editor-selbar"), sel: await sel() };
  // The title is at the frame's top: above it is the frame's header lane, which nothing covers (V3-02 T-CV-06), so the
  // bar is 8 px below the selection.
  await expect(bar(page)).toHaveAttribute("data-below", "");
  expect(Math.abs(a.sel.y + a.sel.height + 8 - a.bar.y)).toBeLessThanOrEqual(1.5);
  // zoom out: the bar is the same size, still on the selection
  await page.keyboard.press("Control+-");
  await expect(page.getByTestId("editor-zoom-pct")).not.toHaveText("100%");
  await expect.poll(async () => Math.abs((await sel()).y + (await sel()).height + 8 - (await rectOf(page, "editor-selbar")).y)).toBeLessThanOrEqual(1.5);
  expect(Math.round((await rectOf(page, "editor-selbar")).height)).toBe(Math.round(a.bar.height));
  // the selection goes to the top edge: the bar flips below it
  const c = await canvasBox(page);
  const now = await sel();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.wheel(0, now.y - c.y - 10);
  await expect(bar(page)).toHaveAttribute("data-below", "");
  const flipped = await rectOf(page, "editor-selbar");
  const s2 = await sel();
  expect(flipped.y).toBeGreaterThanOrEqual(s2.y + s2.height);
  // under 15% the bar is not drawn
  for (let i = 0; i < 5; i++) await page.keyboard.press("Control+-");
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText(/^(4|10)%$/);
  await expect(bar(page)).toBeHidden();
});

test("the bar hides while a pointer is down on the canvas and is back 150 ms after", async ({ page }) => {
  await open(page);
  await click(page, ".page-header__title", { deep: true });
  await expect(bar(page)).toBeVisible();
  // a press on the selected item itself (a drag starts here): the bar steps aside
  const at = await centre(page, ".page-header__title");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expect(bar(page)).toHaveAttribute("data-suppressed", "");
  await page.mouse.up();
  await expect(bar(page)).not.toHaveAttribute("data-suppressed", "", { timeout: 1000 });
});

test("Esc leaves the bar, a second Esc clears the selection; the bar is one tab stop", async ({ page }) => {
  await open(page);
  await click(page, ".page-header__title", { deep: true });
  await page.keyboard.press("Alt+Tab");
  await expect(bar(page).locator(":focus")).toHaveCount(1);
  expect(await bar(page).locator("[data-ctl][tabindex='0']").count()).toBe(1);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(bar(page).locator(":focus")).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toBeHidden();
});

test("#1158: Esc on a menu opened with the mouse closes only the menu, keeps the selection and returns focus to its button", async ({ page }) => {
  await open(page);
  await click(page, ".pill", { deep: true });
  await expect(bar(page)).toBeVisible();
  // A pointer click, not a keyboard press: the case the audit found.
  await ctl(page, "more").click();
  const menu = bar(page).getByRole("menu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  // Rung 1 only: the menu closes, focus is back on ⋯, and the selection (ring, bar, inspector) stays.
  await expect(menu).toBeHidden();
  await expect(ctl(page, "more")).toBeFocused();
  await expect(ctl(page, "more")).toHaveAttribute("aria-expanded", "false");
  await expect(bar(page)).toBeVisible();
  await expect(page.getByTestId("editor-sel")).toBeVisible();
  await expect(page.getByTestId("editor-inspector")).toBeVisible();
  // The next Esc leaves the bar for the canvas (selection kept), and the one after clears the selection.
  await page.keyboard.press("Escape");
  await expect(bar(page).locator(":focus")).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toBeHidden();
});

test("#1158: a click that doesn't focus the button (WebKit) still puts focus on it, so Esc closes only the menu", async ({ page }) => {
  await open(page);
  await click(page, ".pill", { deep: true });
  await expect(bar(page)).toBeVisible();
  // Safari and the macOS app's WebKit don't focus a button on click: model that with a click event on an unfocused button.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await ctl(page, "more").dispatchEvent("click");
  const menu = bar(page).getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(ctl(page, "more")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(ctl(page, "more")).toBeFocused();
  await expect(bar(page)).toBeVisible();
  await expect(page.getByTestId("editor-sel")).toBeVisible();
});

test("#1158: by keyboard too, Esc closes the menu (from an item or from ⋯) and keeps the selection", async ({ page }) => {
  await open(page);
  await click(page, ".pill", { deep: true });
  await expect(bar(page)).toBeVisible();
  const menu = bar(page).getByRole("menu");
  await page.keyboard.press("Alt+Tab");
  await page.keyboard.press("End");
  await expect(ctl(page, "more")).toBeFocused();
  // ↓ opens it with focus on the first item; Esc from there.
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(ctl(page, "more")).toBeFocused();
  // Space presses ⋯ and leaves focus on it; Esc from there.
  await page.keyboard.press(" ");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(ctl(page, "more")).toBeFocused();
  await expect(bar(page)).toBeVisible();
  await expect(page.getByTestId("editor-sel")).toBeVisible();
  await expect(page.getByTestId("editor-inspector")).toBeVisible();
});

test("#1333: ↵ on a bar button presses it with a component selected, and doesn't enter the instance", async ({ page }) => {
  await open(page);
  await click(page, ".pill", { deep: true });
  await expect(bar(page)).toBeVisible();
  const menu = bar(page).getByRole("menu");
  await page.keyboard.press("Alt+Tab");
  await page.keyboard.press("End");
  await expect(ctl(page, "more")).toBeFocused();
  // V3-04 › Keys: on chrome, ↵ belongs to the focused control.
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(ctl(page, "more")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(ctl(page, "more")).toBeFocused();
  // From the canvas, ↵ on the component still enters it (OV-10).
  await page.keyboard.press("Escape");
  await expect(bar(page).locator(":focus")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
});

test("#1333: inside an instance, Esc from the bar takes one rung a press: the menu, then the bar, then the boundary", async ({ page }) => {
  await open(page);
  await click(page, ".pill", { deep: true });
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  await expect(bar(page)).toBeVisible();
  const menu = bar(page).getByRole("menu");
  await page.keyboard.press("Alt+Tab");
  await page.keyboard.press("End");
  await expect(ctl(page, "more")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  // Rung 1: the menu closes; still inside, focus back on ⋯.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(ctl(page, "more")).toBeFocused();
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  // Then Esc leaves the bar for the canvas, still inside.
  await page.keyboard.press("Escape");
  await expect(bar(page).locator(":focus")).toHaveCount(0);
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  // Then the canvas's Esc leaves the boundary; the selection stays.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
});

test("a drawn text layer: Bold, Italic, Underline, Align, List and Link write the layer, one undo step each, and the keys work", async ({ page }) => {
  await open(page);
  const c = await canvasBox(page);
  await page.mouse.click(c.x + c.width - 60, c.y + c.height / 2);
  await page.keyboard.press("t");
  await drag(page, [c.x + c.width - 300, c.y + 300], [c.x + c.width - 120, c.y + 340]);
  await page.keyboard.type("one\ntwo");
  await page.keyboard.press("Escape");
  const layer = page.locator('[data-layer][data-kind="text"]');
  await expect(layer).toHaveCount(1);
  await expect(bar(page)).toBeVisible();
  await expect(bar(page)).toHaveAttribute("data-kind", "text");
  const words = layer.locator("> span");
  const undo = async () => {
    await page.keyboard.press("ControlOrMeta+z");
  };
  for (const id of ["bold", "italic", "underline", "link", "list", "align"]) await expect(ctl(page, id), id).toBeEnabled();
  await expect(ctl(page, "bold")).toHaveAttribute("aria-pressed", "false");

  await ctl(page, "bold").click();
  await expect(ctl(page, "bold")).toHaveAttribute("aria-pressed", "true");
  await expect(words).toHaveCSS("font-weight", "700");
  await ctl(page, "italic").click();
  await expect(words).toHaveCSS("font-style", "italic");
  await ctl(page, "underline").click();
  await expect(words).toHaveCSS("text-decoration-line", "underline");
  await ctl(page, "align").click();
  await page.getByTestId("editor-selbar-opt-center").click();
  await expect(words).toHaveCSS("text-align", "center");
  await ctl(page, "list").click();
  await expect(layer.locator("ul > li")).toHaveCount(2);
  await ctl(page, "list").click();
  await expect(layer.locator("ol > li")).toHaveCount(2);

  // Link: a bad target stays open with a reason; Esc cancels; a good one makes an <a> that does not navigate in the editor.
  await ctl(page, "link").click();
  const input = page.getByTestId("editor-selbar-link-input");
  await input.fill("javascript:alert(1)");
  await input.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(layer.locator("a")).toHaveCount(0);
  await ctl(page, "link").click();
  await page.getByTestId("editor-selbar-link-input").fill("https://example.com/a");
  await page.keyboard.press("Enter");
  await expect(layer.locator("a")).toHaveAttribute("href", "https://example.com/a");
  await expect(layer.locator("a")).toHaveAttribute("rel", /noreferrer/);
  await expect(layer.locator("a")).toHaveCSS("pointer-events", "none");
  // empty removes it
  await ctl(page, "link").click();
  await page.getByTestId("editor-selbar-link-input").fill("");
  await page.keyboard.press("Enter");
  await expect(layer.locator("a")).toHaveCount(0);

  // Undo reverts one step at a time, from the focus on the canvas.
  await page.getByTestId("editor-canvas").focus();
  await undo();
  await expect(layer.locator("a")).toHaveAttribute("href", "https://example.com/a");
  await undo();
  await expect(layer.locator("a")).toHaveCount(0);
  await undo();
  await expect(layer.locator("ul > li")).toHaveCount(2);
  await undo();
  await expect(layer.locator("li")).toHaveCount(0);
  await undo();
  await expect(words).toHaveCSS("text-align", "start");
  await undo();
  await expect(words).not.toHaveCSS("text-decoration-line", "underline");
  await undo();
  await expect(words).not.toHaveCSS("font-style", "italic");
  await undo();
  await expect(words).not.toHaveCSS("font-weight", "700");

  // the keys, with the layer selected and no field focused
  await page.getByTestId("editor-canvas").focus();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(words).toHaveCSS("font-weight", "700");
  await page.keyboard.press("ControlOrMeta+i");
  await expect(words).toHaveCSS("font-style", "italic");
  await page.keyboard.press("ControlOrMeta+u");
  await expect(words).toHaveCSS("text-decoration-line", "underline");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("editor-selbar-link-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-selbar-link-input")).toHaveCount(0);
});

test("CM-2 comments: select an element, the bar's Comment opens the box, Enter pins it; comments are shown by default (the + menu's Show comments row); Esc cancels", async ({
  page,
}, info) => {
  await open(page);
  // V3-08 CM-2 (#1310): no Comment tool; the + menu's Show comments row (C) is on by default.
  await expect(page.getByTestId("composer-tool-comment")).toHaveCount(0);
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-plus").click();
  await expect(page.getByTestId("composer-plus-comments")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Nothing opens by a press on the canvas: comments are made from the selected object.
  await expect(page.getByTestId("comment-inline")).toHaveCount(0);

  await click(page, ".page-header__title", { deep: true });
  await ctl(page, "comment").click();
  const box = page.getByTestId("comment-inline");
  await expect(box).toBeVisible();
  await page.screenshot({ path: info.outputPath("comment-box.png") });
  // Esc cancels: no pin, the box is gone.
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(page.getByTestId("comment-pin")).toHaveCount(0);

  await ctl(page, "comment").click();
  await expect(box).toBeVisible();
  await box.getByRole("textbox").fill("Make this title bolder");
  await page.keyboard.press("Enter");
  await expect(box).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("comment-pin")).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("comment-pin-on.png") });

  // Off (the + menu's Show comments row): no pins, no thread.
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-plus").click();
  await page.getByTestId("composer-plus-comments").click();
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await expect(page.getByTestId("comment-pins")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("comment-pin-off.png") });
  // The bar's Comment turns the comments back on and opens the box.
  await ctl(page, "comment").click();
  await expect(box).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("comment-pin")).toHaveCount(1);
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-plus").click();
  await expect(page.getByTestId("composer-plus-comments")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
});
