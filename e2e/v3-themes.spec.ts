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
async function focusInvoices(page: Page) {
  const frame = page.locator('[data-frame="s2"]');
  await frame.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+Digit2");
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
  // Let the first switch (and the tab's own movement) settle.
  await page.waitForTimeout(600);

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
