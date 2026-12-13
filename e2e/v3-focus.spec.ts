// V3-04 Focus and keyboard (master doc › Canvas screens › V3-04), the e2e half on the ledgerly demo with the fake
// agent, one Invoices frame: T-FO-04 (F6 walks the five labelled regions with one region glow on each), T-FO-06 (the
// Esc ladder: one rung per press, the composer's draft never lost), T-FO-07 (keys follow focus: a letter typed in the
// composer is text, the same letter on the canvas is a tool), T-FO-09 (the shortcut sheet: the focused region's group
// first, a filter, Esc gives focus back to the canvas) and T-FO-10 (F6 into the inspector is announced, politely). The
// unit half is keys.test.ts (T-FO-01, T-FO-02) and focus.test.ts (T-FO-03).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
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
  await expect(page.frameLocator("iframe.ed-app").locator("tbody .pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The region (`data-region`) that holds keyboard focus now, or null. */
const focusedRegion = (page: Page) => page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region ?? null);

/** Hover the first pill until the overlay names it, then click it. */
async function selectPill(page: Page) {
  await expect(async () => {
    const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator("iframe.ed-app")
      .locator("tbody .pill")
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      });
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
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
  await expect(page.getByTestId("composer-tool-select")).toHaveAttribute("aria-pressed", "true");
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

test("T-FO-05 & MO-FO-1: Tab across regions shows 2px --sel ring and editor-focus-ring; mouse clicks show no ring", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);

  const selRgb = await page.evaluate(() => {
    const ed = document.querySelector<HTMLElement>('[data-testid="editor"]')!;
    const v = getComputedStyle(ed).getPropertyValue("--sel").trim();
    const probe = document.createElement("span");
    probe.style.color = v;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });

  // Mouse click must NOT leave :focus-visible ring visible.
  await page.getByTestId("editor-project").click();
  const clickInfo = await page.getByTestId("editor-project").evaluate((el) => ({
    fv: el.matches(":focus-visible"),
    shadow: getComputedStyle(el).boxShadow,
  }));
  expect(clickInfo.fv).toBe(false);
  expect(clickInfo.shadow).not.toContain(selRgb);
  await page.getByTestId("editor-project").click();

  // Open the inspector via selection before walking all four chrome regions.
  await selectPill(page);

  // Tab through controls across banner, panels, inspector, composer.
  const seenRegions = new Set<string>();
  const ringEl = page.getByTestId("editor-focus-ring");
  for (const startRegion of ["banner", "panels", "inspector", "composer"]) {
    // Focus region via F6 until we land on startRegion
    for (let i = 0; i < 6 && (await focusedRegion(page)) !== startRegion; i++) {
      await page.keyboard.press("F6");
    }
    expect(await focusedRegion(page)).toBe(startRegion);
    for (let step = 0; step < 3; step++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        return {
          region: el.closest<HTMLElement>("[data-region]")?.dataset.region ?? null,
          matchesFocusVisible: el.matches(":focus-visible"),
          boxShadow: getComputedStyle(el).boxShadow,
        };
      });
      if (info?.region && info.matchesFocusVisible && info.region !== "canvas") {
        seenRegions.add(info.region);
        expect(info.boxShadow, `Focus ring in ${info.region}`).toContain(selRgb);
        await expect(ringEl).toHaveAttribute("data-motion", "snap");
        await expect(ringEl).toHaveAttribute("data-state", "open");
      }
    }
  }
  expect(seenRegions.size).toBeGreaterThanOrEqual(3);
});

test("T-FO-08: Cmd+\\ hides all five chrome islands (transform/opacity) and restores them keeping frame inside viewport", async ({ page }) => {
  await open(page);
  await selectPill(page);
  const islands = ["project-island", "people-island", "editor-rail", "composer-wrap", "editor-inspector"];
  for (const id of islands) {
    await expect(page.getByTestId(id)).toBeVisible();
  }

  await page.keyboard.press("ControlOrMeta+\\");
  for (const id of islands) {
    const loc = page.getByTestId(id);
    await expect(loc).toHaveAttribute("data-state", "closed");
    await expect(loc).toHaveAttribute("data-hidden", "");
    const tp = await loc.evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(tp).not.toMatch(/width|height|left|right|top|bottom/);
  }
  for (const tid of ["project-island", "people-island", "editor-side", "composer-wrap"]) {
    const tp = await page.getByTestId(tid).evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(tp).toMatch(/transform|opacity/);
  }

  const hiddenFrame = await page.locator(".ed-fr").first().boundingBox();
  expect(hiddenFrame).not.toBeNull();
  expect(hiddenFrame!.x).toBeGreaterThanOrEqual(-4);
  expect(hiddenFrame!.x + hiddenFrame!.width).toBeLessThanOrEqual(1444);

  await page.keyboard.press("ControlOrMeta+\\");
  for (const id of islands) {
    const loc = page.getByTestId(id);
    await expect(loc).toHaveAttribute("data-state", "open");
    await expect(loc).not.toHaveAttribute("data-hidden", "");
  }
  const restoredFrame = await page.locator(".ed-fr").first().boundingBox();
  expect(restoredFrame).not.toBeNull();
  expect(restoredFrame!.x).toBeGreaterThanOrEqual(-4);
  expect(restoredFrame!.x + restoredFrame!.width).toBeLessThanOrEqual(1444);
});

