// Playwright project `check-in-chrome` (derived from this file, see e2e/projects.mjs): Check in Chrome (#235; master
// doc › E04 Frames FR-11, E10 Composer CM-3b; Decisions › Desktop shell) on examples/ledgerly, INSPA_AGENT=fake, in the
// browser build (no Tauri: each frame opens with window.open, one window per frame, in the click's own task):
//   1. two frames selected, the frame menu's Check in Chrome opens two pages, at each frame's own URL, in order;
//   2. a frame outside the selection goes alone;
//   3. the composer's /check-in-chrome opens the selected frame; with nothing selected it says to select one.
// The desktop half (Tauri's opener with Chrome, the per-OS app name) is the platform lane's; the page reading
// `__inspa_theme` is the overlay's (engine). Neither is exercised here.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "phone", x: 0, y: 960, w: 390, h: 844 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-check-in-chrome-");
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
const header = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-header");
const notice = (page: Page) => page.getByTestId("editor-chrome-notice");

async function open(page: Page) {
  // The first-edit hint (#1393) steps the "Add N more" pages bar down onto the top frame's header: a used project.
  await page.addInitScript(() => localStorage.setItem("inspa.hint.first-edit.Ledgerly", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toHaveAttribute("data-editor", "2");
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // V3-02 safe-area fit puts the 1804px vertical stack under 40% (picture LOD); step up to 50% and pan slightly down so s1's header clears top islands.
  await page.keyboard.press("Control+=");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(200);
  await expect(page.getByTestId("editor-zoom-pct")).toHaveText("50%");
  // Both frames have a live page before anything opens.
  for (const id of ["s1", "s2"]) await expect(frame(page, id).locator("iframe")).toHaveAttribute("src", /^https?:/, { timeout: 30_000 });
}

/** The URL a frame shows: what Check in Chrome must open (same origin, same route). */
async function frameUrl(page: Page, id: string): Promise<URL> {
  const src = await frame(page, id).locator("iframe").first().getAttribute("src");
  return new URL(src!);
}

/** Records every page the context opens from now on (attached before the click, so none is missed). */
function popups(context: BrowserContext): Page[] {
  const seen: Page[] = [];
  context.on("page", (p) => seen.push(p));
  return seen;
}

/** Waits for `n` new pages and for each to leave about:blank; their URLs, in the order they opened. */
async function opened(seen: Page[], n: number): Promise<URL[]> {
  await expect.poll(() => seen.length, { timeout: 15_000 }).toBe(n);
  for (const p of seen) await p.waitForURL((u) => u.protocol.startsWith("http"), { timeout: 15_000 });
  return seen.map((p) => new URL(p.url()));
}

/** Right-click on the header opens the frame menu (FR-11) and keeps the selection. Only the wide Dashboard header has its chips at this zoom (FR-2 hides them under 260 px). */
async function openMenu(page: Page, id: string) {
  await header(page, id).click({ position: { x: 30, y: 8 }, button: "right" });
  await expect(page.getByTestId("editor-frame-menu")).toBeVisible();
}

test("two selected frames: Check in Chrome opens two pages at their frames' URLs", async ({ page, context }) => {
  await open(page);
  await header(page, "s1").click({ position: { x: 30, y: 8 } });
  await header(page, "s2").click({ position: { x: 30, y: 8 }, modifiers: ["Shift"] });
  const [u1, u2] = [await frameUrl(page, "s1"), await frameUrl(page, "s2")];
  expect(u1.pathname).toBe("/dashboard");
  expect(u2.pathname).toBe("/invoices");

  await openMenu(page, "s1");
  const seen = popups(context);
  await page.getByTestId("editor-frame-menu").locator('[data-item="openInChrome"]').click();
  const urls = await opened(seen, 2);
  expect(urls.map((u) => u.origin)).toEqual([u1.origin, u2.origin]);
  expect(urls.map((u) => u.pathname)).toEqual(["/dashboard", "/invoices"]);
  await expect(notice(page)).toHaveCount(0);
  // Nothing else opens late.
  await page.waitForTimeout(500);
  expect(seen).toHaveLength(2);
  for (const p of seen) await p.close();
});

test("the ⋯ chip keeps the selection: two pages open", async ({ page, context }) => {
  await open(page);
  await header(page, "s1").click({ position: { x: 30, y: 8 } });
  await header(page, "s2").click({ position: { x: 30, y: 8 }, modifiers: ["Shift"] });
  await header(page, "s1").hover();
  await frame(page, "s1").getByTestId("editor-frame-menu-chip").click();
  await expect(page.getByTestId("editor-frame-menu")).toBeVisible();
  const seen = popups(context);
  await page.getByTestId("editor-frame-menu").locator('[data-item="openInChrome"]').click();
  const urls = await opened(seen, 2);
  expect(urls.map((u) => u.pathname)).toEqual(["/dashboard", "/invoices"]);
  await page.waitForTimeout(500);
  expect(seen).toHaveLength(2);
  for (const p of seen) await p.close();
});

test("a frame outside the selection goes alone", async ({ page, context }) => {
  await open(page);
  await header(page, "s2").click({ position: { x: 30, y: 8 } });
  await openMenu(page, "s1");
  const seen = popups(context);
  await page.getByTestId("editor-frame-menu").locator('[data-item="openInChrome"]').click();
  const urls = await opened(seen, 1);
  expect(urls[0]!.pathname).toBe("/dashboard");
  await page.waitForTimeout(500);
  expect(seen).toHaveLength(1);
  for (const p of seen) await p.close();
});

test("the palette's /check-in-chrome opens the selection; with nothing selected it says to select a frame", async ({ page, context }) => {
  await open(page);
  // Nothing selected: one plain sentence, no window.
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("/check-in");
  const row = page.getByTestId("composer-sugg").getByText("check-in-chrome");
  await expect(row).toBeVisible();
  let seen = popups(context);
  await row.click();
  await expect(notice(page)).toContainText("Select a frame first");
  await expect(notice(page)).not.toContainText("http");
  expect(seen).toHaveLength(0);
  await notice(page).getByRole("button", { name: "Dismiss" }).click();

  await header(page, "s2").click({ position: { x: 30, y: 8 } });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("/check-in");
  seen = popups(context);
  await page.getByTestId("composer-sugg").getByText("check-in-chrome").click();
  const urls = await opened(seen, 1);
  expect(urls[0]!.pathname).toBe("/invoices");
  await expect(notice(page)).toHaveCount(0);
  for (const p of seen) await p.close();
});
