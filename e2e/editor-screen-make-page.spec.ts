// Playwright project `editor-screen-make-page` (derived from this file, see e2e/projects.mjs): Screens are routes, SR-6
// in the editor host (#1386, part 2 of #1142; master doc › PM-Specs-SR, Terms › Make it real). On the react-router
// fixture, with the fake agent, driven from the UI:
// - a new screen named Pricing (a blank draft) has Make it real in its frame menu; it writes src/pages/Pricing.tsx and
//   the /pricing route, and a live screen for /pricing takes the draft's place on the canvas, loading the new page;
// - ⌘Z in History takes back the page and the route as one step (App.tsx byte for byte);
// - nothing it shows uses git words.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/pages/Pricing.tsx";
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;
const DRAFT = { id: "p1", draft: "pricing", x: 1440, y: 0, w: 1280, h: 800, items: [] };

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-screen-make-page-", fixture);
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/projects", label: "Projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    blankDrafts: [DRAFT],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

test("Make it real on a new screen makes it a routed page, live where it was; ⌘Z takes both back", async ({ page }, info) => {
  test.setTimeout(180_000);
  const appBefore = readFileSync(join(designDir(app), "src/App.tsx"), "utf8");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  const draft = frame(page, "bd:p1");
  await expect(draft).toHaveCount(1, { timeout: 30_000 });
  // CS-1: chrome or a screen arriving after the first open's fit never moves the camera, so the draft can start out of
  // view; ask for the fit (⇧1) once the pages bar is in (if this app gets one), the way a designer would, so its header
  // is on screen.
  await page
    .getByTestId("editor-pages-bar")
    .waitFor({ timeout: 5_000 })
    .catch(() => {});
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");

  // Zoom to the draft (⇧2) so its header is wide enough for its chips and menu.
  await draft.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // Its header proposes the route from its name, and the designer can change it there (Escape keeps the old one).
  const proposed = draft.getByTestId("editor-frame-proposed-route");
  await expect(proposed).toHaveText("/pricing");
  await page.keyboard.press("Escape"); // a selected page's header leaves its route out
  await proposed.click();
  const input = draft.getByTestId("editor-frame-proposed-route-input");
  await input.fill("Pricing plans");
  await input.press("Enter");
  await expect(proposed).toHaveText("/pricing-plans");
  await page.screenshot({ path: info.outputPath("route-edited.png") });
  await proposed.click();
  await input.fill("/nope");
  await input.press("Escape");
  await expect(proposed).toHaveText("/pricing-plans");
  await proposed.click();
  await input.fill("/pricing");
  await input.press("Enter");
  await expect(proposed).toHaveText("/pricing");
  await page.keyboard.press("Escape"); // a selected page's header leaves its route out
  await draft.getByTestId("editor-frame-header").click({ button: "right" });
  const menu = page.getByTestId("editor-frame-menu");
  await expect(menu).toBeVisible();
  const row = menu.locator('[data-item="makeReal"]');
  await expect(row).toHaveText(/Make it real/);
  await expect(row).not.toHaveAttribute("aria-disabled", "true");
  expect(await menu.innerText()).not.toMatch(GIT_WORDS);
  await page.screenshot({ path: info.outputPath("draft-menu.png") });
  await row.click();

  // The page and its route are written, and a live screen for /pricing is where the draft was.
  await expect.poll(() => existsSync(join(designDir(app), PAGE)), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => readFileSync(join(designDir(app), "src/App.tsx"), "utf8"), { timeout: 10_000 }).toContain('<Route path="pricing"');
  const toast = page.getByTestId("editor-toast").filter({ hasText: "Made Pricing a page at /pricing" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  expect(await toast.innerText()).not.toMatch(GIT_WORDS);
  await expect(draft).toHaveCount(0, { timeout: 15_000 });
  const live = page.locator("[data-frame]").filter({ has: page.getByTestId("editor-frame-route").filter({ hasText: "/pricing" }) });
  await expect(live).toHaveCount(1, { timeout: 15_000 });
  const box = await live.boundingBox();
  expect(box).not.toBeNull();
  const ws = JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ route: string; x: number; y: number; w: number; h: number; label?: string }>;
    blankDrafts?: unknown[];
  };
  expect(ws.screens.find((s) => s.route === "/pricing")).toMatchObject({ x: DRAFT.x, y: DRAFT.y, w: DRAFT.w, h: DRAFT.h, label: "Pricing" });
  expect(ws.blankDrafts ?? []).toEqual([]);
  await expect(live.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const doc = live.locator("iframe").contentFrame();
  await expect(doc.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("pricing-live.png") });

  // A prompt on the new screen targets its new page (SR-3), not the line in App.tsx that declares its route. The edit
  // is caught here, before the fake agent runs, so the one History step below is still Make it real's.
  let sent: { selection?: { src?: string } } | undefined;
  await page.route("**/api/edit", (r) => {
    if (r.request().method() !== "POST") return r.continue();
    sent = r.request().postDataJSON() as typeof sent;
    return r.abort();
  });
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Pricing");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText("Pricing");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Make the plans louder");
  await page.keyboard.press("Enter");
  await expect.poll(() => sent?.selection?.src ?? "", { timeout: 15_000 }).toMatch(/^src\/pages\/Pricing\.tsx:\d+:\d+/);
  await page.unroute("**/api/edit");

  // ⌘Z in History takes back the page and the route together, as one step.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history")).toBeVisible({ timeout: 10_000 });
  await expect(
    page
      .getByTestId("history-entry")
      .filter({ hasText: /Pricing/ })
      .first(),
  ).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("editor-toast").filter({ hasText: /Undid/ })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => existsSync(join(designDir(app), PAGE)), { timeout: 15_000 }).toBe(false);
  expect(readFileSync(join(designDir(app), "src/App.tsx"), "utf8")).toBe(appBefore);
  // #1517: the canvas follows: no live /pricing frame is left showing the app's Not found, and the drawn draft is back
  // at its x/y/w/h, in the layout too.
  await expect(live).toHaveCount(0, { timeout: 15_000 });
  await expect(draft).toHaveCount(1, { timeout: 15_000 });
  const layout = () =>
    JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
      screens: Array<{ route: string }>;
      blankDrafts?: Array<{ id: string; x: number; y: number; w: number; h: number }>;
    };
  expect(layout().screens.some((s) => s.route === "/pricing")).toBe(false);
  expect(layout().blankDrafts?.find((d) => d.id === DRAFT.id)).toMatchObject({ x: DRAFT.x, y: DRAFT.y, w: DRAFT.w, h: DRAFT.h });
  for (const f of page.frames().filter((x) => x !== page.mainFrame())) {
    expect(
      await f
        .locator("body")
        .innerText()
        .catch(() => ""),
    ).not.toMatch(/Not found/i);
  }
  await page.screenshot({ path: info.outputPath("undone.png") });

  // The Undid toast's Undo (History's redo of an Undo turn) brings the page, the route and the live screen back where
  // the draft was.
  await page.getByTestId("editor-toast").filter({ hasText: /Undid/ }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => existsSync(join(designDir(app), PAGE)), { timeout: 15_000 }).toBe(true);
  await expect(live).toHaveCount(1, { timeout: 15_000 });
  await expect(draft).toHaveCount(0, { timeout: 15_000 });
  expect(layout().screens.find((s) => s.route === "/pricing")).toMatchObject({ x: DRAFT.x, y: DRAFT.y, w: DRAFT.w, h: DRAFT.h });
  await expect(live.locator("iframe").contentFrame().getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("redone.png") });
});
