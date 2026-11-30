// Playwright project `canvas-sections` (derived from this file, see e2e/projects.mjs): canvas sections (#330): 2 screens → Shift+click → + Section "Onboarding" → drag it → reload keeps it; starts `inspa` itself
//
// E2E for canvas sections (#330): open the demo → add /settings → Shift+click both screens →
// + Section, name it "Onboarding" → drag the section by its label → both screens moved with it →
// reload → the section, its name and the layout are kept (.inspa/workspace.json).
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, reveal, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-sections-");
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

interface Saved {
  screens: Array<{ id: string; route: string; x: number; y: number }>;
  sections?: Array<{ id: string; name: string; x: number; y: number; screens: string[] }>;
}
const saved = (): Saved => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  } catch {
    return { screens: [] };
  }
};

test("canvas screens are free frames: no section to draw or wrap in; a screen moves alone and the layout survives a reload", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);

  // The kit Select (#1051) from the keyboard: Enter opens, Escape closes, arrows + Enter choose.
  const pageToAdd = page.getByRole("combobox", { name: "Page to add" });
  await reveal(pageToAdd, "canvas-insert"); // Ink v8: in the dock's Insert menu
  await pageToAdd.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  const focused = page.locator('[role="option"]:focus');
  await expect(focused).toHaveCount(1);
  for (let i = 0; i < 10 && (await focused.innerText()).replace("✓", "").trim() !== "/settings"; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(pageToAdd).toContainText("/settings");
  await menuClick(page.getByRole("button", { name: "+ Screen" }), "canvas-insert");
  await expect(screens).toHaveCount(2);
  await expect.poll(() => saved().screens.length, { timeout: 10_000 }).toBe(2);

  // Screen groups are gone (master doc, E00): no Section tool, no + Section, no Wrap in section, no section on the canvas.
  await expect(page.getByTestId("canvas-section-tool")).toHaveCount(0);
  await page.locator('[data-testid="canvas-screen"][data-route="/"]').getByTestId("canvas-screen-title").click({ modifiers: ["Shift"], position: { x: 8, y: 8 } });
  await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(2);
  await expect(page.getByTestId("canvas-arrange")).toContainText("2 selected");
  await expect(page.getByRole("button", { name: "Wrap in section" })).toHaveCount(0);
  await expect(page.getByTestId("canvas-section")).toHaveCount(0);
  expect(saved().sections ?? []).toEqual([]);

  // A screen moves by its title bar, alone; reload keeps where it is.
  await page.getByTestId("canvas-screen-title").first().click({ position: { x: 8, y: 8 } });
  const before = saved();
  const title = page.locator('[data-testid="canvas-screen"][data-route="/settings"]').getByTestId("canvas-screen-title");
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  const was = before.screens.find((s) => s.route === "/settings")!;
  await expect.poll(() => saved().screens.find((s) => s.route === "/settings")?.x ?? was.x, { timeout: 10_000 }).toBeGreaterThan(was.x);
  const after = saved();
  expect(after.screens.find((s) => s.route === "/")).toEqual(before.screens.find((s) => s.route === "/"));
  await page.reload();
  await expect(screens).toHaveCount(2, { timeout: 30_000 });
  expect(saved()).toEqual(after);
});
