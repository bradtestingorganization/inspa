// Playwright project `editor-discovery-camera` (derived from this file, see e2e/projects.mjs): discovery never moves
// the camera (#1230; product on #1526, CS-1; master doc › V3-02, E03 Canvas SH-3 live from 40%). A fresh Ledgerly
// whose routes are cut to one page (/invoices), behind ?editor=2, INSPA_AGENT=fake, in a 1280 × 800 window.
// 1. Cold first open: the first open fits the one screen at a live zoom, and the first-open link scan (which saves the
//    layout again seconds later) leaves the camera exactly where the person first saw it. With one route the scan
//    usually finds no new screen, so step 2 is the one that adds a screen.
// 2. A screen arrives mid-session with the camera untouched (SR-6, `inspa:routes-added`): the camera does not move,
//    Invoices stays live, the new screen is on the canvas. ⇧1, the person's own fit, still takes both in.
import type { ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const zoomOf = async (page: Page) => Number(((await page.getByTestId("editor-zoom-pct").textContent()) ?? "").replace("%", "")) / 100;
/** The camera as the world layer draws it (its transform), so a pan shows as well as a zoom. */
const cameraOf = (page: Page) => page.getByTestId("editor-world").evaluate((el) => getComputedStyle(el).transform);

const frameOf = (page: Page, route: RegExp) => page.locator("[data-frame]").filter({ has: page.getByTestId("editor-frame-route").filter({ hasText: route }) });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-discovery-camera-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  removeDir(app);
});

test("a cold first open fits once; a screen found later never moves the camera; ⇧1 still fits all", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/api/routes", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { routes: Array<{ path: string; dynamic: boolean }> };
    const invoices = body.routes.find((r) => r.path === "/invoices");
    expect(invoices).toBeTruthy();
    await route.fulfill({ response: res, json: { ...body, routes: [invoices] } });
  });
  // Every camera the world layer draws, from the page's side, so a refit is seen however soon it lands and goes.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __cams: string[] }).__cams = seen;
    const read = () => {
      const w = document.querySelector('[data-testid="editor-world"]');
      const z = document.querySelector('[data-testid="editor-zoom-pct"]')?.textContent ?? "";
      if (!w || !z) return;
      const t = `${z} ${getComputedStyle(w).transform}`;
      if (seen[seen.length - 1] !== t) seen.push(t);
    };
    // The first-open link scan's hidden frame (hostPages.ts scanLinks): removed once the scan is done.
    const flags = window as unknown as { __scanDone?: boolean };
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.removedNodes)) if (n instanceof HTMLIFrameElement && n.getAttribute("aria-hidden") === "true") flags.__scanDone = true;
    }).observe(document, { subtree: true, childList: true });
    new MutationObserver(read).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["style"] });
  });
  await page.goto(new URL("/?editor=2", baseUrl).toString());

  const invoices = frameOf(page, /^\/invoices$/);
  await expect(invoices).toHaveCount(1, { timeout: 30_000 });
  await expect(invoices.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });
  // 1. The person sees the first open's camera; the link scan (6 s at most for one page) then saves again.
  const firstSeen = await cameraOf(page);
  const firstZoom = await zoomOf(page);
  expect(firstZoom).toBeGreaterThanOrEqual(0.4);
  const before = (await page.evaluate(() => (window as unknown as { __cams: string[] }).__cams)).length;
  await expect.poll(() => page.evaluate(() => (window as unknown as { __scanDone?: boolean }).__scanDone === true), { timeout: 20_000 }).toBe(true);
  // The scan's save, its mirror and any fit it asked for land within a frame or two.
  await page.waitForTimeout(800);
  const afterScan = (await page.evaluate(() => (window as unknown as { __cams: string[] }).__cams)).slice(before - 1);
  expect(afterScan.length, `cameras after the first open: ${afterScan.join(" | ")}`).toBeLessThanOrEqual(1);
  expect(await cameraOf(page)).toBe(firstSeen);

  // 2. A screen arrives mid-session, the camera untouched.
  const frames = await page.locator("[data-frame]").count();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("inspa:routes-added", { detail: { routes: ["/customers"] } })));
  await expect(page.locator("[data-frame]")).toHaveCount(frames + 1, { timeout: 15_000 });
  await page.waitForTimeout(800);
  const all = await page.evaluate(() => (window as unknown as { __cams: string[] }).__cams);
  expect(all.slice(before - 1).length, `cameras: ${all.join(" | ")}`).toBeLessThanOrEqual(1);
  expect(await cameraOf(page)).toBe(firstSeen);
  expect(await zoomOf(page)).toBe(firstZoom);
  await expect(invoices.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });

  // The person's own fit (⇧1) still takes every screen in.
  await page.locator("[data-testid=editor-canvas]").click({ position: { x: 8, y: 400 } });
  await page.keyboard.press("Shift+Digit1");
  await expect.poll(() => zoomOf(page), { timeout: 5_000 }).toBeLessThan(firstZoom);
});
