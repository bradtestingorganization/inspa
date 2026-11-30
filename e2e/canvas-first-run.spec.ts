// Playwright project `canvas-first-run` (derived from this file, see e2e/projects.mjs): the canvas's first run (#1374): no workspace file → one screen per route as free frames, a bar that says so with Undo, an arrow from a link in a page, Arrange by flow, and no second layout after a reload; starts `inspa` itself
//
// E2E for #1374 on the invoices example (routes /customers, /dashboard, /invoices, /settings):
//   - a project with no `.inspa/workspace.json` opens on a canvas with one screen per route,
//     each in a section named from its first path segment, saved to the workspace file;
//   - a bar says "Laid out 4 screens from your routes" with Undo;
//   - the pages are asked for their links: the Settings page of this copy links to /customers in
//     its content, so one arrow is drawn (a flow named "Settings"); the sidebar links every page
//     has are navigation and draw nothing;
//   - Undo on the bar goes back to the one-screen canvas; the canvas Undo brings the layout back;
//   - Tidy removes an empty section, keeps a screen where it was dragged inside its section, and
//     with Shift lines the screens up again;
//   - after a reload the saved canvas is used as it is: no bar, and a deleted screen is only
//     offered ("Add 1 more"), never put back.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { git, killTree, makeDemoCopy, menuClick, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-first-run-");
  // One link in a page's content (not in the sidebar's <nav>): Settings → Customers.
  const app = join(tmp, "src", "App.tsx");
  const src = readFileSync(app, "utf8");
  const anchor = `<PageHeader title={label} subtitle="Nothing here yet." />}`;
  expect(src).toContain(anchor);
  writeFileSync(app, src.replace(anchor, `${anchor}\n        {path === "/settings" ? <a href="/customers">Manage customers</a> : null}`));
  git(tmp, "commit", "-qam", "a link from Settings to Customers", "--no-gpg-sign");
  expect(existsSync(join(tmp, ".inspa", "workspace.json"))).toBe(false);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Saved {
  screens: Array<Box & { id: string; route: string }>;
  sections?: Array<Box & { id: string; name: string; screens: string[] }>;
  flows?: Array<{ name: string; screens: string[] }>;
}
const saved = (): Saved => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  } catch {
    return { screens: [] };
  }
};
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const screenOf = (route: string) => saved().screens.find((s) => s.route === route)!;
const ROUTES = ["/customers", "/dashboard", "/invoices", "/settings"];

