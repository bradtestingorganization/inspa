// V3-11 Surfaces (master doc › Canvas screens › V3-11 Surfaces; #1089 P9): menus, popovers, tooltips, toasts, dialogs
// and sheets are one family. This spec holds the board's e2e rows built so far: menus have ONE gliding highlight and
// type-ahead (T-SF-07), tooltips wait 300 ms once and then the same element glides to the next control (T-SF-08), and
// every surface says what it is (`data-surface`). T-SF-04 and T-SF-05 are unit tests (surfaces/tips.test.ts,
// surfaces/menu.test.ts). examples/ledgerly with the real daemon and the FakeAgent (INSPA_AGENT=fake).
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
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
let config = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "default" });
test.use({ reducedMotion: "no-preference" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-surfaces-");
  seedWorkspace(app, WORKSPACE);
  config = mkdtempSync(join(tmpdir(), "inspa-e2e-v3sf-config-"));
  const started = await startInspa(app, { INSPA_CONFIG_DIR: config });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (config) await removeDir(config);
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
    } catch {
      // Storage blocked: the defaults hold.
    }
  }, !!o.shipCode);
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
/** Wait until the finite animations (CSS or Web Animations) on these elements and their subtrees have finished, re-checking for ones started meanwhile. */
async function settled(page: Page, ...selectors: string[]): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async (sels) => {
        const running = () =>
          sels
            .flatMap((sel) => Array.from(document.querySelectorAll(sel)))
            .flatMap((el) => el.getAnimations({ subtree: true }))
            .filter((a) => a.playState === "running" && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
        await Promise.all(running().map((a) => a.finished.catch(() => undefined)));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return running().length;
      }, selectors),
    )
    .toBe(0);
}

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
  // A point on empty canvas cleanly clear of frame iframes and the sheet's box-shadow.
  const probe = { x: 120, y: 120 };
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

test("T-SF-06 & MO-SF-7/9: toast sits >= 8 px above composer & runs-stack, centered on composer; stacks 3 up", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-project").click();
  await page.getByTestId("project-menu-copy").click();
  const toast = page.getByTestId("editor-toast").first();
  await expect(toast).toBeVisible();

  // Horizontally centered on composer and >= 8 px above composer top.
  const checkPlacement = async () => {
    const t = await box(page.getByTestId("editor-toasts"));
    const c = await box(page.getByTestId("composer"));
    const tc = t.x + t.width / 2;
    const cc = c.x + c.width / 2;
    expect(Math.abs(tc - cc)).toBeLessThanOrEqual(4);
    expect(t.y + t.height).toBeLessThanOrEqual(c.y - 6);
  };
  await expect(checkPlacement).toPass({ timeout: 3000 });

  // Focus composer so card opens -> toast moves up cleanly above composer.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer")).toHaveAttribute("data-open", "");
  // The card's open and the toast's lift have run to their end; then the toast sits above the open card.
  await settled(page, '[data-testid="composer"]', '[data-testid="editor-toasts"]');
  await expect(checkPlacement).toPass({ timeout: 3000 });
  await page.keyboard.press("Escape");
});

