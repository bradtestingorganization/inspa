// Playwright project `editor-islands`: the new editor's two top islands to E07 (#404, master doc › E07 Islands, SH-7
// to SH-17, and E14's SY-1 keys) on examples/ledgerly, behind `?editor=2`:
//   1. Both islands sit 12 px from their corners and are 40 px tall.
//   2. Every popover opens from its button; Escape closes it and gives focus back; a press outside closes it.
//   3. ⇧H toggles History and ⌘⇧M switches Simple and Pro, and neither fires while a text field has focus.
//   4. Tab walks mark → name → status → session → History → depth → Share → Hand off (solo: no presence).
//   5. ⌘\ hides both islands and brings them back.
//   6. The mark winds with a (fake) working agent, and is still with reduced motion.
//   7. Over #376's free frames: with a frame selected the keys still work, ⌘\ hides the zoom island too, a space typed
//      in the Share email stays (the canvas's Space pan leaves text fields alone), and popovers sit above the frames.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-islands-");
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

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
  // Pro, so the session chip is there (the depth is remembered per project in this browser).
  await page.getByTestId("editor-depth-pro").click();
}

test("both islands: 12 px from their corners, 40 px tall", async ({ page }) => {
  await open(page);
  const width = await page.evaluate(() => window.innerWidth);
  const p = await box(page.getByTestId("project-island"));
  const q = await box(page.getByTestId("people-island"));
  expect([p.x, p.y, p.height]).toEqual([12, 12, 40]);
  expect([width - (q.x + q.width), q.y, q.height]).toEqual([12, 12, 40]);
  for (const id of ["editor-mark", "editor-project", "editor-session", "editor-steps", "editor-share", "editor-handoff"]) {
    expect((await box(page.getByTestId(id))).height, id).toBe(32);
  }
  expect((await box(page.getByTestId("editor-project").locator("b"))).width).toBeLessThanOrEqual(180);
});

test("each popover opens from its button; Escape gives focus back; a press outside closes it", async ({ page }) => {
  await open(page);
  const pops: Array<[string, string]> = [
    ["editor-mark", "editor-menu"],
    ["editor-project", "editor-project-pop"],
    ["editor-app-state", "editor-status-pop"],
    ["editor-session", "editor-session-pop"],
    ["editor-steps", "editor-history"],
    ["editor-share", "editor-share-pop"],
  ];
  for (const [button, pop] of pops) {
    await page.getByTestId(button).click();
    await expect(page.getByTestId(pop)).toBeVisible();
    await expect(page.getByTestId(button)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(pop)).toHaveCount(0);
    await expect(page.getByTestId(button)).toBeFocused();
    await page.getByTestId(button).click();
    await expect(page.getByTestId(pop)).toBeVisible();
    await page.mouse.click(720, 600);
    await expect(page.getByTestId(pop)).toHaveCount(0);
  }
  await page.getByTestId("editor-mark").click();
  await expect(page.getByRole("menuitem", { name: /Keyboard shortcuts/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Use the classic editor" })).toBeVisible();
});

test("⇧H and ⌘⇧M work, and do not fire while a text field has focus", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-canvas").click();
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("editor-history")).toBeVisible();
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("editor-history")).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(page.getByTestId("editor-depth-simple")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("editor-session")).toHaveCount(0);
  await expect(page.getByTestId("editor-handoff")).toHaveText("Make it real");
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(page.getByTestId("editor-depth-pro")).toHaveAttribute("aria-checked", "true");

  await page.getByTestId("editor-share").click();
  const email = page.getByTestId("editor-share-email");
  await email.focus();
  await page.keyboard.press("Shift+H");
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(email).toHaveValue("H");
  await expect(page.getByTestId("editor-history")).toHaveCount(0);
  await expect(page.getByTestId("editor-share-pop")).toBeVisible();
  await expect(page.getByTestId("editor-depth-pro")).toHaveAttribute("aria-checked", "true");
});

test("Tab walks the islands in order", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-mark").focus();
  const order = ["editor-project", "editor-app-state", "editor-session", "editor-steps", "editor-depth-pro", "editor-share", "editor-handoff"];
  for (const id of order) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id), `Tab to ${id}`).toBeFocused();
  }
});

test("⌘\\ hides both islands and brings them back", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect(page.getByTestId("project-island")).toBeHidden();
  await expect(page.getByTestId("people-island")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect(page.getByTestId("project-island")).toBeVisible();
  await expect(page.getByTestId("people-island")).toBeVisible();
});

test("over the frames: the keys work with a frame selected, a space stays in the Share email, popovers sit on top", async ({ page }) => {
  await open(page);
  const frames = page.getByTestId("editor-frame");
  // The seeded workspace has one screen: one frame, fitted to the window.
  await expect(frames.first()).toBeVisible({ timeout: 30_000 });
  const first = await box(frames.nth(0));
  await page.mouse.click(first.x + first.width / 2, first.y + first.height / 2);
  await expect(frames.nth(0)).toHaveAttribute("data-selected", "");

  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("editor-history")).toBeVisible();
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("editor-history")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(page.getByTestId("editor-depth-simple")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(page.getByTestId("editor-depth-pro")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ControlOrMeta+Backslash");
  for (const id of ["project-island", "people-island", "editor-navigator"]) await expect(page.getByTestId(id), id).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Backslash");
  for (const id of ["project-island", "people-island", "editor-navigator"]) await expect(page.getByTestId(id), id).toBeVisible();
  await expect(frames.nth(0)).toHaveAttribute("data-selected", "");

  // Zoom in until the frames run under the people island, then open Share over them.
  for (let i = 0; i < 4; i++) await page.keyboard.press("ControlOrMeta+Equal");
  await page.getByTestId("editor-share").click();
  const pop = page.getByTestId("editor-share-pop");
  await expect(pop).toBeVisible();
  const email = page.getByTestId("editor-share-email");
  await email.click();
  await page.keyboard.type("a b");
  await expect(email).toHaveValue("a b");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-space", "");

  const onTop = await pop.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const under = Array.from(document.querySelectorAll("[data-testid=editor-frame]")).some((f) => {
      const b = f.getBoundingClientRect();
      return b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
    });
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { under, hit: !!hit && el.contains(hit) };
  });
  expect(onTop).toEqual({ under: true, hit: true });
});

const spiral = (page: Page) =>
  page
    .getByTestId("editor-mark")
    .locator(".ed-mark-spiral")
    .evaluate((el) => {
      const s = getComputedStyle(el);
      return { animation: s.animationName, stroke: s.stroke };
    });

test("the mark winds while an agent works, and is ink at rest", async ({ page }) => {
  // The e2e default is reduced motion (playwright.config.ts); the turn shows only without it.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  expect((await spiral(page)).animation).toBe("none");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("inspa:agent", { detail: "working" })));
  await expect(page.getByTestId("editor-mark")).toHaveAttribute("aria-label", "inspa menu: an agent is working");
  const working = await spiral(page);
  expect(working.animation).toBe("ed-turn");
  expect(working.stroke).toContain("url(");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("inspa:agent", { detail: "idle" })));
  expect((await spiral(page)).animation).toBe("none");
});

test("reduced motion: a working agent's mark is a still spark ring", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("inspa:agent", { detail: "working" })));
  await expect(page.getByTestId("editor-mark")).toHaveAttribute("aria-label", "inspa menu: an agent is working");
  const still = await spiral(page);
  expect(still.animation).toBe("none");
  expect(still.stroke).toContain("url(");
});
