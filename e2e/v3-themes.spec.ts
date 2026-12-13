// V3-12 Dark, sizes and density (master doc › Canvas screens › V3-12; #1089 P11). The window names its size on the
// editor's root (data-size xl|lg|md, data-short under 760), and from 1024 to 1279 one side panel shows at a time: opening
// the inspector folds the rail panel and closing it brings the panel back (T-TH-06). A theme switch is one crossfade of
// the whole window, with no element running its own colour transition (T-TH-07). Forced colours keep the selection ring
// and the agent's aura as real outlines, with no loop (T-TH-08). examples/ledgerly with the real daemon and the
// FakeAgent (INSPA_AGENT=fake); T-TH-08 holds a fake run (editor-runs RN-4's way) to show the aura.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};
const RUN_REL = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;

test.describe.configure({ mode: "default" });
test.use({ reducedMotion: "no-preference" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-themes-");
  seedWorkspace(app, WORKSPACE);
  hold = fakeHold(app);
  hold.release();
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page, size = { width: 1440, height: 900 }) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.setViewportSize(size);
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
}

/** Ctrl-clicks the demo's "Status" table header in frame s2 (/invoices) so the overlay selects it (editor-runs' way). */
async function selectStatusHeader(page: Page) {
  const frame = page.locator('[data-frame="s2"] iframe.ed-app');
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const th = frame.contentFrame().locator("th", { hasText: "Status" }).first();
  await expect(th).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    const f = await frame.evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await th.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
    const at = { x: f.x + (r.x + r.width / 2) * f.k, y: f.y + (r.y + r.height / 2) * f.k };
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.move(at.x + 1, at.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Control");
    await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "th", { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * Brings the whole Invoices frame on screen, live: at 1024 the fit is under 40%, where frames are pictures (lod.ts), and
 * the first open needn't show its last column. Selects it from its header, ⇧2 to it (V3-02 T-CV-08: fitted in the safe
 * area), then Esc lets the selection go so the inspector leaves.
 */
async function focusInvoices(page: Page, fromScreens = false) {
  const frame = page.locator('[data-frame="s2"]');
  const canvas = page.getByTestId("editor-canvas");
  // The first open's own fit (CS-1) can land after an early ⇧2 and leave the Status column past the window's edge:
  // ⇧2 again until the camera has settled with the whole frame inside the window.
  await expect(async () => {
    if (fromScreens) {
      // With the Screens panel open, its row selects the frame (the panel can cover the frame's header).
      await page.getByTestId("screens-list").locator('[data-testid="screens-row"][data-frame-id="s2"]').click();
    } else await frame.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
    await expect(frame).toHaveAttribute("data-selected", "", { timeout: 3000 });
    await page.keyboard.press("Shift+Digit2");
    await expect(canvas).not.toHaveAttribute("data-flying", "", { timeout: 5000 });
    const box = (await frame.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }).toPass({ timeout: 30_000 });
  await expect(frame.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-inspector")).toHaveCount(0);
}

test("DOM contract: the editor's root names the window's size (xl, lg, md) and marks short windows", async ({ page }) => {
  await open(page);
  const root = page.getByTestId("editor");
  await expect(root).toHaveAttribute("data-size", "xl");
  await expect(root).not.toHaveAttribute("data-short", /.*/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(root).toHaveAttribute("data-size", "lg");
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(root).toHaveAttribute("data-size", "md");
  await expect(root).toHaveAttribute("data-short", "");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(root).toHaveAttribute("data-size", "lg");
  await expect(root).toHaveAttribute("data-short", "");
});

test("T-TH-06: at 1024 the inspector folds the rail panel (and says so); clearing the selection brings it back", async ({ page }) => {
  // The demo app's first load in the frame can take most of a minute on a cold daemon.
  test.setTimeout(120_000);
  await open(page, { width: 1024, height: 700 });
  await focusInvoices(page);
  await page.getByTestId("rail-screens").click();
  const panel = page.getByTestId("rail-panel");
  await expect(panel).toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("editor-panel")).toBeVisible();

  await selectStatusHeader(page);
  await expect(page.getByTestId("editor-inspector")).toBeVisible();
  await expect(panel).toHaveAttribute("data-state", "closed");
  await expect(panel).toHaveAttribute("data-folded-by", "inspector");
  await expect(page.getByTestId("rail-fold-note")).toHaveText("Screens panel hidden to make room. Close the inspector to bring it back.");
  // The rail button no longer reads as open: the panel is folded, not just covered.
  await expect(page.getByTestId("rail-screens")).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  await expect(panel).toHaveAttribute("data-state", "open");
  await expect(panel).not.toHaveAttribute("data-folded-by", /.*/);
  await expect(page.getByTestId("editor-panel")).toBeVisible();
  await expect(page.getByTestId("rail-fold-note")).toHaveText("");
});

test("T-TH-06: at 1440 both stay open", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await focusInvoices(page);
  await page.getByTestId("rail-screens").click();
  await selectStatusHeader(page);
  await expect(page.getByTestId("editor-inspector")).toBeVisible();
  await expect(page.getByTestId("rail-panel")).toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("editor-panel")).toBeVisible();
});

type Seen = { kind: string; name: string; pseudo: string | null; target: string };

/** Every animation that runs anywhere in the document from now for `ms`, by identity (each counted once). */
function watchAnimations(page: Page, ms: number): Promise<Seen[]> {
  return page.evaluate(
    (ms) =>
      new Promise<Seen[]>((resolve) => {
        const seen = new Map<Animation, Seen>();
        const t0 = performance.now();
        const tick = () => {
          const all = new Set([...document.getAnimations(), ...document.documentElement.getAnimations({ subtree: true })]);
          for (const a of all) {
            if (seen.has(a) || a.playState !== "running") continue;
            const eff = a.effect as KeyframeEffect | null;
            const t = eff?.target as Element | null | undefined;
            seen.set(a, {
              kind: a instanceof CSSTransition ? "transition" : a instanceof CSSAnimation ? "animation" : "web",
              name: a instanceof CSSTransition ? a.transitionProperty : a instanceof CSSAnimation ? a.animationName : String(a.id),
              pseudo: eff?.pseudoElement ?? null,
              target: t ? `${t.tagName.toLowerCase()}${t.getAttribute("data-testid") ? `[${t.getAttribute("data-testid")}]` : ""}.${String(t.className)}` : "",
            });
          }
          if (performance.now() - t0 < ms) requestAnimationFrame(tick);
          else resolve([...seen.values()]);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

test("T-TH-07: a theme switch is one 220 ms crossfade of the window, and nothing transitions its own colour", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+Comma");
  await page.getByTestId("editor-settings-tab-appearance").click();
  const light = page.getByTestId("editor-settings-theme-light");
  await light.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  // Let the first switch (and initial background check badge roll) settle.
  await page.waitForTimeout(1200);

  const watching = watchAnimations(page, 500);
  await page.getByTestId("editor-settings-theme-dark").click();
  const seen = await watching;
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const list = seen.map((s) => `${s.kind}:${s.name}${s.pseudo ?? ""} on ${s.target}`).join(" | ");
  const colour =
    /^(?:all|color|background|background-color|border-color|border(?:-\w+)?-color|outline-color|fill|stroke|box-shadow|caret-color|text-decoration-color)$/;
  expect(
    seen.filter((s) => s.kind === "transition" && colour.test(s.name)),
    `no colour transitions: ${list}`,
  ).toEqual([]);
  expect(seen.length, `exactly one animation, the view transition: ${list}`).toBe(1);
  expect(seen[0]!.pseudo ?? "", list).toContain("view-transition-old(root)");
  // MO-TH-1: the old theme fades out over 220 ms, linear.
  const timing = await page.evaluate(() => {
    const css = Array.from(document.styleSheets).flatMap((s) => {
      try {
        return Array.from(s.cssRules);
      } catch {
        return [];
      }
    });
    const rule = css.find((r) => r instanceof CSSStyleRule && r.selectorText.includes("::view-transition-old(root)")) as CSSStyleRule | undefined;
    return rule ? { duration: rule.style.animationDuration, easing: rule.style.animationTimingFunction } : null;
  });
  expect(timing).not.toBeNull();
  // The CSSOM serialises 220ms as "0.22s".
  const ms = (v: string) => (v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000);
  expect(ms(timing!.duration)).toBe(220);
  expect(timing!.easing).toBe("linear");
});

test.describe("forced colours", () => {
  test.use({ forcedColors: "active" });

  test("T-TH-08: the selection ring is a solid outline, the aura a still outline that says working; axe passes", async ({ page }) => {
    test.setTimeout(180_000);
    hold!.hold();
    try {
      await open(page);
      await selectStatusHeader(page);
      const ring = page.getByTestId("editor-sel");
      expect(await ring.evaluate((n) => getComputedStyle(n).outlineStyle)).toBe("solid");

      const lines = readFileSync(join(app, RUN_REL), "utf8").split(/\r?\n/);
      const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
      expect(at).toBeGreaterThan(0);
      const selection = { src: `${RUN_REL}:${at}:11`, component: "InvoiceTable", tag: "th", text: "Status" };
      await page.evaluate(([prompt, selection]) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt, selection } })), [
        "Forced colours hold",
        selection,
      ] as const);
      const aura = page.getByTestId("editing-live");
      await expect(aura).toHaveAttribute("data-state", "open", { timeout: 5000 });
      await expect(aura).toBeVisible();
      const look = await aura.evaluate((n) => ({
        name: getComputedStyle(n).animationName,
        before: getComputedStyle(n, "::before").animationName,
        outline: getComputedStyle(n).outlineStyle,
      }));
      expect(look.name).toBe("none");
      expect(look.before).toBe("none");
      expect(look.outline).not.toBe("none");

      const r = await new AxeBuilder({ page })
        .include('[data-testid="project-island"]')
        .include('[data-testid="people-island"]')
        .include('[data-testid="editor-side"]')
        .include('[data-testid="editor-inspector"]')
        .analyze();
      const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    } finally {
      hold!.release();
    }
  });
});

/** Returns non-null bounding boxes of currently visible elements matching `selector`. */
async function boxOf(page: Page, selector: string) {
  const loc = page.locator(selector).first();
  if ((await loc.count()) === 0) return null;
  if (!(await loc.isVisible().catch(() => false))) return null;
  return loc.boundingBox();
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return a.x < b.x + b.width - 1 && a.x + a.width - 1 > b.x && a.y < b.y + b.height - 1 && a.y + a.height - 1 > b.y;
}

test("T-TH-05 & MO-TH-2/4/6: no island overlap across sizes, Share/zoom collapse into ⋯ at 1024, minimap clears inspector, safe-area exists", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, { width: 1440, height: 900 });

  // DOM contract (V3-12): [data-testid=safe-area] (or editor-safe-area) exists on screen during normal sessions.
  await expect(page.getByTestId("safe-area")).toHaveCount(1);

  // Tokens: 14px island radius and --sh-isl shadow token present on chrome islands.
  const tokens = await page.getByTestId("project-island").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { radius: cs.borderTopLeftRadius, shIsl: cs.getPropertyValue("--sh-isl").trim() };
  });
  expect(tokens.radius).toBe("14px");
  expect(tokens.shIsl.length).toBeGreaterThan(0);

  // At 1440: open Screens, select table header (opens Inspector) and open Minimap (M) -> minimap must clear inspector.
  await focusInvoices(page);
  await page.getByTestId("rail-screens").click();
  await selectStatusHeader(page);
  await page.keyboard.press("m");
  await expect(page.getByTestId("editor-minimap")).toBeVisible();

  const checkNoOverlaps = async (tag: string) => {
    const names = ["project-island", "people-island", "editor-side", "editor-inspector", "composer", "editor-minimap"];
    const boxes: Array<[string, { x: number; y: number; width: number; height: number }]> = [];
    for (const id of names) {
      const b = await boxOf(page, `[data-testid="${id}"]:not([data-hidden]):not([hidden])`);
      if (b && b.width > 0 && b.height > 0) boxes.push([id, b]);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i]![1], boxes[j]![1]), `${tag}: ${boxes[i]![0]} overlaps ${boxes[j]![0]}`).toBe(false);
      }
    }
  };
  await checkNoOverlaps("1440-all-open");

  // MO-TH-4: shrink to 1024 -> Share & zoom fold into ⋯ (editor-more), camera re-aims selection, composer >= 280 / <= 420.
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(page.getByTestId("editor")).toHaveAttribute("data-size", "md");
  await expect(page.getByTestId("editor-more")).toBeVisible();
  await expect(page.getByTestId("editor-share")).toHaveCount(0);
  await expect(page.getByTestId("editor-zoom-pct")).toHaveCount(0);
  await page.waitForTimeout(450);
  await checkNoOverlaps("1024-folded");

  // Opening ⋯ opens a menu with Zoom and Share items.
  await page.getByTestId("editor-more").click();
  const moreMenu = page.getByTestId("editor-more-menu");
  await expect(moreMenu).toBeVisible();
  await expect(moreMenu.getByRole("menuitem", { name: /Share/i })).toBeVisible();
  await expect(moreMenu.getByRole("menuitem", { name: /Fit all/i })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("MO-TH-1 & MO-TH-5: OS-theme crossfade, dark veil under sheets, and short-window section fold", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, { width: 1280, height: 900 });

  // Under System theme, switching OS prefers-color-scheme triggers one 220ms view-transition crossfade.
  const watching = watchAnimations(page, 500);
  await page.emulateMedia({ colorScheme: "dark" });
  const seen = await watching;
  expect(
    seen.some((s) => (s.pseudo ?? "").includes("view-transition-old(root)")),
    `expected view-transition crossfade on OS change`,
  ).toBe(true);

  // Dark veil under Settings sheet: scrim must stay dark (never light --ink mixed white wash).
  await page.keyboard.press("ControlOrMeta+Comma");
  const scrim = page.locator(".ed-sheet-layer > .e-scrim");
  await expect(scrim).toBeVisible();
  const bg = await scrim.evaluate((el) => getComputedStyle(el).backgroundColor);
  const srgb = bg.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
  const rgb = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  const maxCh = srgb ? Math.max(+srgb[1]!, +srgb[2]!, +srgb[3]!) * 255 : rgb ? Math.max(+rgb[1]!, +rgb[2]!, +rgb[3]!) : 255;
  expect(maxCh, `dark scrim should be dark, got ${bg}`).toBeLessThan(60);
  await page.keyboard.press("Escape");

  // Short window (MO-TH-5): crossing height < 760 folds Design tab sections cleanly.
  await focusInvoices(page);
  await selectStatusHeader(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByTestId("editor")).toHaveAttribute("data-short", "");
  // V3-12 › Window sizes, height under 760 (#1355): every section folds to a header that stays on screen, closed.
  const heads = ["layout", "spacing", "margin", "type", "colour", "border"].map((s) => page.getByTestId(`editor-design-${s}-head`));
  for (const h of heads) {
    await expect(h).toBeVisible();
    await expect(h).toHaveAttribute("aria-expanded", "false");
  }
  const text = page.getByTestId("editor-design-text");
  await expect(text.locator("> .v-sh")).toBeVisible();
  await expect(text.getByLabel("Replace text")).toBeHidden();
  await expect(page.getByTestId("editor-design-a11y").locator("> .v-sh")).toBeVisible();
  // One open at a time: opening Spacing, then Type, leaves only Type open; opening Text folds Type.
  await heads[1]!.click();
  await expect(heads[1]!).toHaveAttribute("aria-expanded", "true");
  await heads[3]!.click();
  await expect(heads[3]!).toHaveAttribute("aria-expanded", "true");
  await expect(heads[1]!).toHaveAttribute("aria-expanded", "false");
  await text.locator("> .v-sh").click();
  await expect(text.getByLabel("Replace text")).toBeVisible();
  await expect(heads[3]!).toHaveAttribute("aria-expanded", "false");
  // And opening a Fold again folds Text.
  await heads[0]!.click();
  await expect(heads[0]!).toHaveAttribute("aria-expanded", "true");
  await expect(text.getByLabel("Replace text")).toBeHidden();
  for (const h of heads) await expect(h).toBeVisible();
});

