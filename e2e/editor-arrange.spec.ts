// Arrange by flow respects hand-moved frames (master doc › E05 Flow, FR-15 "Respect"; #742), on the Ledgerly demo with
// INSPA_EDITOR=2 and INSPA_AGENT=fake:
//   1. A frame moved by hand since the last arrange stays put when Arrange by flow runs again, and the toast says so.
//   2. The canvas menu then offers Rearrange everything, which moves it into its place too; ⌘Z takes that back in one
//      step, to where the hand put it.
//   3. A canvas with no frame moved by hand has no Rearrange everything.
// The arrange itself (order, glide, undo) is e2e/editor-connectors.spec.ts's "Arrange by flow (FR-15)".
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Scattered, and out of flow order: Dashboard → Invoices → Customers.
const screen = (id: string, route: string, label: string, x: number, y: number) => ({
  id,
  route,
  label,
  viewport: "desktop",
  x,
  y,
  w: 1280,
  h: 800,
});
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    screen("s1", "/dashboard", "Dashboard", 0, 0),
    screen("s2", "/invoices", "Invoices", 2900, 1400),
    screen("s3", "/customers", "Customers", 1500, 2400),
  ],
  sections: [],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
};
const START = { s1: [0, 0], s2: [2900, 1400], s3: [1500, 2400] };
const ARRANGED = { s1: [0, 0], s2: [1360, 0], s3: [2720, 0] };

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-arrange-respect-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app, { INSPA_EDITOR: "2" });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const places = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame]")).map((f) => [
        f.dataset.frame,
        [parseFloat(f.style.left), parseFloat(f.style.top)],
      ]),
    ),
  );

/** A point on the empty canvas: no frame, island or connector under it. */
const emptyPoint = (page: Page) =>
  page.evaluate(() => {
    for (let y = 120; y < innerHeight - 120; y += 40)
      for (let x = 120; x < innerWidth - 120; x += 40) {
        const el = document.elementFromPoint(x, y) as HTMLElement | null;
        if (el && (el.dataset.testid === "editor-canvas" || el.dataset.testid === "editor-world")) return { x, y };
      }
    throw new Error("no empty canvas point");
  });

async function openCanvasMenu(page: Page) {
  const at = await emptyPoint(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: "right" });
  return page.getByRole("menu");
}

async function savedPlaces(): Promise<Record<string, number[]>> {
  const r = await fetch(new URL("/api/workspace", baseUrl));
  const { workspace } = (await r.json()) as { workspace: { screens: { id: string; x: number; y: number }[] } };
  return Object.fromEntries(workspace.screens.map((s) => [s.id, [s.x, s.y]]));
}

test("a frame moved by hand stays on the next arrange; Rearrange everything moves it, ⌘Z puts it back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await page.mouse.move(720, 880);
  expect(await places(page)).toEqual(START);

  // No frame moved by hand yet: no Rearrange everything.
  let menu = await openCanvasMenu(page);
  await expect(menu.getByRole("menuitem", { name: /Arrange by flow/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Rearrange everything/ })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: /Arrange by flow/ }).click();
  await expect.poll(() => places(page)).toEqual(ARRANGED);
  await expect.poll(savedPlaces).toEqual(ARRANGED);

  // Move Customers by hand, by its header.
  await page.keyboard.press("Shift+Digit1");
  const head = (await page.locator('[data-frame="s3"]').getByTestId("editor-frame-header").boundingBox())!;
  await page.mouse.move(head.x + 20, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 20, head.y + head.height / 2 + 80, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await places(page)).s3).not.toEqual(ARRANGED.s3);
  const byHand = (await places(page)).s3!;
  await expect.poll(async () => (await savedPlaces()).s3).toEqual(byHand);

  // Arrange by flow again: Customers stays where the hand put it, and the toast says so.
  menu = await openCanvasMenu(page);
  await menu.getByRole("menuitem", { name: /Arrange by flow/ }).click();
  await expect(page.getByText("Already arranged by flow · 1 frame you moved stays")).toBeVisible();
  expect((await places(page)).s3).toEqual(byHand);

  // Rearrange everything is offered now, and moves it into its place.
  menu = await openCanvasMenu(page);
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Add a noteN",
    "Arrange by flow",
    "Rearrange everything",
    "Show all connectors⇧C",
    "Show hidden connectors",
    "Fit all⇧1",
  ]);
  await menu.getByRole("menuitem", { name: /Rearrange everything/ }).click();
  await expect.poll(() => places(page)).toEqual(ARRANGED);
  await expect(page.getByText("Rearranged everything")).toBeVisible();
  await expect.poll(savedPlaces).toEqual(ARRANGED);

  // Nothing is moved by hand any more: the menu is back to Arrange by flow alone.
  menu = await openCanvasMenu(page);
  await expect(menu.getByRole("menuitem", { name: /Rearrange everything/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // ⌘Z takes the rearrange back in one step: Customers goes back where the hand put it, and is moved by hand again.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await places(page)).s3).toEqual(byHand);
  await expect.poll(async () => (await savedPlaces()).s3).toEqual(byHand);
  menu = await openCanvasMenu(page);
  await expect(menu.getByRole("menuitem", { name: /Rearrange everything/ })).toBeVisible();
  await page.keyboard.press("Escape");
});
