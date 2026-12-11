// Playwright project `editor-open-run-adds-page` (derived from this file, see e2e/projects.mjs): Screens are routes,
// SR-6 in the editor host (#1386, #1142 acceptance 2; master doc › PM-Specs-SR): an open prompt ("Add a pricing page",
// nothing selected) that adds a page gets a frame for that page on the canvas, labelled from its route.
//
// The fake agent adds no routes (an open run appends one line to the file it planned), so `GET /api/routes` goes
// through a stub that lists /pricing from the run's edit on. Everything else is real: the host reads the routes before
// the run and after it lands, diffs them (`addedRoutes`), and saves a screen for each new one (`withAddedScreens`).
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-open-run-adds-page-");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("'Add a pricing page' with nothing selected adds a Pricing frame", async ({ page }, info) => {
  test.setTimeout(180_000);
  let added = false;
  await page.route("**/api/routes", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { routes: Array<Record<string, unknown>> };
    if (added) body.routes.push({ path: "/pricing", source: "router", file: "src/App.tsx", line: 1 });
    await route.fulfill({ response: res, json: body });
  });
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/edit") added = true;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("composer")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-target")).toHaveCount(0);
  await page.keyboard.type("Add a pricing page");
  await page.keyboard.press("Enter");

  const stack = page.getByTestId("runs-stack");
  await expect(stack).toHaveAttribute("data-landed", /[1-9]/, { timeout: 90_000 });
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 15_000 });
  const pricing = page.locator("[data-frame]").filter({ has: page.getByTestId("editor-frame-route").filter({ hasText: /^\/pricing$/ }) });
  await expect(pricing).toHaveCount(1);
  await expect(pricing.getByTestId("editor-frame-header")).toContainText("Pricing");
  const ws = JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as { screens: Array<{ route: string; label?: string }> };
  expect(ws.screens.map((s) => s.route)).toEqual(["/dashboard", "/invoices", "/pricing"]);
  expect(ws.screens.find((s) => s.route === "/pricing")?.label).toBe("Pricing");
  await page.screenshot({ path: info.outputPath("pricing-frame-added.png") });
});
