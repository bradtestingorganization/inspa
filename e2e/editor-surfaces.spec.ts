// Playwright project `editor-surfaces`: the new editor's transient surfaces (#585, master doc › E12 Surfaces) on
// examples/ledgerly, behind `?editor=2`:
//   1. A right-click on the empty canvas opens the menu at the pointer, with only what the canvas can do (Add a note N,
//      Arrange by flow, Show all connectors ⇧C, Show hidden connectors, Fit all ⇧1);
//      typing filters it, ↵ runs the item, and ⇧1 does the same without the menu (SF-3).
//   2. Esc closes only the top surface: with an island popover open under the menu, Esc closes the menu and the
//      popover stays; a second Esc closes the popover and focus goes back to its button (keyboard only).
//   3. A second right-click replaces the menu (one of each kind); a press outside closes it.
//   4. No git words in the menu.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-surfaces-");
  seedWorkspace(app);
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
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
}

/** A point on the empty canvas (not on a frame, an island or the rail) with room for the menu to open right and down. */
async function emptyPoint(page: Page): Promise<{ x: number; y: number }> {
  // Zoom out so the fitted frames leave empty canvas around them.
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+Minus");
  await page.waitForTimeout(100);
  const p = await page.evaluate(() => {
    for (let x = 360; x < window.innerWidth - 320; x += 20) {
      for (let y = 120; y < window.innerHeight - 200; y += 20) {
        const el = document.elementFromPoint(x, y);
        if (el && el.closest("[data-testid=editor-canvas]") && !el.closest(".ed-fr, .ed-note, .ed-isl, .ed-pop, .ed-rail")) return { x, y };
      }
    }
    return null;
  });
  if (!p) throw new Error("no empty canvas point");
  return p;
}

/** A contextmenu event on the canvas itself at a window point, as the keyboard's menu key or a right-click sends. */
async function contextAt(page: Page, x: number, y: number) {
  await page.getByTestId("editor-canvas").evaluate(
    (el, at) => {
      el.dispatchEvent(new MouseEvent("contextmenu", { clientX: at.x, clientY: at.y, button: 2, bubbles: true, cancelable: true }));
    },
    { x, y },
  );
}

