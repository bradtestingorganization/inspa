// Connectors on the new editor's canvas (master doc › E05 Flow, FR-12; #742), on the Ledgerly demo with
// INSPA_EDITOR=2 and INSPA_AGENT=fake:
//   1. A connector is routed round a frame in its way (orthogonal, with rounded corners), from a dot on its source.
//   2. Strength: 35% until its frame is selected, then full; ⇧C shows every connector at full strength.
//   3. Below 15% zoom it is straight, frame to frame, with no dot.
// The engine's link data (kind, element, source line; engine #314) is not on main yet: these connectors are the
// document's flow steps, drawn plain and unlabelled, so labels, kinds and the popover are not demonstrated here.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2880, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
  // Dashboard → Customers skips Invoices, which stands in its way.
  flows: [{ id: "flow1", name: "Skip ahead", screens: ["s1", "s3"] }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-connectors-");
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

test("connectors: routed round frames, strength follows the selection, ⇧C shows all, straight below 15%", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  const line = page.getByTestId("editor-flow");
  await expect(line).toHaveCount(1);
  await expect(line).toHaveAttribute("data-from", "s1");
  await expect(line).toHaveAttribute("data-to", "s3");

  // Routed round Invoices: it bends (rounded corners are Q segments), and its box leaves Invoices' box, header
  // included, above or below.
  const d = (await line.getAttribute("d")) ?? "";
  expect(d).toContain("Q");
  const inv = (await page.locator('[data-frame="s2"]').boundingBox())!;
  const header = (await page.locator('[data-frame="s2"]').getByTestId("editor-frame-header").boundingBox())!;
  const route = (await line.boundingBox())!;
  expect(route.y < Math.min(inv.y, header.y) || route.y + route.height > inv.y + inv.height).toBe(true);
  await expect(page.locator(".ed-conn-dot")).toHaveCount(1);

  // Strength: 35% with nothing selected, full once its source frame is selected, back to 35% when cleared.
  await expect(line).toHaveAttribute("data-strength", "0.35");
  const dash = (await page.locator('[data-frame="s1"]').boundingBox())!;
  await page.mouse.click(dash.x + dash.width / 2, dash.y + dash.height / 2);
  await expect(line).toHaveAttribute("data-strength", "1");
  await page.keyboard.press("Escape");
  await expect(line).toHaveAttribute("data-strength", "0.35");

  // ⇧C: every connector at full strength, and again to go back.
  await page.keyboard.press("Shift+KeyC");
  await expect(page.getByTestId("editor-connectors")).toHaveAttribute("data-all", "");
  await expect(line).toHaveAttribute("data-strength", "1");
  await page.keyboard.press("Shift+KeyC");
  await expect(line).toHaveAttribute("data-strength", "0.35");

  // Below 15% zoom: straight, frame to frame, no dot.
  const pct = page.getByTestId("editor-zoom-pct");
  for (let i = 0; i < 6; i++) {
    const now = Number.parseInt((await pct.textContent()) ?? "100", 10);
    if (now < 15) break;
    await page.keyboard.press("Control+Minus");
    await expect(pct).not.toHaveText(`${now}%`);
  }
  expect(Number.parseInt((await pct.textContent()) ?? "100", 10)).toBeLessThan(15);
  await expect(line).not.toHaveAttribute("d", /Q/);
  await expect(page.locator(".ed-conn-dot")).toHaveCount(0);
});
