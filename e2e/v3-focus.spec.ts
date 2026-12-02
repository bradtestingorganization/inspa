// V3-04 Focus and keyboard (master doc › Canvas screens › V3-04), the e2e half on the ledgerly demo with the fake
// agent, one Invoices frame: T-FO-04 (F6 walks the five labelled regions with one region glow on each), T-FO-06 (the
// Esc ladder: one rung per press, the composer's draft never lost), T-FO-07 (keys follow focus: a letter typed in the
// composer is text, the same letter on the canvas is a tool), T-FO-09 (the shortcut sheet: the focused region's group
// first, a filter, Esc gives focus back to the canvas) and T-FO-10 (F6 into the inspector is announced, politely). The
// unit half is keys.test.ts (T-FO-01, T-FO-02) and focus.test.ts (T-FO-03).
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
  app = makeDemoCopy(".e2e-v3-focus-");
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
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(baseUrl);
  await expect(page.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The region (`data-region`) that holds keyboard focus now, or null. */
const focusedRegion = (page: Page) => page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region ?? null);

/** Hover the first pill until the overlay names it, then click it. */
async function selectPill(page: Page) {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(".pill")
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
}

/** F6 until the canvas holds focus (at most once round). */
async function f6ToCanvas(page: Page) {
  for (let i = 0; i < 6 && (await focusedRegion(page)) !== "canvas"; i++) await page.keyboard.press("F6");
  expect(await focusedRegion(page)).toBe("canvas");
}

const REGIONS = [
  { region: "inspector", role: "complementary", name: "Inspector" },
  { region: "composer", role: "region", name: "Composer" },
  { region: "banner", role: "banner", name: "Project" },
  { region: "panels", role: "navigation", name: "Panels" },
  { region: "canvas", role: "region", name: /^Canvas, 1 screen$/ },
] as const;

test("T-FO-04: F6 enters the canvas (selecting the frame), then walks inspector, composer, banner, panels, canvas, with one glow on each", async ({ page }) => {
  await open(page);
  await f6ToCanvas(page);
  // Entering the canvas with nothing selected selects the first frame, so the inspector is a region to walk to.
  await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
  for (const want of REGIONS) {
    await page.keyboard.press("F6");
    // F6 is handled on keydown, so focus, the glow and the landmark are read together at once, inside the glow's 900 ms.
    const seen = await page.evaluate(() => {
      const glows = document.querySelectorAll<HTMLElement>('[data-glide="focus-region"]');
      const g = glows[0];
      const at = document.activeElement?.closest<HTMLElement>("[data-region]") ?? null;
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: b.left, y: b.top, width: b.width, height: b.height };
      };
      return {
        glows: glows.length,
        shown: !!g && !g.hidden,
        glow: g ? r(g) : null,
        region: at?.dataset.region ?? null,
        focused: !!at?.hasAttribute("data-focused"),
        box: at ? r(at) : null,
      };
    });
    expect(seen.region, `F6 to ${want.region}`).toBe(want.region);
    expect(seen.focused).toBe(true);
    expect(seen.glows).toBe(1);
    expect(seen.shown).toBe(true);
    for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(seen.glow![k] - seen.box![k]), `${want.region} glow ${k}`).toBeLessThanOrEqual(4);
    // The region focus landed in is the landmark the board names, by role and name.
    const landmark = page.getByRole(want.role, { name: want.name });
    await expect(landmark).toHaveCount(1);
    expect(await landmark.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
});

test("T-FO-10: F6 into the inspector is announced in the editor's polite live region", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await f6ToCanvas(page);
  await page.keyboard.press("F6");
  await expect.poll(() => focusedRegion(page)).toBe("inspector");
  await expect(page.getByTestId("editor-announce")).toHaveAttribute("aria-live", "polite");
  await expect(page.getByTestId("editor-announce")).toContainText("Inspector");
  await expect(page.getByTestId("editor-announce-urgent")).toHaveAttribute("aria-live", "assertive");
});

test("T-FO-07: keys follow focus: 'v' typed in the composer is text; after Esc, 'p' is the Sketch tool", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.type("move v");
  await expect(page.getByTestId("composer-input")).toHaveValue("move v");
  await expect(page.getByTestId("composer-tool-select")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
  await page.keyboard.press("p");
  await expect(page.getByTestId("composer-draw-pencil")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("composer-input")).toHaveValue("move v");
});

// The board opens the frame menu with the composer open; a press on the frame menu's chip is a press outside the
// composer, which folds it (V3-08 MO-CM-4), so the two can't be open at once by pointer. The ladder is held with the
// composer's own + menu as the open surface (all four rungs), and again with the frame menu (the composer folded).
const DRAFT = "Make the overdue rows louder";

test("T-FO-06: the Esc ladder: a menu, then the composer, then the selection, one rung per press; the draft is never lost", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type(DRAFT);
  const draft = page.getByTestId("composer-input");
  await page.getByTestId("composer-plus").click();
  await expect(page.getByTestId("composer-plus-menu")).toBeVisible();
  await expect(page.getByTestId("composer")).toHaveAttribute("data-open", "");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("composer")).toHaveAttribute("data-open", "");
  await expect(draft).toHaveValue(DRAFT);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer")).not.toHaveAttribute("data-open", "");
  await expect.poll(() => focusedRegion(page)).toBe("canvas");
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(draft).toHaveValue(DRAFT);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(draft).toHaveValue(DRAFT);
  // Nothing left to step back from: another Esc changes nothing, the draft included.
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue(DRAFT);
});

test("T-FO-06: with a draft and the frame selected, Esc closes the frame menu first and keeps both; the next Esc clears the selection", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type(DRAFT);
  await page.keyboard.press("Escape");
  const draft = page.getByTestId("composer-input");
  const frame = page.locator(".ed-fr").first();
  // A click on the frame's name in its header selects the frame; its menu chip opens the menu.
  await page.getByTestId("editor-frame-header").click({ position: { x: 12, y: 12 } });
  await expect(frame).toHaveAttribute("data-selected", "");
  await page.getByTestId("editor-frame-menu-chip").click();
  await expect(page.getByTestId("editor-frame-menu")).toBeVisible();
  await expect(frame).toHaveAttribute("data-selected", "");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-frame-menu")).toHaveCount(0);
  await expect(frame).toHaveAttribute("data-selected", "");
  await expect(draft).toHaveValue(DRAFT);

  await page.keyboard.press("Escape");
  await expect(frame).not.toHaveAttribute("data-selected", "");
  await expect(draft).toHaveValue(DRAFT);
});

test("T-FO-09: '?' opens Keyboard shortcuts with the focused region's group first; 'fit' filters; Esc returns focus to the canvas", async ({ page }) => {
  await open(page);
  await f6ToCanvas(page);
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator("section").first()).toHaveAttribute("data-group-region", "canvas");
  const filter = sheet.getByRole("searchbox", { name: "Filter shortcuts" });
  await expect(filter).toBeFocused();
  await page.keyboard.type("fit");
  const rows = sheet.locator(".ed-set-row");
  await expect(rows).not.toHaveCount(0);
  for (const t of await rows.locator("dt").allTextContents()) expect(t.toLowerCase()).toContain("fit");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => focusedRegion(page)).toBe("canvas");
});
