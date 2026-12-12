// Playwright project `editor-checks` (derived from this file, see e2e/projects.mjs): dismissing a Checks finding
// (#882; master doc › E08 Panels, PN-8: "Dismiss (×) hides a finding for this project and takes it off the badge;
// Show dismissed at the end of the list brings it back") on examples/ledgerly:
//   1. Dismissing a finding drops the panel's and the rail badge's count by one, writes no code, and the finding stays
//      gone after a reload.
//   2. Show dismissed lists it greyed, and Restore brings it and its count back.
//   3. Keyboard: the × is reached with Tab from its row and works with Enter.
// Ledgerly is all on-token, so the copy gets one real off-token value (a 13px margin-bottom on the Sidebar's Help) to
// dismiss; it is committed, so Dismiss's "writes no code" check starts from a clean tree.
// Screenshots of the panel with a dismissed finding shown, in light and dark, go to the test's output folder (the
// polish pass); INSPA_E2E_VIDEO=1 also records a video of the run.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-checks-");
  appendFileSync(join(app, "src/layout/Sidebar.css"), "\n.sidebar__help {\n  margin-bottom: 13px;\n}\n");
  execFileSync("git", ["commit", "-qam", "off-token margin", "--no-gpg-sign"], { cwd: app });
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

/** The working tree's changes in the demo copy (Dismiss must write none). */
const changes = () => execFileSync("git", ["status", "--porcelain"], { cwd: app, encoding: "utf8" });

async function openChecks(page: Page, reload = false) {
  await page.setViewportSize({ width: 1440, height: 900 });
  if (reload) await page.reload();
  else await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  // Select the screen from Screens, then open Checks on it.
  if ((await page.getByTestId("rail-screens").getAttribute("aria-expanded")) !== "true") await page.getByTestId("rail-screens").click();
  await page.getByRole("listbox", { name: "Screens" }).getByRole("option").filter({ hasText: "Dashboard" }).click();
  await expect(page.getByRole("listitem", { name: "Dashboard, /dashboard" })).toHaveAttribute("data-selected", "");
  await page.getByTestId("rail-checks").click();
  await expect(page.getByTestId("checks-list")).toBeVisible({ timeout: 20_000 });
}

const count = (page: Page) => page.getByTestId("editor-panel-count");
const badge = async (page: Page) => {
  const label = (await page.getByTestId("rail-checks").getAttribute("aria-label")) ?? "";
  // V3-06 › Keys: the button names its count as "Checks, 4 issues".
  const m = /, (\d+) issues?$/.exec(label);
  return m ? Number(m[1]) : 0;
};

test.describe.configure({ timeout: 90_000 });

test("dismiss takes a finding off the list and the badge, writes no code, and holds after a reload; Restore brings it back", async ({ page }, info) => {
  await openChecks(page);
  const rows = page.getByTestId("checks-row");
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  expect(n).toBeGreaterThan(0);
  await expect(count(page)).toHaveText(String(n));
  await expect.poll(() => badge(page)).toBeGreaterThanOrEqual(n);
  const before = await badge(page);
  const dirty = changes();

  const first = rows.first();
  const text = (await first.locator(".t").textContent()) ?? "";
  const x = first.getByRole("button", { name: "Dismiss" });
  const xb = await x.boundingBox();
  expect(xb && [Math.round(xb.width), Math.round(xb.height)]).toEqual([24, 24]);
  await first.hover();
  await page.getByTestId("editor-panel").screenshot({ path: info.outputPath("checks-finding-light.png") });
  await x.click();

  await expect(rows).toHaveCount(n - 1);
  await expect(count(page)).toHaveText(String(n - 1));
  await expect.poll(() => badge(page)).toBe(before - 1);
  expect(changes()).toBe(dirty);

  // A reload: still dismissed, still off the badge.
  await openChecks(page, true);
  await expect(rows).toHaveCount(n - 1, { timeout: 20_000 });
  await expect.poll(() => badge(page)).toBe(before - 1);

  // Show dismissed lists it greyed, with Restore.
  const show = page.getByTestId("checks-show-dismissed");
  await expect(show).toHaveText("Show dismissed");
  await show.click();
  const gone = page.getByTestId("checks-dismissed-row");
  await expect(gone).toHaveCount(1);
  await expect(gone.locator(".t")).toHaveText(text);
  expect(Number(await gone.locator(".t").evaluate((e) => getComputedStyle(e).opacity))).toBeLessThan(1);

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.getByTestId("editor-panel").screenshot({ path: info.outputPath(`checks-dismissed-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });

  await gone.getByRole("button", { name: "Restore" }).click();
  await expect(rows).toHaveCount(n);
  await expect(count(page)).toHaveText(String(n));
  await expect.poll(() => badge(page)).toBe(before);
  await expect(show).toHaveCount(0);
});

test("keyboard: Tab reaches the × from its row, and Enter dismisses", async ({ page }, info) => {
  await openChecks(page);
  const rows = page.getByTestId("checks-row");
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  const before = await badge(page);
  const first = rows.first();
  await first.focus();
  // Fix (when the finding has one) comes first, then the ×.
  await page.keyboard.press("Tab");
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if ((await focused()) === "checks-fix") await page.keyboard.press("Tab");
  await expect(first.getByRole("button", { name: "Dismiss" })).toBeFocused();
  await page.getByTestId("editor-panel").screenshot({ path: info.outputPath("checks-dismiss-focus.png") });
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(n - 1);
  await expect.poll(() => badge(page)).toBe(before - 1);

  // Put it back for the next run of this project.
  await page.getByTestId("checks-show-dismissed").click();
  await page.getByTestId("checks-dismissed-row").first().getByRole("button", { name: "Restore" }).click();
  await expect(rows).toHaveCount(n);
});

// #1343: Checks opened on a screen whose page is still loading (its first ask goes to a page about to be replaced)
// asks again once the page is up, and doesn't say "No answer from the page" while it loads.
test("a screen still loading when Checks opens lists its findings once it loads, without giving up on it", async ({ page }) => {
  let held = false;
  await page.route("**/*", async (route) => {
    const r = route.request();
    if (!held && r.isNavigationRequest() && r.frame() !== page.mainFrame()) {
      held = true;
      await new Promise((ok) => setTimeout(ok, 9_000));
    }
    await route.continue().catch(() => {});
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  if ((await page.getByTestId("rail-screens").getAttribute("aria-expanded")) !== "true") await page.getByTestId("rail-screens").click();
  await page.getByRole("listbox", { name: "Screens" }).getByRole("option").filter({ hasText: "Dashboard" }).click();
  await page.getByTestId("rail-checks").click();
  expect(held, "the screen's page load was held").toBe(true);
  const gaveUp = page.getByText("No answer from the page");
  const list = page.getByTestId("checks-list");
  await expect(gaveUp.or(list)).toBeVisible({ timeout: 30_000 });
  await expect(gaveUp).toHaveCount(0);
  await expect(page.getByTestId("checks-row").first()).toBeVisible();
});