test("MO-FO-4: Esc leaving the composer pulses editor-sel with data-pulse='focus'", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  await selectPill(page);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(() => focusedRegion(page)).toBe("canvas");
  // Focus pulse triggers immediately or within a frame and clears after animationend.
  await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-pulse", "focus", { timeout: 1000 });
});

test("MO-FO-7: '?' opens shortcut sheet with staggered section delays (--stagger-i)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  await page.keyboard.press("?");
  const sheet = page.getByTestId("editor-shortcuts-sheet");
  await expect(sheet).toBeVisible();
  const delays = await sheet.locator(".ed-set-sec").evaluateAll((els) =>
    els.map((el) => ({
      i: el.getAttribute("style"),
      delay: (el.getAnimations()[0]?.effect as KeyframeEffect | null)?.getTiming().delay ?? -1,
    })),
  );
  expect(delays.length).toBeGreaterThan(2);
  expect(delays[0]!.i).toContain("--stagger-i: 0");
  expect(delays[1]!.i).toContain("--stagger-i: 1");
  expect(delays[1]!.delay - delays[0]!.delay).toBe(24);
});

test("MO-FO-9: canvas selection settles into faint editor-next-ring preview on next sibling", async ({ page }) => {
  await open(page);
  await selectPill(page);
  // Step to the pill's cell parent (`<td>`) which has sibling cells in the row.
  await f6ToCanvas(page);
  await page.keyboard.press("Shift+Enter");
  const nextRing = page.getByTestId("editor-next-ring");
  await expect(nextRing).toBeVisible({ timeout: 2000 });
  const opacity = await nextRing.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity));
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(0.6);
});

test("T-FO-10 (all sources): overlay lock and runs-live forward to editor-announce and editor-announce-urgent", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await expect(page.getByTestId("editor-announce")).toContainText(/StatusPill/i, { timeout: 3000 });
  // Lock element via selection bar lock button -> polite announce.
  await page.getByTestId("editor-selbar-lock").click();
  await expect(page.getByTestId("editor-announce")).toContainText(/Locked StatusPill/i, { timeout: 3000 });
  // Send a prompt so runs-live updates forward to editor-announce.
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("composer-input").fill("Make overdue louder");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-announce")).not.toBeEmpty({ timeout: 10_000 });
});

test("T-FO-11: icon-only chrome buttons have accessible names + tips and Axe passes across regions in light & dark", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await page.keyboard.press("ControlOrMeta+k");

  const missingNames = await page.evaluate(() => {
    const out: string[] = [];
    for (const btn of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="editor"] :is([data-region], [data-testid="people-island"]) button'))) {
      if (btn.closest("[hidden], [inert], [data-hidden]")) continue;
      const text = btn.textContent?.trim() ?? "";
      const aria = btn.getAttribute("aria-label")?.trim() ?? "";
      if (!text && !aria) out.push(`no-name:${btn.outerHTML.slice(0, 80)}`);
      if (!text && !btn.hasAttribute("data-tip")) out.push(`no-tip:${btn.outerHTML.slice(0, 80)}`);
    }
    return out;
  });
  expect(missingNames).toEqual([]);

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const axe = await new AxeBuilder({ page }).include('[data-testid="editor"]').exclude("iframe").analyze();
    const bad = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${scheme} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  }
});

// #1192 (AU-3, audit #1156): one tool pressed at a time, a tool keeps the selection, one Esc leaves a tool, and the
// DOM contract's editor-chrome-default. Screenshots of the tool row in each state (light and dark) go to the test's
// output folder for the polish pass.
const pressedTools = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-testid="composer-tools-island"] [aria-pressed="true"]')).map((b) => b.dataset.testid),
  );

