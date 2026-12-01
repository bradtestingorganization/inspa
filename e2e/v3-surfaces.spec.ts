// V3-11 Surfaces (master doc › Canvas screens › V3-11 Surfaces; #1089 P9): menus, popovers, tooltips, toasts, dialogs
// and sheets are one family. This spec holds the board's e2e rows built so far: menus have ONE gliding highlight and
// type-ahead (T-SF-07), tooltips wait 300 ms once and then the same element glides to the next control (T-SF-08), and
// every surface says what it is (`data-surface`). T-SF-04 and T-SF-05 are unit tests (surfaces/tips.test.ts,
// surfaces/menu.test.ts). examples/ledgerly with the real daemon and the FakeAgent (INSPA_AGENT=fake).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "default" });
test.use({ reducedMotion: "no-preference" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-surfaces-");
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
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the defaults hold.
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
};

test("T-SF-07: the frame menu has one gliding highlight; ↓ ↓ moves it to the third row; Esc gives focus back", async ({ page }) => {
  await open(page);
  const header = page.locator('[data-frame="s1"]').getByTestId("editor-frame-header");
  await header.click({ button: "right", position: { x: 24, y: 10 } });
  const menu = page.getByTestId("editor-frame-menu");
  await expect(menu).toHaveAttribute("data-state", "open");
  await expect(menu).toHaveAttribute("data-surface", "menu");
  const pill = menu.locator('[data-glide="menu-hover"]');
  await expect(pill).toHaveCount(1);
  const rows = menu.locator('[role="menuitem"]:not([aria-disabled="true"])');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(2)).toBeFocused();
  await expect(async () => {
    const p = await box(pill);
    const r = await box(rows.nth(2));
    expect(Math.abs(p.y - r.y)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
  // Rows have no hover fill of their own: the pill is the highlight.
  await rows.nth(3).hover();
  const bg = await rows.nth(3).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(bg);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("T-SF-05 (e2e): type-ahead in an island menu jumps to the row that starts with the letters", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-project").click();
  const menu = page.getByTestId("project-menu");
  await expect(menu).toHaveAttribute("data-state", "open");
  await expect(menu).toHaveAttribute("data-surface", "menu");
  await page.keyboard.type("se");
  await expect(menu.getByRole("menuitem", { name: /^Settings/ })).toBeFocused();
  await page.keyboard.press("Escape");
});

test("T-SF-08: hovering the rail's Screens then Flows: one tooltip element; the second shows without the 300 ms wait and glides", async ({ page }) => {
  await open(page);
  const tip = page.getByTestId("editor-tooltip");
  const screens = await box(page.getByTestId("rail-screens"));
  const flows = await box(page.getByTestId("rail-flows"));
  await page.evaluate(() => {
    const w = window as unknown as { __tipAt?: number; __overAt?: number };
    document.querySelector('[data-testid="rail-screens"]')?.addEventListener("pointerover", () => (w.__overAt ??= performance.now()));
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="editor-tooltip"]')) w.__tipAt ??= performance.now();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.mouse.move(screens.x + screens.width / 2, screens.y + screens.height / 2);
  await expect(tip).toHaveText(/^Screens/);
  await expect(tip).toHaveAttribute("data-surface", "tooltip");
  const waited = await page.evaluate(() => {
    const w = window as unknown as { __tipAt?: number; __overAt?: number };
    return (w.__tipAt ?? 0) - (w.__overAt ?? 0);
  });
  expect(waited).toBeGreaterThanOrEqual(290);
  expect(waited).toBeLessThan(500);
  // The same element: mark it, move to Flows, and it is still the one there.
  await tip.evaluate((el) => (el.dataset.mark = "first"));
  await page.mouse.move(flows.x + flows.width / 2, flows.y + flows.height / 2, { steps: 3 });
  await expect(tip).toHaveText(/^Flows/, { timeout: 150 });
  await expect(tip).toHaveCount(1);
  await expect(tip).toHaveAttribute("data-mark", "first");
  await expect(tip).toHaveAttribute("data-instant", "");
});

test("T-SF-04 (e2e): keyboard focus shows a control's tooltip at once; Esc hides it", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-steps").focus();
  // Focus by script is not :focus-visible: Tab there, from the control before it.
  await page.getByTestId("editor-app-state").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("editor-steps")).toBeFocused();
  const tip = page.getByTestId("editor-tooltip");
  await expect(tip).toHaveText(/^History/, { timeout: 150 });
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
});

// ---- P9 part 2: sheets ----

/** The colour of the screen pixel at (x, y), from a screenshot of just that pixel. */
async function pixel(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!] as [number, number, number];
  }, png.toString("base64"));
}

test("T-SF-09: Settings is a sheet that keeps the canvas visible (no full scrim); Share is a popover, not a sheet", async ({ page }) => {
  await open(page);
  // A point on the canvas just left of where the sheet will sit.
  const probe = { x: 300, y: 450 };
  await page.mouse.click(720, 880);
  const before = await pixel(page, probe.x, probe.y);
  await page.keyboard.press("ControlOrMeta+Comma");
  const sheet = page.getByTestId("sheet-settings");
  await expect(sheet).toHaveAttribute("data-state", "open");
  await expect(sheet).toHaveAttribute("data-surface", "sheet");
  await expect(sheet).toHaveAttribute("role", "dialog");
  const after = await pixel(page, probe.x, probe.y);
  for (let i = 0; i < 3; i++) expect(Math.abs(after[i]! - before[i]!), `channel ${i}: ${before} → ${after}`).toBeLessThanOrEqual(255 * 0.1);
  // MO-SF-12: the Settings nav has one pill that glides to the picked section.
  const thumb = sheet.locator('[data-glide="nav-thumb"]');
  await expect(thumb).toHaveCount(1);
  const tab = page.getByTestId("editor-settings-tab-connections");
  await tab.click();
  await expect(async () => {
    const t = (await thumb.boundingBox())!;
    const b = (await tab.boundingBox())!;
    expect(Math.abs(t.y - b.y)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.getByTestId("editor-share").click();
  const share = page.getByTestId("editor-share-pop");
  await expect(share).toHaveAttribute("data-surface", "popover");
  await expect(page.locator('[data-surface="sheet"]')).toHaveCount(0);
});

test("T-SF-12 (part): toasts, the confirm dialog and sheets carry data-surface", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-project").click();
  await page.getByTestId("project-menu-copy").click();
  const toast = page.getByTestId("editor-toast").first();
  await expect(toast).toHaveAttribute("data-surface", "toast");
  await page.keyboard.press("?");
  await expect(page.getByTestId("editor-shortcuts-sheet")).toHaveAttribute("data-surface", "sheet");
});
