// Playwright project `editor-explore-actions` (derived from this file, see e2e/projects.mjs): an explore draft's frame
// menu in the new editor (#315; master doc › PF-Explore, E15 FR-19, Terms › Explore draft, Make it real), over the real
// daemon's explore-draft routes on a demo copy, INSPA_AGENT=fake:
//   1. Remove from canvas throws the draft away in one step: the frame goes and a toast says so; its Undo brings the
//      same frame back. `git status` is unchanged throughout (explore drafts live outside the working tree).
//   2. Make it real on a page puts a draft onto a page and the toast names its route; the page file is in the project.
//   3. A draft that can't go onto a page (it holds more than its takes) says why in plain words, and the toast's
//      Keep as a draft moves it into inspa/drafts/ instead.
//   4. Remove from canvas on a blank draft takes it off the layout (before, Remove did nothing on any draft frame).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
  // A blank draft: its Remove goes through the drafts' own too (test 4).
  blankDrafts: [{ id: "b1", draft: "empty-idea", x: 1400, y: 0, w: 1280, h: 800, items: [] }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const draft = (name: string, extra: Record<string, string> = {}) => ({
  name,
  intent: { asked: `${name} page` },
  files: { "A.tsx": `export default function Draft() { return <main data-draft="${name}">${name}</main>; }\n`, ...extra },
});

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-explore-actions-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  for (const d of [draft("pricing"), draft("plans"), draft("calm", { "split.css": "main { display: grid; }\n" })]) {
    const res = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin }, data: d });
    expect(res.status(), await res.text()).toBe(200);
  }
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** A frame by id; a bare name is an explore draft's (`explore:<name>`). */
const frame = (page: Page, id: string) => page.locator(`[data-frame="${id.includes(":") ? id : `explore:${id}`}"]`);
const menu = (page: Page) => page.getByTestId("editor-frame-menu");
const toast = (page: Page) => page.getByTestId("editor-toast");

async function open(page: Page, id: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, id)).toHaveCount(1, { timeout: 30_000 });
}

/**
 * A header under 260 px on screen hides its chips, the frame menu too (FR-2). Made-real drafts now stay on the canvas
 * where they were (#1022), so the fit zoom drops: zoom to the frame (⇧2) first when it is that narrow.
 */
async function wideEnough(page: Page, id: string) {
  await frame(page, id).scrollIntoViewIfNeeded();
  const fbox = await frame(page, id).boundingBox();
  const hbox = await frame(page, id).getByTestId("editor-frame-header").boundingBox();
  const cbox = await page.getByTestId("composer-wrap").boundingBox();
  const covered = !!(hbox && cbox && hbox.y + hbox.height > cbox.y - 8 && hbox.x + hbox.width > cbox.x && hbox.x < cbox.x + cbox.width);
  if ((fbox?.width ?? 0) >= 280 && !covered) return;
  if (covered) {
    await page.mouse.move(720, 450);
    await page.mouse.wheel(0, 160);
    await page.waitForTimeout(150);
  }
  await frame(page, id)
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+@");
  await expect(frame(page, id).getByTestId("editor-frame-menu-chip")).toHaveCount(1);
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await frame(page, id).scrollIntoViewIfNeeded();
}

async function menuItem(page: Page, id: string, item: string) {
  await wideEnough(page, id);
  await frame(page, id).getByTestId("editor-frame-header").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await menu(page).locator(`[data-item="${item}"]`).click();
  await expect(menu(page)).toHaveCount(0);
}

test.describe.configure({ mode: "serial" });

test("Remove from canvas throws an explore draft away, and the toast's Undo brings it back", async ({ page }, info) => {
  test.setTimeout(90_000);
  await open(page, "pricing");
  const before = git(app, "status", "--porcelain");
  await menuItem(page, "pricing", "remove");
  await expect(frame(page, "pricing")).toHaveCount(0, { timeout: 15_000 });
  const t = toast(page).filter({ hasText: "Threw away pricing" });
  await expect(t).toBeVisible();
  await page.screenshot({ path: info.outputPath("removed-toast.png") });
  await t.getByRole("button", { name: "Undo" }).click();
  await expect(frame(page, "pricing")).toHaveCount(1, { timeout: 15_000 });
  await expect(toast(page).filter({ hasText: "Brought back pricing" })).toBeVisible();
  expect(git(app, "status", "--porcelain")).toBe(before);
});

