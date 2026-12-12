// #1256 (AU-7): the Screens panel, the rail, the zoom menu and the branch chip as master doc › V3-05 Islands and
// V3-06 Left sidebar draw them, and a quiet first open. examples/ledgerly with the real daemon and the FakeAgent
// (INSPA_AGENT=fake). The pure parts are unit tests: packages/editor/src/panels/screens.test.ts (filters, group
// labels) and libraryPreview.test.ts (preview props).
//
// 1. Screens shows "In flow order · n" and exactly the filters All, Changed, Drafts, Problems.
// 2. A row's click fits its frame with ≥ 64 px clear inside the safe area on every side (MO-LS-16).
// 3. The rail buttons expose aria-pressed; the Checks icon stays visible beside its count.
// 4. The zoom menu's right edge is the share island's (±1 px).
// 5. With "I ship code" on in a git repo, the chip reads the branch ("invoices-polish").
// 6. First open, Library included, logs no TypeError from a Library preview; "Needs data" reads at ≥ 4.5:1 in light and dark.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2880, y: 0, w: 1280, h: 800 },
  ],
};
const BRANCH = "invoices-polish";
const MARGIN = 64;
const SAFE = 24;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-isl-scr-");
  // A design's branch, as V3-05 › 11 draws it.
  execFileSync("git", ["checkout", "-q", "-b", BRANCH], { cwd: app });
  // Ledgerly is all on-token since #1464 (an auto margin is no longer a finding), so test 3's Checks badge needs one
  // real off-token value to count, as checks-first-open.spec.ts gives it. Committed, so the tree stays clean.
  appendFileSync(join(app, "src/layout/Sidebar.css"), "\n.sidebar__help {\n  margin-bottom: 13px;\n}\n");
  execFileSync("git", ["commit", "-q", "-am", "an off-token value for Checks", "--no-gpg-sign"], { cwd: app });
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app, { INSPA_AGENT: "fake" });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page, o: { shipCode?: boolean } = {}) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.addInitScript((ship) => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
      if (ship) localStorage.setItem("inspa.editor.shipCode", "1");
      else localStorage.removeItem("inspa.editor.shipCode");
    } catch {
      // Storage blocked: the defaults hold.
    }
  }, !!o.shipCode);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId("editor-handoff")).toBeVisible({ timeout: 15_000 });
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
};

/** A box once it stops moving (the camera's spring has settled). */
async function settled(l: Locator) {
  let last = "";
  for (let i = 0; i < 60; i++) {
    const b = await box(l);
    const now = [b.x, b.y, b.width, b.height].map((n) => n.toFixed(1)).join(",");
    if (now === last) return b;
    last = now;
    await l.page().waitForTimeout(100);
  }
  return box(l);
}

test("1: Screens shows its flow-order group with a count and exactly All, Changed, Drafts, Problems", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+1");
  const panel = page.getByTestId("editor-panel");
  await expect(panel).toHaveAttribute("data-panel", "screens");
  const filters = panel.locator('[data-testid^="screens-filter-"]');
  await expect(filters).toHaveCount(4);
  expect(await filters.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")))).toEqual([
    "screens-filter-all",
    "screens-filter-changed",
    "screens-filter-drafts",
    "screens-filter-problems",
  ]);
  await expect(filters.first()).toHaveText("All");
  await expect(panel.getByTestId("screens-list").locator(".v-gh").first()).toHaveText("In flow order · 3");
  // Drafts with none: its own empty line, and no Drafts group in All.
  await panel.getByTestId("screens-filter-drafts").click();
  await expect(panel.getByTestId("screens-filter-drafts")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByTestId("screens-none")).toContainText("No drafts");
  await panel.getByTestId("screens-filter-all").click();
  await info.attach("screens-panel.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("2: a Screens row's click fits its frame with at least 64 px clear inside the safe area", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+1");
  const panel = page.getByTestId("editor-panel");
  await expect(panel).toHaveAttribute("data-panel", "screens");
  for (const name of ["Customers", "Dashboard"]) {
    const row = panel.getByTestId("screens-row").filter({ hasText: name });
    const id = await row.getAttribute("data-frame-id");
    await row.click();
    const fr = page.locator(`.ed-fr[data-frame="${id}"]`);
    const f = await settled(fr);
    const side = await box(page.getByTestId("editor-side"));
    const vw = 1440;
    const insp = page.getByTestId("editor-inspector");
    const inspOpen = (await insp.count()) > 0 && ["open", "opening"].includes((await insp.getAttribute("data-state")) ?? "");
    const right = inspOpen ? (await box(insp)).x : vw;
    const composer = page.getByTestId("composer");
    const bottom = (await composer.count()) && (await composer.isVisible()) ? (await box(composer)).y : 900;
    const islands = await box(page.getByTestId("project-island"));
    // Every side: the safe area (chrome + 24) plus the 64 px margin, a pixel of slack; the top keeps the header lane.
    expect(f.x, `${name} left`).toBeGreaterThanOrEqual(side.x + side.width + SAFE + MARGIN - 1);
    expect(f.x + f.width, `${name} right`).toBeLessThanOrEqual(right - SAFE - MARGIN + 1);
    expect(f.y - 28, `${name} top`).toBeGreaterThanOrEqual(islands.y + islands.height + SAFE + MARGIN - 1);
    expect(f.y + f.height, `${name} bottom`).toBeLessThanOrEqual(bottom - SAFE - MARGIN + 1);
    // Fitted, not centred at the old zoom: one of the two axes is tight (within 2 px of the margin).
    const gaps = [f.x - (side.x + side.width + SAFE + MARGIN), right - SAFE - MARGIN - (f.x + f.width)];
    const vgaps = [f.y - 28 - (islands.y + islands.height + SAFE + MARGIN), bottom - SAFE - MARGIN - (f.y + f.height)];
    expect(Math.min(...gaps, ...vgaps), `${name} fitted`).toBeLessThan(3);
  }
  await info.attach("row-fit.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("3: the rail buttons expose aria-pressed; the Checks icon stays visible beside its count", async ({ page }, info) => {
  await open(page);
  const buttons = page.getByTestId("editor-rail").locator('button[data-testid^="rail-"]');
  expect(await buttons.count()).toBeGreaterThanOrEqual(6);
  for (const v of await buttons.evaluateAll((els) => els.map((e) => e.getAttribute("aria-pressed")))) expect(v).toBe("false");
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("rail-screens")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("rail-layers")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("rail-screens")).toHaveAttribute("aria-pressed", "false");

  const checks = page.getByTestId("rail-checks");
  const count = page.getByTestId("rail-checks-count");
  await expect(count).toBeVisible({ timeout: 45_000 });
  await expect(checks).toHaveAttribute("aria-label", /, \d+ issues?$/);
  const icon = checks.locator("svg").first();
  await expect(icon).toBeVisible();
  const ib = await box(icon);
  const cb = await box(count);
  // The badge sits at the corner: the glyph's centre and most of its area are clear of it.
  const ox = Math.max(0, Math.min(ib.x + ib.width, cb.x + cb.width) - Math.max(ib.x, cb.x));
  const oy = Math.max(0, Math.min(ib.y + ib.height, cb.y + cb.height) - Math.max(ib.y, cb.y));
  expect((ox * oy) / (ib.width * ib.height)).toBeLessThan(0.25);
  const hit = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid="rail-checks-count"]') != null,
    [ib.x + ib.width / 2, ib.y + ib.height / 2],
  );
  expect(hit, "the badge covers the icon's centre").toBe(false);
  await info.attach("rail.png", { body: await page.getByTestId("editor-side").screenshot(), contentType: "image/png" });
});