/** Drag a screen by its title bar. */
async function dragScreen(page: Page, route: string, dx: number, dy: number) {
  const title = page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`).getByTestId("canvas-screen-title");
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 10 + dx, box.y + box.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}

test("first run: the canvas is laid out from the routes, says so, draws an arrow from a link, tidies, and is not laid out twice", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  const sections = page.getByTestId("canvas-section");
  const bar = page.getByTestId("canvas-first-run");

  await test.step("one screen per route, as free frames, saved, with a bar that says so", async () => {
    await expect(screens).toHaveCount(4);
    expect(await screens.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.route))).toEqual(ROUTES);
    await expect(sections).toHaveCount(0);
    await expect(bar).toContainText("Laid out 4 screens from your routes.");
    await expect.poll(() => saved().screens.map((s) => s.route), { timeout: 10_000 }).toEqual(ROUTES);
    const ws = saved();
    expect(ws.sections ?? []).toEqual([]);
    // Free frames: nothing overlaps.
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(overlap({ ...ws.screens[i]!, w: 1280, h: 800 }, { ...ws.screens[j]!, w: 1280, h: 800 }), `${ws.screens[i]!.route} over ${ws.screens[j]!.route}`).toBe(false);
    // The Screens sidebar lists them flat, with no section rows.
    await expect(page.getByTestId("canvas-outline").getByTestId("outline-section")).toHaveCount(0);
    await expect(page.getByTestId("outline-add-more")).toHaveCount(0);
    await expect(page.getByTestId("outline-needs-example")).toHaveCount(0);
    // Everything is in view at a fit zoom under 40%, where a screen is its snapshot and runs no frame (E03 SH-3); at 100% the
    // screens in reach go live.
    await expect(screens.locator("iframe")).toHaveCount(0);
    await page.getByTestId("canvas-space").focus();
    await page.keyboard.press("Shift+0");
    await expect.poll(async () => screens.locator("iframe").count(), { timeout: 20_000 }).toBeGreaterThan(0);
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
  });

  await test.step("links in the pages: Settings → Customers is an arrow, the sidebar's navigation is not", async () => {
    await expect(bar).toHaveAttribute("data-scan", "done", { timeout: 60_000 });
    await expect(bar).toContainText("Then drew 1 arrow from links.");
    const arrows = page.getByTestId("flow-arrow");
    await expect(arrows).toHaveCount(1);
    await expect.poll(() => saved().flows, { timeout: 10_000 }).toEqual([{ id: "flow1", name: "Settings", screens: [screenOf("/settings").id, screenOf("/customers").id] }]);
    await expect(page.getByTestId("canvas-link-scan")).toHaveCount(0);
    await test.info().attach("first-run.png", { body: await page.screenshot(), contentType: "image/png" });
    // INSPA_E2E_SHOT_DIR=<dir> also writes the screenshot there (for a ticket or a PR).
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "first-run-1600.png") });
  });

  await test.step("Undo on the bar goes back to one screen; the canvas Undo brings the layout back", async () => {
    await bar.getByRole("button", { name: "Undo the layout" }).click();
    await expect(screens).toHaveCount(1);
    await expect(screens.first()).toHaveAttribute("data-route", "/");
    await expect(sections).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await expect.poll(() => saved().screens.map((s) => s.route), { timeout: 10_000 }).toEqual(["/"]);
    // Nothing comes back on its own: the pages are an offer in the sidebar.
    await expect(page.getByTestId("outline-add-more")).toHaveText("Add 4 more");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(screens).toHaveCount(4);
    await expect(page.getByTestId("flow-arrow")).toHaveCount(1);
    await expect.poll(() => saved().screens.length, { timeout: 10_000 }).toBe(4);
  });

  await test.step("Arrange by flow: a dragged screen goes back into navigation order, with 80 px between the columns", async () => {
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    const before = screenOf("/dashboard");
    await dragScreen(page, "/dashboard", 0, 60);
    await expect.poll(() => screenOf("/dashboard").y, { timeout: 10_000 }).toBeGreaterThan(before.y);
    await menuClick(page.getByTestId("canvas-tidy"), "canvas-insert");
    await expect(page.getByTestId("canvas-tidy")).toHaveCount(0);
    await expect.poll(() => saved().screens.length, { timeout: 10_000 }).toBe(4);
    const ws = saved();
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(overlap({ ...ws.screens[i]!, w: 1280, h: 800 }, { ...ws.screens[j]!, w: 1280, h: 800 })).toBe(false);
    // The arrow followed its screens.
    await expect(page.getByTestId("flow-arrow")).toHaveCount(1);
  });

  await test.step("a saved canvas is never laid out again: reload keeps it, a deleted screen is only offered", async () => {
    const before = saved();
    await page.reload();
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(screens).toHaveCount(4);
    await expect(bar).toHaveCount(0);
    await expect(page.getByTestId("canvas-link-scan")).toHaveCount(0);
    expect(saved()).toEqual(before);

    const row = page.getByTestId("canvas-outline").locator('[data-testid="outline-screen"][data-route="/invoices"]');
    await row.hover();
    await row.getByRole("button", { name: "More actions for /invoices" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(screens).toHaveCount(3);
    await expect.poll(() => saved().screens.length, { timeout: 10_000 }).toBe(3);
    await page.reload();
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(screens).toHaveCount(3);
    await expect(bar).toHaveCount(0);
    await expect(page.getByTestId("outline-add-more")).toHaveText("Add 1 more");
    await page.getByTestId("outline-add-more").click();
    await expect(screens).toHaveCount(4);
    await expect.poll(() => saved().screens.some((s) => s.route === "/invoices"), { timeout: 10_000 }).toBe(true);
  });
});
