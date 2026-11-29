// Playwright project `editor-frame-states` (derived from this file, see e2e/projects.mjs): FR-3 the state chip and menu
// in the new editor (#560, master doc › E04 Frames, anatomy callout 2) on examples/ledgerly, behind ?editor=2:
//   1. the chip reads the state showing and how many states there are ("Data 5": live data, Ledgerly's declared Empty
//      and Error, then the held Loading and Request error);
//   2. the menu lists them From fixtures, the current one marked, then Pin / Spread (disabled until FR-10 / FR-7);
//   3. picking Empty changes only that frame (it renders "No invoices yet"; the neighbour is unchanged), is saved, and
//      survives a reload;
//   4. → then ← cycle the selected frame's states;
//   5. Escape closes the menu and focus goes back to the chip.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Frame, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices copy",
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
};

// Polish evidence: INSPA_E2E_VIDEO=1 records each test.
if (process.env.INSPA_E2E_VIDEO) test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-states-");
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

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const chip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-state");
const menu = (page: Page) => page.getByTestId("editor-frame-state-menu");
const saved = () =>
  JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; dataState?: string }>;
  };

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
}

async function appFrame(page: Page, id: string): Promise<Frame> {
  const el = frame(page, id).locator("iframe.ed-app");
  await expect(el).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
  const f = await (await el.elementHandle())!.contentFrame();
  expect(f).toBeTruthy();
  return f!;
}

test("the state chip lists the app's fixture states and switches one frame only", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  // Ledgerly declares ?state=empty|error once a frame says inspa:ready: Data, Empty, Error, Loading, Request error.
  await expect(chip(page, "s1")).toHaveText(/^Data\s*5$/, { timeout: 30_000 });
  await expect(chip(page, "s1").locator(".c")).toHaveText("5");

  await chip(page, "s1").click();
  const m = menu(page);
  await expect(m).toBeVisible();
  await expect(m.locator('[data-group="fixtures"] .v-gh')).toHaveText("From fixtures");
  await expect(m.locator('[role="menuitemradio"]')).toHaveText([/Data/, /Empty/, /Error/, /Loading/, /Request error/]);
  await expect(m.locator('[role="menuitemradio"][aria-checked="true"]')).toHaveText(/Data/);
  // No thumbnails from the engine yet (#440): each row shows the loading fill, never a made-up picture.
  await expect(m.locator(".v-tn--loading")).toHaveCount(5);
  await expect(m.locator('[data-item="pin"]')).toHaveAttribute("aria-disabled", "true");
  await expect(m.locator('[data-item="spread"]')).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({ path: test.info().outputPath("state-menu.png") });

  // Escape closes it and focus goes back to the chip.
  await page.keyboard.press("Escape");
  await expect(m).toHaveCount(0);
  await expect(chip(page, "s1")).toBeFocused();

  // Pick Empty: only s1 changes.
  await chip(page, "s1").click();
  await menu(page).locator('[data-item="empty"]').click();
  await expect(chip(page, "s1")).toHaveText(/^Empty\s*5$/);
  await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/);
  await expect(frame(page, "s1").locator("iframe.ed-app")).toHaveAttribute("src", /[?&]state=empty/);
  await expect((await appFrame(page, "s1")).getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
  await expect((await appFrame(page, "s2")).getByText("No invoices yet")).toHaveCount(0);
  await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.dataState).toBe("empty");
  expect(saved().screens.find((s) => s.id === "s2")?.dataState).toBeUndefined();

  // It survives a reload.
  await open(page);
  await expect(chip(page, "s1")).toHaveText(/^Empty\s*5$/, { timeout: 30_000 });
  await expect((await appFrame(page, "s1")).getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
});

test("→ and ← cycle the selected frame's states", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/, { timeout: 30_000 });
  const h = await frame(page, "s2").getByTestId("editor-frame-header").boundingBox();
  await page.mouse.click(h!.x + 20, h!.y + 11);
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await page.keyboard.press("ArrowRight");
  await expect(chip(page, "s2")).toHaveText(/^Empty\s*5$/);
  await page.keyboard.press("ArrowRight");
  await expect(chip(page, "s2")).toHaveText(/^Error\s*5$/);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/);
  // ← from the first wraps round to the last.
  await page.keyboard.press("ArrowLeft");
  await expect(chip(page, "s2")).toHaveText(/^Request error\s*5$/);
  await page.keyboard.press("ArrowRight");
  await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/);
  await expect.poll(() => saved().screens.find((s) => s.id === "s2")?.dataState).toBeUndefined();
});
