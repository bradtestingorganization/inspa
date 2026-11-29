// Playwright project `editor-inspector` (derived from this file, see e2e/projects.mjs): the new editor's inspector
// (#545, master doc › E09 Inspector IN-1, IN-2, IN-3, IN-11, IN-15) on examples/ledgerly, behind `?editor=2`, with
// two live frames of /invoices (1280 and 1024 wide, so StatusPill is on two screens) and one of /customers:
//   1. IN-1: a click on an element opens the inspector on the right at 296 px; Esc closes it; so does a click on the
//      empty canvas.
//   2. IN-2, IN-3, IN-11: a component instance shows ◇ and its name, the scope chip (the frame's breakpoint · light),
//      the source path:line, and Used on with its screens; a thumbnail flies to its frame and selects it.
//   3. IN-15: ⇧-click a second element and the header reads "2 elements"; a press on a frame's header shows the
//      Frame context with its name and route.
//   4. The pin keeps it open with "Select anything in your app"; Simple drops the path, the scope chip and Code.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", label: "Customers", viewport: "desktop", x: 0, y: 900, w: 1280, h: 500 },
    { id: "s3", route: "/invoices", label: "Invoices, laptop", viewport: "desktop", x: 1400, y: 0, w: 1024, h: 800 },
  ],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-inspector-");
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

const inspector = (page: Page) => page.getByTestId("editor-inspector");

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  for (const id of ["s1", "s3"]) {
    const frame = page.locator(`[data-frame="${id}"] iframe.ed-app`);
    await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
    await expect(page.frameLocator(`[data-frame="${id}"] iframe.ed-app`).locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  }
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(inspector(page)).toBeHidden();
}