test("4: the zoom menu's right edge is the share island's", async ({ page }, info) => {
  await open(page);
  await page.getByTestId("editor-zoom-pct").click();
  const menu = page.getByTestId("editor-zoom-menu");
  await expect(menu).toHaveAttribute("data-state", "open");
  const m = await settled(menu);
  const isl = await box(page.getByTestId("people-island"));
  const pct = await box(page.getByTestId("editor-zoom-pct"));
  expect(Math.abs(m.x + m.width - (isl.x + isl.width))).toBeLessThanOrEqual(1);
  // Still 6 px below its button.
  expect(Math.abs(m.y - (pct.y + pct.height + 6))).toBeLessThanOrEqual(1);
  await info.attach("zoom-menu.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("5: with I ship code on in a git repo, the chip reads the branch name", async ({ page }, info) => {
  await open(page, { shipCode: true });
  const chip = page.getByTestId("editor-session");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(BRANCH, { timeout: 15_000 });
  await expect(chip).not.toContainText("Design session");
  await info.attach("branch-chip.png", { body: await page.getByTestId("project-island").screenshot(), contentType: "image/png" });
});

test("6: first open, Library included, logs no TypeError from a Library preview", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page);
  await page.keyboard.press("ControlOrMeta+4");
  const panel = page.getByTestId("editor-panel");
  await expect(panel).toHaveAttribute("data-panel", "library");
  await expect(panel.getByTestId("library-components")).toBeVisible({ timeout: 30_000 });
  const card = panel.locator(".v-libc").filter({ hasText: "InvoiceTable" });
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  // Every preview on screen has loaded (lazy iframes) and rendered, or one has already logged its TypeError: wait for
  // that state itself, not a fixed sleep (scripts/lint-e2e-sleeps.mjs).
  await expect
    .poll(
      async () => {
        if (errors.some((e) => /TypeError/.test(e))) return true;
        const frames = await panel.locator("iframe.ed-lib-pv").elementHandles();
        for (const h of frames) {
          if (!(await h.isVisible())) continue;
          const f = await h.contentFrame();
          const ready = await f
            ?.evaluate(() => document.readyState === "complete" && !!document.body && document.body.querySelector(":not(script)") != null)
            .catch(() => false);
          if (!ready) return false;
        }
        return true;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await info.attach("library.png", { body: await page.screenshot(), contentType: "image/png" });
  expect(errors.filter((e) => /TypeError/.test(e))).toEqual([]);
  // A card that can't preview says "Needs data" at ≥ 4.5:1 in both themes (POL-Feel; the preview box is white in both).
  const note = card.getByTestId("library-needs-data");
  await expect(note).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const ratio = await note.evaluate((e) => {
      const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      const lum = (c: number[]) => {
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
      };
      const s = getComputedStyle(e);
      const [a, b] = [lum(rgb(s.color)), lum(rgb(s.backgroundColor))];
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    expect(ratio, `Needs data contrast in ${scheme}`).toBeGreaterThanOrEqual(4.5);
  }
});
