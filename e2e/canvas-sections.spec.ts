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

test("canvas sections: 2 screens → section → move it → reload keeps the layout", async ({ page }) => {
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

  // /settings is selected after + Screen; Shift+click the / screen's title adds it.
  await page.locator('[data-testid="canvas-screen"][data-route="/"]').getByTestId("canvas-screen-title").click({ modifiers: ["Shift"], position: { x: 8, y: 8 } });
  await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(2);
  await expect(page.getByTestId("canvas-arrange")).toContainText("2 selected");

  await menuClick(page.getByRole("button", { name: "+ Section" }), "canvas-insert");
  const name = page.getByLabel("Section name");
  await name.fill("Onboarding");
  await name.press("Enter");
  const section = page.getByTestId("canvas-section");
  await expect(section).toHaveAttribute("data-name", "Onboarding");
  await expect.poll(() => saved().sections?.map((s) => [s.name, s.screens.length]), { timeout: 10_000 }).toEqual([["Onboarding", 2]]);
  const before = saved();

  // Zoom to fit shows the whole section; drag it by its label: both screens move with it.
  await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
  const label = page.getByTestId("canvas-section-label");
  const box = (await label.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => saved().sections?.[0]?.x ?? before.sections![0]!.x, { timeout: 10_000 }).toBeGreaterThan(before.sections![0]!.x);
  const after = saved();
  const dx = after.sections![0]!.x - before.sections![0]!.x;
  const dy = after.sections![0]!.y - before.sections![0]!.y;
  expect(dy).toBeGreaterThan(0);
  for (const s of before.screens) {
    const now = after.screens.find((x) => x.id === s.id)!;
    expect([now.x - s.x, now.y - s.y]).toEqual([dx, dy]);
  }

  // Reload: the section and layout come back from .inspa/workspace.json.
  await page.reload();
  await expect(page.getByTestId("canvas-section")).toHaveAttribute("data-name", "Onboarding", { timeout: 30_000 });
  await expect(page.getByTestId("canvas-section")).toContainText("2 screens");
  await expect(screens).toHaveCount(2);
  expect(saved()).toEqual(after);
});