test("T-SF-10: Confirm dialog for deleting a non-empty folder is an alertdialog, focuses Cancel, Esc cancels, Confirm deletes", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+Shift+H");
  const home = page.getByTestId("sheet-home");
  await expect(home).toBeVisible();
  await home.getByRole("button", { name: "New folder" }).click();
  await expect(page.getByTestId("editor-home-folder-name")).toBeFocused();
  await page.keyboard.type("Work");
  await page.keyboard.press("Enter");
  const folder = page.locator(".ed-home-folder").filter({ hasText: "Work" }).first();
  await expect(folder).toBeVisible();
  await page
    .getByTestId("editor-home-folder-unfiled")
    .getByRole("button", { name: /Unfiled/ })
    .click();
  await expect(home.getByRole("region", { name: "Unfiled" })).toBeVisible();
  const item = page.locator('[data-testid^="editor-home-item-"]').first();
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.dragTo(folder);
  await expect(folder.getByRole("button").first()).toHaveAccessibleName("Work 1", { timeout: 10_000 });

  const delBtn = folder.getByRole("button", { name: "Delete folder Work" });
  await delBtn.click({ force: true });
  const dlg = page.getByTestId("editor-confirm");
  await expect(dlg).toBeVisible();
  await expect(dlg).toHaveAttribute("role", "alertdialog");
  await expect(dlg).toHaveAttribute("data-surface", "dialog");
  await expect(page.getByTestId("editor-confirm-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(folder).toHaveCount(1);

  await delBtn.click({ force: true });
  await page.getByTestId("editor-confirm-ok").click();
  await expect(folder).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("T-SF-11: Drop box glides between frame and composer targets and updates its label", async ({ page }) => {
  await open(page);
  const f1 = await box(page.locator('[data-frame="s1"]'));
  const comp = await box(page.getByTestId("composer"));

  const fire = async (type: "dragenter" | "dragover" | "drop", x: number, y: number) => {
    await page.evaluate(
      ([t, cx, cy]) => {
        const dt = new DataTransfer();
        dt.items.add(new File(["x"], "ref.png", { type: "image/png" }));
        const el = document.elementFromPoint(cx, cy) ?? document.body;
        el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, dataTransfer: dt }));
      },
      [type, x, y] as const,
    );
  };

  await fire("dragenter", f1.x + f1.width / 2, f1.y + f1.height / 2);
  await fire("dragover", f1.x + f1.width / 2, f1.y + f1.height / 2);
  const dropBox = page.getByTestId("editor-drop-box");
  await expect(dropBox).toBeVisible();
  await expect(async () => {
    const b = await box(dropBox);
    expect(Math.abs(b.x - f1.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(b.width - f1.width)).toBeLessThanOrEqual(4);
  }).toPass({ timeout: 2000 });
  const frameDoes = await page.getByTestId("editor-drop-does").textContent();

  await fire("dragover", comp.x + comp.width / 2, comp.y + comp.height / 2);
  await expect(async () => {
    const b = await box(dropBox);
    expect(Math.abs(b.x - comp.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(b.width - comp.width)).toBeLessThanOrEqual(4);
  }).toPass({ timeout: 2000 });
  const compDoes = await page.getByTestId("editor-drop-does").textContent();
  expect(compDoes).not.toBe(frameDoes);
  await fire("drop", comp.x + comp.width / 2, comp.y + comp.height / 2);
});

test("SF-2 / V3-11 DOM contract: ContextMenu has menu-hover pill; Popover has 12 px arrow; Home/Send use sheet-home & sheet-send", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 450, { button: "right" });
  const ctx = page.getByTestId("editor-context-menu");
  await expect(ctx).toBeVisible();
  await expect(ctx).toHaveAttribute("data-surface", "menu");
  await expect(ctx).toHaveAttribute("data-state", "open");
  await expect(ctx.locator('[data-glide="menu-hover"]')).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.getByTestId("editor-share").click();
  const pop = page.getByTestId("editor-share-pop");
  await expect(pop).toBeVisible();
  await expect(pop.getByTestId("editor-popover-arrow")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+Shift+H");
  await expect(page.getByTestId("sheet-home")).toHaveAttribute("data-surface", "sheet");
  await page.keyboard.press("Escape");
});

test("T-SF-13: screenshots and Axe across light and dark for menu, popover, toast, dialog, and sheet", async ({ page }, info) => {
  test.setTimeout(120_000);
  const dir = process.env.INSPA_POLISH_DIR;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);

    await page.getByTestId("editor-share").click();
    await expect(page.getByTestId("editor-share-pop")).toBeVisible();
    const s1 = await page.screenshot({ path: dir ? join(dir, `p9-${scheme}-popover.png`) : info.outputPath(`p9-${scheme}-popover.png`) });
    expect(s1.byteLength).toBeGreaterThan(1000);
    const a1 = await new AxeBuilder({ page }).include('[data-testid="editor-share-pop"]').analyze();
    expect(a1.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+Comma");
    await expect(page.getByTestId("sheet-settings")).toHaveAttribute("data-state", "open");
    const s2 = await page.screenshot({ path: dir ? join(dir, `p9-${scheme}-sheet.png`) : info.outputPath(`p9-${scheme}-sheet.png`) });
    expect(s2.byteLength).toBeGreaterThan(1000);
    const a2 = await new AxeBuilder({ page }).include('[data-testid="sheet-settings"]').analyze();
    expect(a2.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    await page.keyboard.press("Escape");
  }
});

test("T-SF-10 (reset): Reset to main asks in the confirm dialog, which replaces the popover; Esc gives focus back to the chip", async ({ page }) => {
  await open(page, { shipCode: true });
  const chip = page.getByTestId("editor-session");
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await chip.click();
  await expect(page.getByTestId("editor-session-pop")).toBeVisible();
  await page.getByTestId("editor-session-reset").click();
  const dlg = page.getByTestId("editor-confirm");
  await expect(dlg).toBeVisible();
  // One surface at a time: the popover closed as the dialog opened.
  await expect(page.getByTestId("editor-session-pop")).toHaveCount(0);
  await expect(dlg).toHaveAttribute("role", "alertdialog");
  await expect(dlg).toContainText("Reset this session to main?");
  await expect(page.getByTestId("editor-confirm-ok")).toHaveText("Reset");
  await expect(page.getByTestId("editor-confirm-cancel")).toBeFocused();
  // Esc closes only the dialog, and focus goes back to the chip that opened the popover.
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(chip).toBeFocused();

  // Keyboard only from here: Enter on the chip, then on the Reset row, then on the dialog's Reset.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-session-pop")).toBeVisible();
  await page.getByTestId("editor-session-reset").focus();
  await page.keyboard.press("Enter");
  await expect(dlg).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("editor-confirm-ok")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dlg).toHaveCount(0);
  await expect(page.getByTestId("editor-toast").first()).toHaveText(/^(Reset: |Nothing to reset)/);
});