test("T-TH-04 & T-TH-09: full-editor visuals and Axe across 1440/1280/1024 light and dark with inspector, panel, menu, and card open", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const dir = process.env.INSPA_POLISH_DIR;
  // Each open() is an editor at rest, with no rail panel: the open panel survives a reload (Rail.tsx,
  // `inspa:open-panel`), so the Screens panel the 1440 Axe pass opens would come back over the frame headers at 1024.
  await page.addInitScript(() => {
    try {
      localStorage.removeItem("inspa:open-panel");
    } catch {
      // Storage blocked: the rail starts closed anyway.
    }
  });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 1024, height: 700 },
      { width: 1280, height: 720 },
    ]) {
      await open(page, size);
      const tag = `p11-${scheme}-${size.width}x${size.height}`;
      const shot = await page.screenshot({ path: dir ? join(dir, `${tag}.png`) : info.outputPath(`${tag}.png`) });
      expect(shot.byteLength).toBeGreaterThan(2000);
    }

    // T-TH-09: Axe at 1440 & 1024 with inspector, rail panel, menu, and composer card open.
    for (const width of [1440, 1024]) {
      await open(page, { width, height: 900 });
      // The panel opens first, so ⇧2 fits Invoices beside it rather than under it (the Status column was covered).
      if (width === 1440) await page.getByTestId("rail-screens").click();
      await focusInvoices(page, width === 1440);
      await selectStatusHeader(page);
      await page.getByTestId("composer").locator("textarea").focus();
      await page.getByTestId("editor-project").click();
      await expect(page.getByTestId("project-menu")).toBeVisible();
      const r = await new AxeBuilder({ page })
        .include('[data-testid="project-island"]')
        .include('[data-testid="people-island"]')
        .include('[data-testid="editor-side"]')
        .include('[data-testid="editor-inspector"]')
        .include('[data-testid="composer"]')
        .include('[data-testid="project-menu"]')
        .analyze();
      const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(
        bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
        `${scheme} ${width}`,
      ).toEqual([]);
      await page.keyboard.press("Escape");
    }
  }
});