/** The on-screen rect of the `n`th `.pill` in frame `id`. */
async function pillRect(page: Page, id: string, n: number) {
  const f = await page.locator(`[data-frame="${id}"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator(`[data-frame="${id}"] iframe.ed-app`)
    .locator(".pill")
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

/** The on-screen centre of the `n`th `.pill` in frame `id`. */
async function pillAt(page: Page, id: string, n: number) {
  const r = await pillRect(page, id, n);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Hovers then clicks the `n`th pill of frame `id` (the overlay hit-tests on the pointer's moves). */
async function clickPill(page: Page, id: string, n: number, shift = false) {
  const p = await pillAt(page, id, n);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  if (shift) await page.keyboard.up("Shift");
}

test("IN-1: a click on an element opens the inspector at 296 px on the right; Esc and the empty canvas close it", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  const region = page.getByRole("region", { name: "Inspector" });
  await expect(region).toBeVisible();
  // Settled (the slide in is 220 ms): 296 px wide, 12 px from the right, 64 px from the top and the bottom.
  await expect
    .poll(async () => {
      const b = await region.boundingBox();
      return b && [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
    })
    .toEqual([1440 - 12 - 296, 64, 296, 900 - 128]);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toBeHidden();

  await clickPill(page, "s1", 0);
  await expect(region).toBeVisible();
  // The empty canvas, below the frames and left of the composer (CM-1 sits bottom centre).
  const composer = await page.getByTestId("composer").boundingBox();
  if (!composer) throw new Error("no composer");
  await page.mouse.move(composer.x - 40, composer.y + composer.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await expect(inspector(page)).toBeHidden();

  // E02 Geometry: a selection the opening inspector would cover is eased clear of it by the overlap plus 24 px.
  const under = await pillRect(page, "s3", 0);
  expect(under.x + under.width, "the laptop frame's pill starts under where the inspector opens").toBeGreaterThan(1440 - 12 - 296);
  await clickPill(page, "s3", 0);
  await expect(region).toBeVisible();
  await expect
    .poll(async () => {
      const p = await pillRect(page, "s3", 0);
      return Math.round(1440 - 12 - 296 - 24 - (p.x + p.width));
    })
    .toBeGreaterThanOrEqual(-1);
  // And the selection box went with it.
  const pill = await pillRect(page, "s3", 0);
  const sel = await page.getByTestId("editor-sel").boundingBox();
  expect(Math.abs((sel?.x ?? 0) - pill.x)).toBeLessThanOrEqual(1);
});

test("IN-2, IN-3, IN-11: a component instance's header, scope chip, source and Used on; a thumbnail flies to its frame", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  await expect(inspector(page)).toHaveAttribute("data-context", "component");
  await expect(page.getByTestId("editor-inspector-kind")).toHaveAttribute("data-kind", "component");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("StatusPill");
  // Ledgerly's CSS declares no width breakpoints, so the menu offers Tailwind's default screens (scope.ts): a 1280 px
  // frame is xl. A CSS project with no breakpoints of its own defaults to All sizes (writeScope.ts), so an edit
  // writes no media query the project never had. The theme is light until the theme chip lands (#489).
  await expect(page.getByTestId("editor-inspector-scope")).toHaveText("all sizes · light");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText(/^src\/components\/StatusPill\.tsx:\d+ · on Invoices$/);
  // IN-3's menu: the prefixes each row writes; a pick is recorded.
  await page.getByTestId("editor-inspector-scope").click();
  const menu = page.getByRole("menu", { name: "Write this edit to" });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["All sizes", /^xl and up/, /^xl only/, "Light only", /^Light and dark/]);
  await menu.getByRole("menuitemradio", { name: /^xl and up/ }).click();
  await expect(page.getByTestId("editor-inspector-scope")).toHaveText("xl · light");

  // IN-4: Applies to. Every write lands in StatusPill's file today (no call-site writes yet), so it is a Component
  // edit: Component is checked and This one and Like this can't be picked, with a tooltip that says why.
  const applies = page.getByRole("radiogroup", { name: "Applies to" });
  await expect(applies.getByRole("radio")).toHaveText([/^This one$/, /^Like this/, /^Component/]);
  // The counts: Like this, the pills from InvoiceTable's one call site on this screen (the frame's layers tree, the
  // same count as Select matching); Component, StatusPill's JSX uses across the app (`/api/usages`): just that one.
  await expect(page.getByTestId("editor-applies-like").locator(".c")).toHaveText("12");
  await expect(page.getByTestId("editor-applies-component").locator(".c")).toHaveText("1");
  await expect(page.getByTestId("editor-applies-one").locator(".c")).toHaveCount(0);
  await expect(page.getByTestId("editor-applies-component")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("editor-applies-one")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("editor-applies-one")).toHaveAttribute("title", /call site/);
  // Playwright waits for an aria-disabled control to enable; force sends the click a person can still make.
  await page.getByTestId("editor-applies-one").click({ force: true });
  await expect(page.getByTestId("editor-applies-component")).toHaveAttribute("aria-checked", "true");

  // IN-11: StatusPill is on both /invoices frames, and a Component edit changes both.
  const used = page.getByTestId("editor-inspector-usedon");
  await expect(used).toContainText("2 screens");
  const thumbs = used.getByTestId("editor-usedon-screen");
  await expect(thumbs).toHaveCount(2);
  await expect(thumbs.nth(0)).toHaveClass("hit");
  await expect(thumbs.nth(1)).toHaveClass("hit");
  await thumbs.nth(1).click();
  // The flight ends with the frame selected, fitted clear of the inspector.
  await expect(page.locator('[data-frame="s3"]')).toHaveAttribute("data-selected", "");
  await expect(inspector(page)).toHaveAttribute("data-context", "frame");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("Invoices, laptop");
  await expect
    .poll(async () => {
      const f = await page.locator('[data-frame="s3"]').boundingBox();
      const i = await inspector(page).boundingBox();
      return !!f && !!i && f.x >= 0 && f.x + f.width <= i.x;
    })
    .toBe(true);
});

test("IN-15: two elements read '2 elements'; a press on a frame's header shows the Frame", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  await clickPill(page, "s1", 1, true);
  await expect(page.getByTestId("editor-selchip")).toHaveText("2 · StatusPill");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("2 elements");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText("StatusPill ×2");
  await page.locator('[data-frame="s1"] [data-testid=editor-frame-header]').click();
  await expect(inspector(page)).toHaveAttribute("data-context", "frame");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("Invoices");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText("/invoices");
  await expect(page.getByTestId("editor-inspector-chrome")).toBeVisible();
});

test("IN-1 pin and SY-3 Simple: pinned with nothing selected it stays; Simple drops the path, the chip and Code", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  await page.getByTestId("editor-inspector-pin").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(inspector(page)).toBeVisible();
  await expect(page.getByTestId("editor-inspector-empty")).toHaveText("Select anything in your app");
  await page.getByTestId("editor-inspector-pin").click();
  await expect(inspector(page)).toBeHidden();

  await page.keyboard.press("Control+Shift+M");
  await clickPill(page, "s1", 0);
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("Status pill");
  await expect(page.getByTestId("editor-inspector-src")).toHaveCount(0);
  await expect(page.getByTestId("editor-inspector-scope")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Code" })).toHaveCount(0);
  await expect(page.getByTestId("editor-inspector-usedon")).toContainText("Changes 2 pages");
});
