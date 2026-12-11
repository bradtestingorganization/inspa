// The react-router fixture (SR-7, #1137): e2e/fixtures/react-router-app, a react-router 7 app with JSX routes, one
// layout route with a shared Sidebar, a dynamic route and a lazy route, for the screen-routing e2e (SR-2, SR-3, SR-5).
// - `inspa` starts in a copy of it (dev server, zero-config proxy) and every route loads in its own frame.
// - Route discovery reads it as react-router: every declared route, the layout's children joined to it.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const SCREENS = [
  { id: "s1", route: "/", label: "Home", heading: "Home" },
  { id: "s2", route: "/projects", label: "Projects", heading: "Projects" },
  { id: "s3", route: "/projects/orchard", label: "Orchard census", heading: "Orchard census" },
  { id: "s4", route: "/reports", label: "Reports", heading: "Reports" },
];
const WORKSPACE = {
  schemaVersion: 2,
  screens: SCREENS.map((s, i) => ({
    id: s.id,
    route: s.route,
    label: s.label,
    viewport: "desktop",
    x: (i % 2) * 1440,
    y: Math.floor(i / 2) * 1000,
    w: 1280,
    h: 800,
  })),
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-react-router-", fixture);
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `fixture copy ${app} should be removed`).toBeFalsy();
});

/** The camera has landed: not flying, and a frame's box the same on two reads in a row (as editor-frames.spec.ts). */
async function settle(page: Page) {
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  let prev = "";
  await expect
    .poll(
      async () => {
        const b = JSON.stringify(await page.locator("[data-frame] .ed-frame").first().boundingBox());
        const same = b === prev;
        prev = b;
        return same;
      },
      { intervals: [80] },
    )
    .toBe(true);
}

test("every route of the react-router fixture loads in its own frame", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, { timeout: 30_000 });
  for (const s of SCREENS) {
    const frame = page.locator(`[data-frame="${s.id}"]`);
    // Select the screen by name (⌘P): the camera brings it in and it runs live (unselected at the fit zoom, frames
    // may show snapshot tiles).
    await page.keyboard.press("ControlOrMeta+p");
    await page.keyboard.type(s.label);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("composer-target")).toHaveText(s.label);
    await settle(page);
    await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 10_000 });
    await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
    const doc = frame.locator("iframe").contentFrame();
    // The screen's own page, inside the layout route's shared Sidebar.
    await expect(doc.getByRole("heading", { level: 1, name: s.heading })).toBeVisible({ timeout: 30_000 });
    await expect(doc.getByRole("navigation", { name: "Main" })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`react-router-${s.label.toLowerCase().replace(/\W+/g, "-")}.png`) });
  }
});

test("route discovery reads the fixture as react-router, layout children joined", async ({ request }) => {
  const res = await request.get(new URL("/api/routes", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { router: string; routes: Array<{ path: string; source: string; file: string; dynamic: boolean }> };
  expect(body.router).toBe("react-router");
  const routes = body.routes.filter((r) => r.source === "router");
  expect(routes.map((r) => [r.path, r.dynamic])).toEqual([
    ["/", false],
    ["/projects", false],
    ["/projects/:id", true],
    ["/reports", false],
  ]);
  expect(new Set(routes.map((r) => r.file))).toEqual(new Set(["src/App.tsx"]));
});
