// Playwright project `canvas` (derived from this file, see e2e/projects.mjs): canvas home view (#327): add /settings → drag → reload keeps it → double-click → edit → Esc; starts `inspa` itself
//
// E2E for the canvas home view (#327): open the demo → the canvas shows `/` → add /settings →
// drag it by its title bar → reload → the position is kept (.inspa/workspace.json) →
// double-click it → the editor opens on /settings → change the sidebar brand inline with the
// fake agent → Esc → the canvas is back and the /settings screen shows the change.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, menuClick, readText, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(tmp);
  const started = await startInspa(tmp, {}, { screenshots: true });
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const workspaceFile = () => join(tmp, ".inspa", "workspace.json");
const savedScreens = (): Array<{ route: string; x: number; y: number }> => {
  try {
    return JSON.parse(readFileSync(workspaceFile(), "utf8")).screens;
  } catch {
    return [];
  }
};

test("canvas → add /settings → drag → reload keeps it → double-click → edit → Esc → canvas shows the change", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(tmp, "src", "layout", "Sidebar.tsx");
  expect(readFileSync(file, "utf8")).toContain(">Ledgerly<");

  // Wide enough that the editor's Desktop (1280px) frame fits next to the side panels.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);
  await expect(screens.first()).toHaveAttribute("data-route", "/");

  // + Screen from the Pages list.
  await menuClick(page.getByRole("combobox", { name: "Page to add" }), "canvas-insert");
  await page.getByRole("option", { name: "/settings", exact: true }).click();
  await menuClick(page.getByRole("button", { name: "+ Screen" }), "canvas-insert");
  await expect(screens).toHaveCount(2);
  const settings = page.locator('[data-testid="canvas-screen"][data-route="/settings"]');
  await expect.poll(() => savedScreens().map((s) => s.route), { timeout: 10_000 }).toEqual(["/", "/settings"]);
  const before = savedScreens().find((s) => s.route === "/settings")!;

  // Drag it by its title bar.
  const title = settings.getByTestId("canvas-screen-title");
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height / 2 + 80, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => savedScreens().find((s) => s.route === "/settings")?.y ?? before.y, { timeout: 10_000 }).toBeGreaterThan(before.y);
  const moved = savedScreens().find((s) => s.route === "/settings")!;
  expect(moved.x).toBeGreaterThan(before.x);

  // Reload: the layout comes back from .inspa/workspace.json.
  await page.reload();
  await expect(screens).toHaveCount(2, { timeout: 30_000 });
  expect(savedScreens().find((s) => s.route === "/settings")).toMatchObject({ x: moved.x, y: moved.y });

  // Double-click opens the editor on /settings.
  await settings.locator(".ip-screen-shield").dblclick();
  const app = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 30_000 }), 60_000);
  await expect(page.getByTestId("current-route")).toHaveText("/settings", { timeout: 15_000 });

  const brand = app.getByText("Ledgerly", { exact: true });
  await expect(async () => {
    await brand.click();
    await expect(page.getByTestId("selection-chip")).toContainText("Sidebar.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await brand.dblclick();
  await expect(brand).toHaveAttribute("contenteditable", /plaintext-only|true/, { timeout: 10_000 });
  await page.keyboard.type("Ledgerly HQ");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect.poll(() => readText(file), { timeout: 60_000 }).toContain(">Ledgerly HQ<");

  // Esc with nothing selected (focus in the Inspa UI, not the app) goes back to the canvas.
  await page.getByTestId("session-name").click();
  await page.keyboard.press("Escape"); // clears the selection
  await page.keyboard.press("Escape"); // back to the canvas
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 10_000 });
  await expect(screens).toHaveCount(2);
  const shot = page.frameLocator('iframe[title="Screen /settings"]');
  await expect(shot.getByText("Ledgerly HQ", { exact: true })).toBeVisible({ timeout: 30_000 });
});
