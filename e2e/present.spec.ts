// Playwright project `present` (derived from this file, see e2e/projects.mjs): flows and Present (#331): link 3 screens → ⌘K Present flow → no overlay in the frame → step through → Esc; starts `inspa` itself
//
// E2E for flows and Present mode (#331): open the demo → add /invoices and /settings → Link
// / → /invoices → /settings (arrows on the canvas, a flow in .inspa/workspace.json) → name it
// in the Flows panel → ⌘K "Present flow…" → the frame has no overlay elements at all → the app
// is clickable (Help opens), Lock blocks clicks → → / progress bar step through the flow →
// Esc back to the canvas.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-present-");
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
  screens: Array<{ id: string; route: string }>;
  flows?: Array<{ id: string; name: string; screens: string[] }>;
}
const saved = (): Saved => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  } catch {
    return { screens: [] };
  }
};

test("flows and Present: link 3 screens → present → no overlay → step through → Esc back", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);
  for (const route of ["/invoices", "/settings"]) {
    await menuClick(page.getByRole("combobox", { name: "Page to add" }), "canvas-insert");
    await page.getByRole("option", { name: route, exact: true }).click();
    await menuClick(page.getByRole("button", { name: "+ Screen" }), "canvas-insert");
  }
  await expect(screens).toHaveCount(3);
  await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");

  // Link / → /invoices → /settings: arrows on the canvas, one flow saved.
  const screenAt = (route: string) => page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`);
  // Link is in the outline row's More menu.
  const outline = page.getByTestId("canvas-outline");
  const linkFrom = async (route: string) => {
    const row = outline.locator(`[data-testid="outline-screen"][data-screen="${await screenAt(route).getAttribute("data-screen")}"]`);
    await row.hover();
    await row.getByRole("button", { name: /^More actions for/ }).click();
    await page.getByRole("menuitem", { name: "Link to the next screen" }).click();
  };
  await linkFrom("/");
  await expect(page.getByTestId("canvas-linking")).toBeVisible();
  await screenAt("/invoices").getByTestId("canvas-screen-title").click({ position: { x: 8, y: 8 } });
  await linkFrom("/invoices");
  await screenAt("/settings").getByTestId("canvas-screen-title").click({ position: { x: 8, y: 8 } });
  await expect(page.getByTestId("flow-arrow")).toHaveCount(2);
  const routeOf = (id: string) => saved().screens.find((s) => s.id === id)?.route;
  await expect.poll(() => saved().flows?.map((f) => f.screens.map(routeOf)), { timeout: 10_000 }).toEqual([["/", "/invoices", "/settings"]]);

  // Name it in the Flows panel.
  await outline.getByRole("tab", { name: "Flows" }).click();
  const name = page.getByLabel("Flow name");
  await name.fill("Checkout");
  await name.press("Enter");
  await expect.poll(() => saved().flows?.[0]?.name, { timeout: 10_000 }).toBe("Checkout");

  // ⌘K → Present flow… Checkout.
  await page.getByTestId("canvas-space").focus();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("option", { name: /Present flow… Checkout/ }).click();
  const present = page.getByTestId("present");
  await expect(present).toBeVisible();
  const indicator = page.getByTestId("present-indicator");
  await expect(indicator).toHaveText("1 / 3 · /");

  // The presented app: real content, and not one Inspa overlay element in the frame.
  const frame = page.frameLocator('[data-testid="present-frame"]');
  const help = frame.getByRole("button", { name: "Help" });
  await expect(help).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator("[data-inspa-overlay]")).toHaveCount(0);
  // Alt+hover (the overlay's inspect gesture) draws nothing either.
  await help.hover();
  await page.keyboard.down("Alt");
  await help.hover({ position: { x: 4, y: 4 } });
  await page.keyboard.up("Alt");
  await expect(frame.locator("[data-inspa-overlay]")).toHaveCount(0);
  // No canvas UI shows through: the present view covers the window.
  const box = (await present.boundingBox())!;
  expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 1600, 1000]);

  // The app is clickable (a clickable prototype)…
  await expect(help).toHaveAttribute("aria-expanded", "false");
  await help.click();
  await expect(help).toHaveAttribute("aria-expanded", "true");
  // …until Lock: the click doesn't reach the app.
  await page.getByRole("button", { name: "Lock" }).click();
  await expect(page.getByTestId("present-shield")).toBeVisible();
  const hb = (await help.boundingBox())!;
  await page.mouse.click(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await expect(help).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Locked" }).click();

  // Step through: → (focus is in the app's frame: the overlay forwards it), progress bar, ←.
  await help.focus();
  await page.keyboard.press("ArrowRight");
  await expect(indicator).toHaveText("2 / 3 · /invoices");
  await expect(page.getByTestId("present-frame")).toHaveAttribute("src", /\/invoices\?__inspa_present=1$/);
  await page.getByRole("button", { name: "Go to 3: /settings" }).click();
  await expect(indicator).toHaveText("3 / 3 · /settings");
  await expect(frame.getByRole("heading", { name: "Settings" }).first()).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator("[data-inspa-overlay]")).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(indicator).toHaveText("2 / 3 · /invoices");

  // Esc: back to the canvas, the flow still there.
  await page.keyboard.press("Escape");
  await expect(present).toHaveCount(0);
  await expect(page.getByTestId("canvas-home")).toBeVisible();
  await expect(page.getByTestId("flow-arrow")).toHaveCount(2);
});
