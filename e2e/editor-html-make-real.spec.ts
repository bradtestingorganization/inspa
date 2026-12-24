// Playwright project `editor-html-make-real` (derived from this file, see e2e/projects.mjs): Make it real from the
// canvas in an HTML/CSS project (C07, #1452 AC1; master doc › Archive › C07, Terms › Make it real). On a copy of the
// built-in html-css template (its Pricing page removed), with the fake agent, driven from the UI:
// - a screen drawn as Pricing (a blank draft) has Make it real in its frame menu; it writes pricing.html beside the
//   other pages, linking the project's stylesheet and its shared header and footer;
// - a live screen takes the draft's place on the canvas and loads the new page, styled;
// - ⌘Z in History takes the page back as one step;
// - nothing it shows uses git or file words.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const TEMPLATE = join(product, "templates", "html-css");
const PAGE = "pricing.html";
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;
const DRAFT = {
  id: "p1",
  draft: "pricing",
  x: 1440,
  y: 0,
  w: 1280,
  h: 800,
  items: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-html-make-real-", TEMPLATE);
  // The template ships a Pricing page; this project draws it anew.
  rmSync(join(app, PAGE));
  execFileSync("git", ["commit", "-qam", "no pricing page", "--no-gpg-sign"], {
    cwd: app,
  });
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      {
        id: "s1",
        route: "/",
        label: "Home",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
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

test("Make it real on a drawn Pricing screen writes pricing.html, live where it was; ⌘Z takes it back", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-rail")).toBeVisible({
    timeout: 30_000,
  });
  const draft = frame(page, "bd:p1");
  await expect(draft).toHaveCount(1, { timeout: 30_000 });

  // Fit every frame (⇧1) so the draft's header is on screen, then zoom to the draft (⇧2) so its header is wide enough
  // for its chips and menu.
  await page.screenshot({ path: info.outputPath("0-open.png") });
  await page.getByTestId("editor-canvas").click({ position: { x: 1430, y: 450 } });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await draft.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await page.screenshot({ path: info.outputPath("1-drawn.png") });
  await draft.getByTestId("editor-frame-header").click({ button: "right" });
  const menu = page.getByTestId("editor-frame-menu");
  await expect(menu).toBeVisible();
  const row = menu.locator('[data-item="makeReal"]');
  await expect(row).toHaveText(/Make it real/);
  await expect(row).not.toHaveAttribute("aria-disabled", "true");
  expect(await menu.innerText()).not.toMatch(GIT_WORDS);
  await page.screenshot({ path: info.outputPath("2-menu.png") });
  await row.click();

  // pricing.html is written beside the other pages, with the project's stylesheet and shared sections.
  await expect.poll(() => existsSync(join(designDir(app), PAGE)), { timeout: 30_000 }).toBe(true);
  const html = readFileSync(join(designDir(app), PAGE), "utf8");
  expect(html).toMatch(/<link[^>]+href="[^"]*styles\/tokens\.css"/);
  expect(html).toContain("site-header");
  expect(html).toContain("site-footer");
  expect(html).toMatch(/<h1[^>]*>Pricing<\/h1>/);
  const toast = page.getByTestId("editor-toast").filter({ hasText: /Made Pricing a page/ });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  const said = await toast.innerText();
  expect(said).not.toMatch(GIT_WORDS);
  expect(said).not.toMatch(/\.html\b/);
  await page.screenshot({ path: info.outputPath("3-made.png") });

  // A live screen for the page is where the draft was, and loads it styled.
  await expect(draft).toHaveCount(0, { timeout: 15_000 });
  const ws = JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{
      id: string;
      route: string;
      x: number;
      y: number;
      w: number;
      h: number;
      label?: string;
    }>;
    blankDrafts?: unknown[];
  };
  const made = ws.screens.find((s) => /^\/pricing(\.html)?$/.test(s.route));
  expect(made).toMatchObject({
    x: DRAFT.x,
    y: DRAFT.y,
    w: DRAFT.w,
    h: DRAFT.h,
    label: "Pricing",
  });
  expect(ws.blankDrafts ?? []).toEqual([]);
  const live = frame(page, made!.id);
  await expect(live).toHaveCount(1, { timeout: 15_000 });
  await expect(live.locator("iframe")).toHaveAttribute("data-loaded", "", {
    timeout: 60_000,
  });
  const doc = live.locator("iframe").contentFrame();
  await expect(doc.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible({ timeout: 30_000 });
  // Styled: the project's stylesheet reached the page.
  await expect
    .poll(
      () =>
        doc
          .locator("body")
          .evaluate((b) => Array.from(b.ownerDocument.styleSheets).some((s) => /tokens\.css/.test(s.href ?? "")))
          .catch(() => false),
      {
        timeout: 15_000,
      },
    )
    .toBe(true);
  // Screens lists the new page.
  const routes = (await (
    await page.request.get(new URL("/api/routes", baseUrl).toString(), {
      headers: { origin: new URL(baseUrl).origin },
    })
  ).json()) as {
    routes?: Array<{ path: string }>;
  };
  expect((routes.routes ?? []).map((r) => r.path)).toContain(made!.route);
  await page.screenshot({ path: info.outputPath("4-live.png") });

  // ⌘Z in History takes the page back, as one step.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history")).toBeVisible({ timeout: 10_000 });
  await expect(
    page
      .getByTestId("history-entry")
      .filter({ hasText: /Pricing/ })
      .first(),
  ).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("5-history.png") });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("editor-toast").filter({ hasText: /Undid/ })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => existsSync(join(designDir(app), PAGE)), { timeout: 15_000 }).toBe(false);
  await page.screenshot({ path: info.outputPath("6-undone.png") });
});
