// Playwright project `editor-shell` (derived from this file, see e2e/projects.mjs): the new editor's shell (#312,
// master doc › E00 Editor overhaul and C03 Canvas) on examples/ledgerly, behind its switch:
//   1. `?editor=2` opens @inspa/editor: the canvas fills the window edge to edge, the project island sits 12 px from
//      the top-left corner and the people island 12 px from the top-right; the project island says the project, that
//      its app is running and how many steps the session has.
//   2. The step counter opens History under the project island; Escape closes it and gives focus back.
//   3. Settings › New editor is kept in the browser: with it on, `/` opens the new editor; the inspa menu's "Use the
//      classic editor" turns it off and the classic canvas opens again.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-shell-");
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

async function viewport(page: Page) {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

test("?editor=2: the canvas is the whole window and the two islands sit 12 px from their corners", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const editor = page.getByTestId("editor");
  await expect(editor).toBeVisible({ timeout: 30_000 });
  // Nothing of the classic shell.
  await expect(page.getByTestId("canvas-space")).toHaveCount(0);

  const vp = await viewport(page);
  const canvas = await box(page.getByTestId("editor-canvas"));
  expect(canvas).toEqual({ x: 0, y: 0, width: vp.width, height: vp.height });

  const project = page.getByTestId("project-island");
  const people = page.getByTestId("people-island");
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
  await expect(page.getByTestId("editor-steps")).toHaveAttribute("aria-label", "History, no steps");
  await expect(page.getByTestId("editor-project")).not.toHaveText("");
  const p = await box(project);
  expect(p.x).toBe(12);
  expect(p.y).toBe(12);
  const q = await box(people);
  expect(vp.width - (q.x + q.width)).toBe(12);
  expect(q.y).toBe(12);
  // As drawn in E07 (SH-7, SH-13): both islands are 40 px, a 4 px inset round 32 px buttons.
  expect(p.height).toBe(40);
  expect(q.height).toBe(40);
  await expect(page.getByTestId("editor-handoff")).toHaveText("Hand off");
});

test("the step counter opens History under the project island; Escape closes it and gives focus back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const counter = page.getByTestId("editor-steps");
  await expect(counter).toBeVisible({ timeout: 30_000 });
  await counter.click();
  const history = page.getByRole("dialog", { name: "History" });
  await expect(history).toBeVisible();
  await expect(page.getByTestId("editor-history-empty")).toBeVisible();
  const h = await box(history);
  expect(h.x).toBe(12);
  expect(h.y).toBe(64);
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);
  await expect(counter).toBeFocused();
});

test("Settings › New editor is kept in the browser, and the inspa menu goes back to the classic editor", async ({ page }) => {
  await page.goto(new URL("/", baseUrl).toString());
  await page.evaluate(() => localStorage.setItem("inspa.editor", "2"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("editor-mark").click();
  await page.getByRole("menuitem", { name: "Use the classic editor" }).click();
  await expect(page.getByTestId("canvas-space")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("inspa.editor"))).toBe("1");
});
