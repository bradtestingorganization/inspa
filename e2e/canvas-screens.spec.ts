// Playwright project `canvas-screens` (derived from this file, see e2e/projects.mjs): canvas screen settings (#328): duplicate a screen → Phone + Dark → both frames render accordingly; starts `inspa` itself
//
// E2E for canvas screen settings (#328): open the demo's canvas → Settings on `/` →
// Duplicate → set the copy to Phone + Dark → both frames render accordingly (the copy is a
// 390px-wide dark page, the original stays a 1280px light one) → the settings are saved in
// .inspa/workspace.json and come back after a reload.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-screens-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

type Saved = { id: string; viewport: string; w: number; theme?: string };
const saved = (): Saved[] => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")).screens;
  } catch {
    return [];
  }
};

const frameOf = (page: Page, i: number) => page.getByTestId("canvas-screen").nth(i).locator("iframe").contentFrame();

test("duplicate a screen, make the copy Phone + Dark, and both frames render accordingly", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);
  await expect(frameOf(page, 0).locator("body")).toBeVisible({ timeout: 30_000 });

  await menuClick(page.getByRole("button", { name: "Settings for /" }), "screen-more-s1"); // Ink v8: in the screen header's ⋯ menu
  const panel = page.getByRole("complementary", { name: "Screen settings" });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Duplicate screen" }).click();
  await expect(screens).toHaveCount(2);
  await expect.poll(() => saved().length, { timeout: 10_000 }).toBe(2);

  // The panel now edits the copy (the second screen).
  await panel.getByRole("button", { name: /^Screen viewport/ }).click();
  await page.getByRole("group", { name: "Screen viewport presets" }).getByRole("button", { name: "iPhone 14 390×844" }).click();
  // The theme list comes from the app's overlay once a frame has loaded.
  await expect(panel.getByLabel("Screen theme").locator("option", { hasText: "Dark" })).toHaveCount(1, { timeout: 30_000 });
  await panel.getByLabel("Screen theme").selectOption("dark");
  await expect(screens.nth(1)).toHaveAttribute("data-viewport", "phone");
  await expect(screens.nth(1)).toHaveAttribute("data-theme", "dark");

  // Selecting a screen no longer swaps in a live frame (that reloaded it): bring both into view, where they run live.
  await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
  const copy = frameOf(page, 1);
  const original = frameOf(page, 0);
  await expect(copy.locator("html")).toHaveAttribute("data-theme", "dark", { timeout: 30_000 });
  await expect.poll(() => copy.locator("body").evaluate(() => window.innerWidth), { timeout: 30_000 }).toBe(390);
  await expect.poll(() => original.locator("body").evaluate(() => window.innerWidth)).toBe(1280);
  await expect(original.locator("html")).not.toHaveAttribute("data-theme", "dark");

  await expect.poll(() => saved().map((s) => [s.viewport, s.w, s.theme ?? null]), { timeout: 10_000 }).toEqual([
    ["desktop", 1280, null],
    ["phone", 390, "dark"],
  ]);

  // Reload: the settings come back from .inspa/workspace.json and the copy is dark again.
  await page.reload();
  await expect(screens).toHaveCount(2, { timeout: 30_000 });
  await expect(screens.nth(1)).toHaveAttribute("data-viewport", "phone");
  await expect(frameOf(page, 1).locator("html")).toHaveAttribute("data-theme", "dark", { timeout: 30_000 });

  // #522: duplicate `/` again. Its right is now taken by the phone copy, so this copy lands in
  // free space (below), never over another screen.
  await menuClick(page.getByRole("button", { name: "Settings for /" }).first(), "screen-more-s1");
  await panel.getByRole("button", { name: "Duplicate screen" }).click();
  await expect(screens).toHaveCount(3);
  await expect.poll(() => saved().length, { timeout: 10_000 }).toBe(3);
  type Box = { x: number; y: number; w: number; h: number };
  const boxes = (JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")).screens as Box[]).map((s) => ({ x: s.x, y: s.y - 40, w: s.w, h: s.h + 40 }));
  const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(hit(boxes[i]!, boxes[j]!), `screens ${i} and ${j} overlap`).toBe(false);
});
