// Playwright project `request-states` (derived from this file, see e2e/projects.mjs): forced request states (#307): Requests → Loading holds the demo's fetch (spinner), off → table, Request error → error state; starts `inspa` itself
//
// E2E for forced request states (#307), on the demo (whose Invoices page loads `GET /api/invoices`
// with fetch): Inspector → Requests → Loading holds that request, so the iframe shows the page's
// spinner and the canvas bar counts it; switching Loading off releases it and the table shows.
// Request error answers it with a 500 and the page's error state shows.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-request-states-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString(); // canvas home is "/" (#327)
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Loading holds the page's request (spinner), off releases it (table); Request error shows the error state", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const table = frame.getByRole("table");
  const spinner = frame.getByRole("status").filter({ hasText: "Loading invoices" });
  const failed = frame.getByRole("alert").filter({ hasText: "We couldn't load your invoices" });
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const row = panel.getByRole("group", { name: "Requests" });
  const bar = page.getByTestId("request-state-bar");

  await page.goto(inspaUrl);
  await expect(table).toBeVisible({ timeout: 30_000 });
  await openPanel(page, "inspector");
  await expect(row).toBeVisible({ timeout: 15_000 });

  await test.step("Loading: the page reloads with its request held and shows its spinner", async () => {
    await row.getByRole("button", { name: "Loading" }).click();
    await expect(spinner).toBeVisible({ timeout: 15_000 });
    await expect(bar).toContainText("Forced: Loading (1 request held)", { timeout: 15_000 });
    await expect(table).toHaveCount(0);
    // The request really is held: no /api/invoices response arrives for a second. This is a
    // deliberate bounded wait (proving something stays pending), asserted on rather than slept:
    // it fails as soon as a response arrives, then the spinner must still be up and no table.
    const released = await page
      .waitForResponse((r) => new URL(r.url()).pathname.endsWith("/api/invoices"), { timeout: 1000 })
      .then(() => true, () => false);
    expect(released, "GET /api/invoices should stay held while Loading is on").toBe(false);
    await expect(spinner).toBeVisible();
    await expect(table).toHaveCount(0);
  });

  await test.step("Loading off: the held request goes out and the table shows", async () => {
    await row.getByRole("button", { name: "Loading" }).click();
    await expect(table).toBeVisible({ timeout: 15_000 });
    await expect(spinner).toHaveCount(0);
    await expect(bar).toHaveCount(0);
  });

  await test.step("Request error: the page reloads and its request gets a 500", async () => {
    await row.getByRole("button", { name: "Request error" }).click();
    await expect(failed).toBeVisible({ timeout: 15_000 });
    await expect(bar).toContainText("Forced: Request error (500)");
    await row.getByRole("button", { name: "Request error" }).click();
    await expect(table).toBeVisible({ timeout: 15_000 });
    await expect(bar).toHaveCount(0);
  });
});