// V3-08 CM-2 (#1310): there is no Comment tool; whether comments show is read from the + menu's Show comments row.
// The + chip is on the open composer's controls row: open it, read the row, then Esc closes the menu and Esc leaves.
const commentsShown = async (page: Page) => {
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-plus").click();
  const checked = await page.getByTestId("composer-plus-comments").getAttribute("aria-checked");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
  return checked;
};

test("#1192 AC1: at rest exactly one tool is pressed (Select); Interact moves it; there is no Comment tool", async ({ page }, info) => {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await open(page);
    await expect(page.getByTestId("composer-tool-comment")).toHaveCount(0);
    expect(await pressedTools(page)).toEqual(["composer-tool-select"]);
    // Filled: the pressed tool sits on the ink pill and has no fill of its own.
    expect(await page.getByTestId("composer-tool-select").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    await page.getByTestId("composer-tools").screenshot({ path: info.outputPath(`tools-rest-${theme}.png`) });
    await page.mouse.click(700, 60);
    await page.keyboard.press("i");
    await expect.poll(() => pressedTools(page)).toEqual(["composer-tool-interact"]);
    await page.getByTestId("composer-tools").screenshot({ path: info.outputPath(`tools-interact-${theme}.png`) });
    await page.keyboard.press("v");
    await expect.poll(() => pressedTools(page)).toEqual(["composer-tool-select"]);
  }
});

test("#1192 AC2: select an element, P keeps the selection; one Esc is back to Select with the same selection; the next Esc clears it", async ({
  page,
}, info) => {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await open(page);
    await selectPill(page);
    const sel = page.getByTestId("editor-sel");
    await expect(sel).toHaveAttribute("data-name", "StatusPill");
    await page.keyboard.press("p");
    await expect(page.getByTestId("composer-draw-pencil")).toHaveAttribute("aria-pressed", "true");
    // The selection stays on screen the whole time the tool is in hand (never dropped and put back later).
    await expect(sel).toHaveCount(1);
    await expect(sel).toHaveAttribute("data-name", "StatusPill");
    // In the draw strip the tool in hand is the one pressed: the Draw key at its head is "leave Draw", not a second tool.
    expect(await pressedTools(page)).toEqual(["composer-draw-pencil"]);
    // …and it is the one filled: ink, not the transparent slot the tools row gives its pill.
    expect(await page.getByTestId("composer-draw-pencil").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    await page.getByTestId("composer-draw-strip").screenshot({ path: info.outputPath(`tools-sketch-${theme}.png`) });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("composer-tool-select")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("composer-draw-strip")).toHaveCount(0);
    await expect(sel).toHaveCount(1);
    await expect(sel).toHaveAttribute("data-name", "StatusPill");
    expect(await pressedTools(page)).toEqual(["composer-tool-select"]);
    // One rung per press: the next Esc clears the selection.
    await page.keyboard.press("Escape");
    await expect(sel).toHaveCount(0);
    // C (comments shown or hidden) is not a tool: the selection stays and nothing else is pressed.
    await selectPill(page);
    await page.keyboard.press("c");
    await expect(sel).toHaveCount(1);
    expect(await pressedTools(page)).toEqual(["composer-tool-select"]);
    expect(await commentsShown(page)).toBe("false");
    await page.keyboard.press("c");
    expect(await commentsShown(page)).toBe("true");
  }
});

test("#1192 AC3: ⌘\\ hides editor-chrome-default (data-hidden, every island closed); ⌘\\ again shows it", async ({ page }) => {
  await open(page);
  const chrome = page.getByTestId("editor-chrome-default");
  await expect(chrome).toHaveCount(1);
  await expect(chrome).not.toHaveAttribute("data-hidden", "");
  const islands = ["project-island", "people-island", "editor-rail", "composer-wrap"];
  for (const id of islands) expect(await chrome.evaluate((el, t) => !!el.querySelector(`[data-testid="${t}"]`), id), `${id} is default chrome`).toBe(true);
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(chrome).toHaveAttribute("data-hidden", "");
  for (const id of islands) await expect(page.getByTestId(id)).toHaveAttribute("data-state", "closed");
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(chrome).not.toHaveAttribute("data-hidden", "");
  for (const id of islands) await expect(page.getByTestId(id)).toHaveAttribute("data-state", "open");
});
