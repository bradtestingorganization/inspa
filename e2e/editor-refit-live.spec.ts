// Playwright project `editor-refit-live` (derived from this file, see e2e/projects.mjs): a screen found mid-session
// never takes the screen in use below live zoom (#1230; master doc › E03 Canvas SH-3, live from 40%; POL-Feel).
// A fresh Ledgerly whose routes are cut to one page (/invoices), behind ?editor=2, INSPA_AGENT=fake, in a 1280 × 800
// window: the first open fits the one screen at a live zoom (76%). A screen then arrives mid-session through the host's
// own path for pages a run added (SR-6, `inspa:routes-added` -> withAddedScreens, a save that asks for a refit, the
// same refit the first open's link scan asks for). Fitting both would land at 35%, so the camera stays where it is:
// no zoom below 40% at any point, Invoices still live, the new screen on the canvas. ⇧1 (the person's fit) fits both.
// (Without the fix the readout goes 76% then 34%.) The scan itself is not the trigger here: on Ledgerly it finds a
// sidebar link only some of the time, which made the spec flaky.
import type { ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const zoomOf = async (page: Page) => Number(((await page.getByTestId("editor-zoom-pct").textContent()) ?? "").replace("%", "")) / 100;

const frameOf = (page: Page, route: RegExp) => page.locator("[data-frame]").filter({ has: page.getByTestId("editor-frame-route").filter({ hasText: route }) });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-refit-live-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  removeDir(app);
});

test("the scan's new screen keeps the live screen live; ⇧1 still fits both", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/api/routes", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { routes: Array<{ path: string; dynamic: boolean }> };
    const invoices = body.routes.find((r) => r.path === "/invoices");
    expect(invoices).toBeTruthy();
    await route.fulfill({ response: res, json: { ...body, routes: [invoices] } });
  });
  // Every zoom the readout shows, from the page's side, so the first open's fit is seen however soon the scan lands.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __zooms: string[] }).__zooms = seen;
    new MutationObserver(() => {
      const t = document.querySelector('[data-testid="editor-zoom-pct"]')?.textContent ?? "";
      if (t && seen[seen.length - 1] !== t) seen.push(t);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(new URL("/?editor=2", baseUrl).toString());

  const invoices = frameOf(page, /^\/invoices$/);
  await expect(invoices).toHaveCount(1, { timeout: 30_000 });
  await expect(invoices.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });
  // Let the first open's link scan finish (one page, 6 s at most), then a screen arrives mid-session.
  await page.waitForTimeout(2_000);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("inspa:routes-added", { detail: { routes: ["/customers"] } })));
  await expect(page.locator("[data-frame]")).toHaveCount(2, { timeout: 15_000 });
  // Let any refit land (the mirror and the fit effect run within a frame or two).
  await page.waitForTimeout(800);
  const zooms = await page.evaluate(() => (window as unknown as { __zooms: string[] }).__zooms);
  const after = await zoomOf(page);
  // The first open fitted the one screen at a live zoom, and the camera is still there: Invoices runs live.
  expect(zooms.length, `zooms seen: ${zooms.join(", ")}`).toBeGreaterThan(0);
  expect(Number(zooms[zooms.length - 1]!.replace("%", "")) / 100).toBe(after);
  expect(after, `zooms seen: ${zooms.join(", ")}`).toBeGreaterThanOrEqual(0.4);
  expect(
    zooms.every((z) => Number(z.replace("%", "")) >= 40),
    `zooms seen: ${zooms.join(", ")}`,
  ).toBe(true);
  await expect(invoices.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });

  // The person's own fit (⇧1) still takes both screens in, below live zoom.
  await page.locator("[data-testid=editor-canvas]").click({ position: { x: 8, y: 400 } });
  await page.keyboard.press("Shift+Digit1");
  await expect.poll(() => zoomOf(page), { timeout: 5_000 }).toBeLessThan(0.4);
});
