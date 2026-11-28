// Playwright project `pages` (derived from this file, see e2e/projects.mjs): Pages tab (#264): open a second route → inline text edit → History step shows its route; starts `inspa` itself
//
// E2E for the Pages tab (#264): open Pages → the demo's routes are listed (found from its nav
// links) → click Settings → the canvas navigates (no reload) and the top bar shows /settings →
// double-click the brand text and change it inline → History lists the step with its route.
// Back in the top bar returns the canvas to the first page.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa, menuClick } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-pages-");
  const started = await startInspa(tmp);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("Pages → second route → inline text edit → History step remembers the route", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "layout", "Sidebar.tsx");
  const original = readFileSync(file, "utf8");
  expect(original).toContain(">Ledgerly<");

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible({ timeout: 30_000 }));
  await expect(page.getByTestId("current-route")).toHaveText("/invoices", { timeout: 15_000 });

  await openPanel(page, "pages");
  const panel = page.getByTestId("pages-panel");
  await expect(panel).toContainText("From the links in your app");
  for (const label of ["Dashboard", "Invoices", "Customers", "Settings"]) await expect(panel).toContainText(label);
  await expect(page.getByTestId("page-/invoices")).toHaveAttribute("aria-current", "page");

  await page.getByTestId("page-/settings").click();
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 15_000 }), 60_000);
  await expect(page.getByTestId("current-route")).toHaveText("/settings");
  await expect(page.getByTestId("page-/settings")).toHaveAttribute("aria-current", "page");

  // Inline text edit on the second page: the sidebar's brand is static JSX text.
  const brand = app.getByText("Ledgerly", { exact: true });
  await expect(async () => {
    await brand.click();
    await expect(page.getByTestId("selection-chip")).toContainText("Sidebar.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await brand.dblclick();
  await expect(brand).toHaveAttribute("contenteditable", /plaintext-only|true/, { timeout: 10_000 });
  await page.keyboard.type("Ledgerly HQ");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect.poll(() => readText(file), { timeout: 60_000 }).toContain(">Ledgerly HQ<");
  await expectInApp(page, () => expect(app.getByText("Ledgerly HQ", { exact: true })).toBeVisible({ timeout: 20_000 }));

  await openPanel(page, "history");
  const step = page.getByTestId("history-step-1");
  await expect(step).toContainText('Text: "Ledgerly" → "Ledgerly HQ"');
  await expect(page.getByTestId("history-route-1")).toHaveText("/settings");

  // Going back to the first page (Ink v8 dropped the top bar's Back: the Pages list does it); the step now offers to open its page.
  await openPanel(page, "pages");
  await page.getByTestId("page-/invoices").click();
  await openPanel(page, "history");
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible({ timeout: 15_000 }), 60_000);
  await expect(page.getByTestId("current-route")).toHaveText("/invoices");
  const offer = page.getByTestId("history-offer-1");
  await expect(offer).toContainText("Made on /settings");
  await offer.getByRole("button", { name: "Open /settings" }).click();
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 15_000 }), 60_000);
});

test("Pages with Breakpoints (#263): every frame follows the Pages tab and navigation in any one frame", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(inspaUrl);
  const single = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(single.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible({ timeout: 30_000 }));
  await expect(page.getByTestId("current-route")).toHaveText("/invoices", { timeout: 15_000 });

  // Go to Settings first: the breakpoint frames then open there, not on the app's first page.
  await openPanel(page, "pages");
  await page.getByTestId("page-/settings").click();
  await expect(single.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 10_000 });

  await menuClick(page.getByRole("button", { name: "Breakpoints", exact: true }), "viewport-menu");
  const frames = ["Phone 390px", "Tablet 834px", "Desktop 1440px"].map((t) => page.frameLocator(`iframe[title="Your app at ${t}"]`));
  const allOn = async (name: string) => {
    for (const f of frames) await expect(f.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: 15_000 });
  };
  await allOn("Settings");
  await expect(page.getByTestId("current-route")).toHaveText("/settings");

  // The Pages tab moves every frame.
  await page.getByTestId("page-/customers").click();
  await allOn("Customers");
  await expect(page.getByTestId("current-route")).toHaveText("/customers");

  // The app navigating itself in one frame (not the active one) updates the top bar and the others.
  await frames[2]!.locator("body").evaluate(() => {
    window.history.pushState(null, "", "/dashboard");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  });
  await expect(page.getByTestId("current-route")).toHaveText("/dashboard", { timeout: 10_000 });
  await allOn("Dashboard");

  // Choosing a page moves every frame again (Ink v8 dropped the top bar's Back).
  await openPanel(page, "pages");
  await page.getByTestId("page-/customers").click();
  await expect(page.getByTestId("current-route")).toHaveText("/customers", { timeout: 10_000 });
  await allOn("Customers");

  // One viewport again: it opens on the same page.
  await menuClick(page.getByRole("button", { name: "Breakpoints", exact: true }), "viewport-menu");
  await expect(single.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("current-route")).toHaveText("/customers");
});