test("Make it real on a page puts an explore draft onto a page and says its route", async ({ page }, info) => {
  test.setTimeout(90_000);
  await open(page, "plans");
  await menuItem(page, "plans", "makeRealPage");
  const t = toast(page).filter({ hasText: /^Made plans real at \/plans/ });
  await expect(t).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("made-real-toast.png") });
  await expect(frame(page, "plans")).toHaveCount(0, { timeout: 15_000 });
  // It lands on the canvas where the explore frame was, as the page's frame (#1022).
  await expect(page.getByRole("listitem", { name: "plans page, /plans" })).toHaveCount(1, { timeout: 15_000 });
  expect(git(app, "status", "--porcelain", "-uall")).toMatch(/src\/pages\/.*plans/i);
});

test("a draft that can't go onto a page says why, and Keep as a draft moves it into inspa/drafts/", async ({ page }, info) => {
  test.setTimeout(90_000);
  await open(page, "calm");
  await menuItem(page, "calm", "makeRealPage");
  const t = toast(page).filter({ hasText: "Couldn't make calm real" });
  await expect(t).toBeVisible({ timeout: 15_000 });
  await expect(t).toContainText("has more than its takes");
  await expect(t).not.toContainText(/branch|commit|\bgit\b/i);
  await page.screenshot({ path: info.outputPath("keep-as-draft-toast.png") });
  await t.getByTestId("editor-toast-action").click();
  await expect(toast(page).filter({ hasText: "Made calm real as the draft calm" })).toBeVisible({ timeout: 15_000 });
  await expect(frame(page, "calm")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("listitem", { name: "calm page, /__inspa/proto/calm" })).toHaveCount(1, { timeout: 15_000 });
  expect(existsSync(path.join(app, "inspa", "drafts", "calm", "A.tsx"))).toBe(true);
  expect(existsSync(path.join(app, "inspa", "drafts", "calm", "split.css"))).toBe(true);
});

test("Remove from canvas takes a blank draft off the canvas, and it stays gone after a reload", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, "bd:b1");
  await menuItem(page, "bd:b1", "remove");
  await expect(frame(page, "bd:b1")).toHaveCount(0, { timeout: 15_000 });
  await page.reload();
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  // The explore drafts have joined the canvas again, so the drafts have been read back.
  await expect(frame(page, "pricing")).toHaveCount(1, { timeout: 30_000 });
  await expect(frame(page, "bd:b1")).toHaveCount(0);
});

test("polish: Remove and its Undo toast in light and dark, at 1x and 2x, with reduced motion and no long tasks", async ({ browser }) => {
  test.setTimeout(150_000);
  const out = path.join("test-results", "editor-explore-actions-shots");
  const runs = [
    { name: "light-1x", theme: "light", scale: 1, motion: "no-preference", video: true },
    { name: "dark-2x", theme: "dark", scale: 2, motion: "no-preference", video: false },
    { name: "light-reduced", theme: "light", scale: 1, motion: "reduce", video: false },
  ] as const;
  for (const r of runs) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: r.scale,
      reducedMotion: r.motion,
      ...(r.video ? { recordVideo: { dir: path.join("test-results", "editor-explore-actions-video"), size: { width: 1440, height: 900 } } } : {}),
    });
    const page = await context.newPage();
    await open(page, "pricing");
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), r.theme);
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[] };
      w.__long = [];
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(e.duration))).observe({ type: "longtask", buffered: false });
    });
    await wideEnough(page, "pricing");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(out, `before-${r.name}.png`) });
    // Long tasks are counted from each click until its result shows (and the 300 ms after), never during a screenshot.
    const long: number[] = [];
    const measure = async (act: () => Promise<void>) => {
      await page.evaluate(() => {
        (window as unknown as { __long: number[] }).__long = [];
      });
      await act();
      await page.waitForTimeout(300);
      long.push(...(await page.evaluate(() => (window as unknown as { __long: number[] }).__long)));
    };
    await measure(async () => {
      await menuItem(page, "pricing", "remove");
      await expect(toast(page).filter({ hasText: "Threw away pricing" })).toBeVisible({ timeout: 15_000 });
    });
    await page.screenshot({ path: path.join(out, `removed-${r.name}.png`) });
    await measure(async () => {
      await toast(page).filter({ hasText: "Threw away pricing" }).getByRole("button", { name: "Undo" }).click();
      await expect(frame(page, "pricing")).toHaveCount(1, { timeout: 15_000 });
    });
    await page.screenshot({ path: path.join(out, `undone-${r.name}.png`) });
    // Timing is noise on CI's loaded runners (INSPA_E2E_SKIP_PERF, as the perf spec): recorded there, asserted locally.
    test.info().annotations.push({ type: "long tasks", description: `${r.name}: ${JSON.stringify(long.map(Math.round))}` });
    if (!process.env.INSPA_E2E_SKIP_PERF)
      expect(
        long.filter((d) => d > 50),
        `long tasks on Remove and Undo (${r.name})`,
      ).toEqual([]);
    await context.close();
  }
});