test("right-click on empty canvas: menu at the pointer, type to filter, ↵ runs, same key without it", async ({ page }) => {
  await open(page);
  const at = await emptyPoint(page);
  await page.mouse.click(at.x, at.y, { button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toBeVisible();
  const b = await menu.boundingBox();
  expect(b && Math.abs(b.x - at.x) <= 1 && Math.abs(b.y - at.y) <= 1, `menu at ${JSON.stringify(b)} vs ${JSON.stringify(at)}`).toBeTruthy();
  expect(Math.round(b!.width)).toBe(248);
  // Only items the canvas can do: none shown disabled.
  await expect(menu.getByRole("menuitem")).toHaveText(["Add a noteN", "Arrange by flow", "Show all connectors⇧C", "Show hidden connectors", "Fit all⇧1"]);
  await expect(menu.locator("[aria-disabled], :disabled")).toHaveCount(0);
  await expect(menu).not.toContainText(/\b(commit|branch|PR|main|push|pull)\b/i);
  const row = await page.getByTestId("editor-ctx-fit").boundingBox();
  expect(Math.round(row!.height)).toBe(28);

  // Typing filters; a miss says so; Backspace widens again.
  await page.keyboard.type("zz");
  await expect(menu.getByRole("menuitem")).toHaveCount(0);
  await expect(menu).toContainText("Nothing matches");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("fit");
  await expect(menu.getByRole("menuitem")).toHaveCount(1);

  // ↵ runs Fit all: the zoomed-out camera fits the frames again.
  const world = page.getByTestId("editor-world");
  const transform = () => world.evaluate((el) => (el as HTMLElement).style.transform);
  const zoomedOut = await transform();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect.poll(transform).not.toBe(zoomedOut);
  const fitted = await transform();
  // Move the camera, then the menu's Fit all and ⇧1 without the menu land on the same camera.
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, 300);
  await expect.poll(transform).not.toBe(fitted);
  await contextAt(page, at.x, at.y);
  await expect(menu).toBeVisible();
  await page.keyboard.type("fit");
  await page.keyboard.press("Enter");
  await expect.poll(transform).toBe(fitted);
  await page.mouse.wheel(0, 300);
  await expect.poll(transform).not.toBe(fitted);
  await page.keyboard.press("Shift+Digit1");
  await expect.poll(transform).toBe(fitted);
});

// Canvas notes (E05 FR-16, #742): N puts a note under the pointer, anchored to the frame there; it moves with the
// frame (live while dragged, and in the saved layout), keeps its text and anchor across a reload, and the canvas
// menu's Add a note does the same. An empty note goes when it loses focus.
test("canvas notes: N adds one anchored to its frame, it moves with the frame and survives a reload; Add a note from the menu", async ({ page }) => {
  await open(page);
  const frame = page.getByTestId("editor-frame").first();
  const id = await frame.getAttribute("data-frame");
  const fb = (await frame.boundingBox())!;
  await page.mouse.move(fb.x + 40, fb.y + 40);
  await page.keyboard.press("n");
  const note = page.getByTestId("editor-note");
  await expect(note).toHaveCount(1);
  await expect(note).toHaveAttribute("data-anchor", id!);
  const text = note.getByRole("textbox", { name: "Note" });
  await expect(text).toBeFocused();
  // Typing n in the note types it: N does not add another.
  await page.keyboard.type("Check the totals on narrow screens");
  await expect(note).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(text).not.toBeFocused();
  const nb = (await note.boundingBox())!;
  expect(Math.abs(nb.x - (fb.x + 40)) <= 2 && Math.abs(nb.y - (fb.y + 40)) <= 2, `note at ${JSON.stringify(nb)}`).toBe(true);

  // Drag the frame by its header: the note follows while the pointer is down, and stays with it once dropped.
  const head = (await frame.getByTestId("editor-frame-header").boundingBox())!;
  await page.mouse.move(head.x + 20, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 20, head.y + head.height / 2 + 60, { steps: 6 });
  await page.mouse.move(head.x + 20, head.y + head.height / 2 + 120, { steps: 6 });
  const mid = (await note.boundingBox())!;
  expect(mid.y - nb.y, "the note follows the drag live").toBeGreaterThan(60);
  await page.mouse.up();
  const fb2 = (await frame.boundingBox())!;
  await expect.poll(async () => Math.round(((await note.boundingBox())!.y - fb2.y) * 10) / 10).toBeCloseTo(nb.y - fb.y, 0);

  // A reload reads the note from the layout: same text, same frame, same place on it.
  await page.waitForTimeout(500);
  await open(page);
  const again = page.getByTestId("editor-note");
  await expect(again).toHaveCount(1, { timeout: 30_000 });
  await expect(again).toHaveAttribute("data-anchor", id!);
  await expect(again.getByRole("textbox", { name: "Note" })).toHaveValue("Check the totals on narrow screens");
  const f3 = (await page.locator(`[data-frame="${id}"]`).boundingBox())!;
  const n3 = (await again.boundingBox())!;
  const zoom = f3.width / fb.width;
  expect(
    Math.abs(n3.x - f3.x - 40 * zoom) <= 3 && Math.abs(n3.y - f3.y - 40 * zoom) <= 3,
    `reloaded note at ${JSON.stringify(n3)} on ${JSON.stringify(f3)}`,
  ).toBe(true);

  // The canvas menu's Add a note: a free note where it was opened; left empty, it goes when it loses focus.
  const at = await emptyPoint(page);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await page
    .getByTestId("editor-context-menu")
    .getByRole("menuitem", { name: /Add a note/ })
    .click();
  await expect(page.getByTestId("editor-note")).toHaveCount(2);
  const fresh = page.locator('[data-testid="editor-note"]:not([data-anchor])');
  await expect(fresh.getByRole("textbox", { name: "Note" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-note")).toHaveCount(1);
});

test("Esc closes only the top surface, and focus goes back to its opener", async ({ page }) => {
  await open(page);
  const at = await emptyPoint(page);
  // Keyboard only: focus the project button and open its popover with Enter.
  await page.getByTestId("editor-project").focus();
  await page.keyboard.press("Enter");
  const pop = page.getByTestId("editor-project-pop");
  await expect(pop).toBeVisible();
  // A context menu over it (the keyboard's context-menu key fires the same event as a right-click).
  await contextAt(page, at.x, at.y);
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(pop).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pop).toBeHidden();
  await expect(page.getByTestId("editor-project")).toBeFocused();
});

test("a second menu replaces the first; a press outside closes it", async ({ page }) => {
  await open(page);
  const at = await emptyPoint(page);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(page.getByTestId("editor-context-menu")).toBeVisible();
  // A second one, below the first: it replaces it.
  await contextAt(page, at.x + 40, at.y + 80);
  await expect(page.getByTestId("editor-context-menu")).toHaveCount(1);
  const b = await page.getByTestId("editor-context-menu").boundingBox();
  expect(Math.abs(b!.x - (at.x + 40))).toBeLessThanOrEqual(1);
  await page.mouse.click(at.x, at.y + 160);
  await expect(page.getByTestId("editor-context-menu")).toHaveCount(0);
});
