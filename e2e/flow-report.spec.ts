// Playwright project `flow-report` (derived from this file, see e2e/projects.mjs): a flow's Report on the canvas home (#1379): one row per step with Live / Loading / Empty / Error (shown, missing, n/a), the off-system count and Changed; the summary line (steps, branches, dead ends); a cell opens the screen in that state; Copy as Markdown; starts `inspa` itself
//
// E2E for the flow report (#1379), on a three-step flow of the invoices example
// (/invoices → /dashboard → /settings; the app declares the data states `empty` and `error`,
// which only the Invoices page has a design for):
//   - Flows → Report opens a table with one row per step; the summary says 3 steps;
//   - /invoices shows Empty and Error; /dashboard and /settings render them like Live: missing;
//   - the off-system count is a number per step; nothing in the project changes;
//   - clicking a cell opens the editor on the screen in that state;
//   - Copy as Markdown puts the same table on the clipboard.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import { type ChildProcess, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const WORKSPACE = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/dashboard", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/settings", viewport: "desktop", x: 2800, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Pay an invoice", screens: ["s1", "s2", "s3"] }],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-flow-report-");
  seedWorkspace(tmp, WORKSPACE);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const report = (page: Page) => page.getByTestId("flow-report");
const row = (page: Page, id: string) => report(page).locator(`[data-testid="flow-report-row"][data-screen="${id}"]`);
const cell = (page: Page, id: string, col: string) => row(page, id).locator(`[data-testid="flow-report-cell"][data-col="${col}"]`);
async function openReport(page: Page) {
  await page.getByTestId("outline-flows-tab").click();
  await page.getByTestId("flows-panel").getByTestId("flow-report-open").click();
  await expect(report(page)).toBeVisible();
}

test("flow report: a row per step with its states, the summary, cells that open the screen, and Markdown", async ({ page, context }) => {
  test.setTimeout(420_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(3);
  const status = () => execFileSync("git", ["status", "--porcelain"], { cwd: tmp, encoding: "utf8" });
  const before = status();

  await test.step("Report: one row per step, the columns, and the summary line", async () => {
    await openReport(page);
    await expect(report(page).getByRole("columnheader")).toHaveText(["Step", "Live", "Loading", "Empty", "Error", "Off-system", "Changed"]);
    await expect(report(page).getByTestId("flow-report-row")).toHaveCount(3);
    await expect(report(page).getByTestId("flow-report-row").locator(".ip-flowreport-step")).toHaveText(["1. /invoices", "2. /dashboard", "3. /settings"]);
    await expect(report(page).getByTestId("flow-report-summary")).toContainText("3 steps");
    // Every cell is read from the running app: wait until nothing is being checked.
    await expect(report(page)).toHaveAttribute("data-complete", "true", { timeout: 300_000 });
    await expect(report(page).locator('[data-cell="checking"]')).toHaveCount(0);
  });

  await test.step("states: /invoices has Empty and Error; the other pages render them like Live (missing)", async () => {
    for (const id of ["s1", "s2", "s3"]) await expect(cell(page, id, "live")).toHaveText("shown");
    await expect(cell(page, "s1", "empty")).toHaveText("shown");
    await expect(cell(page, "s1", "error")).toHaveText("shown");
    for (const id of ["s2", "s3"]) {
      await expect(cell(page, id, "empty")).toHaveText("missing");
      await expect(cell(page, id, "error")).toHaveText("missing");
      // These pages make no requests, so holding them changes nothing either.
      await expect(cell(page, id, "loading")).toHaveText("missing");
    }
    // Off-system: a count per step, from the design check.
    for (const id of ["s1", "s2", "s3"]) await expect(cell(page, id, "off-system")).toHaveText(/^\d+$/);
    // Nothing was changed in this session.
    await expect(report(page).getByTestId("flow-report-changed")).toHaveText(["—", "—", "—"]);
    // The demo's pages only link through the sidebar: no step has a link onward of its own.
    await expect(report(page).getByTestId("flow-report-summary")).toHaveText("3 steps · 0 branches · 2 dead ends");
    await expect(report(page).getByTestId("flow-report-dead-end")).toHaveCount(2);
    await test.info().attach("flow-report.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "flow-report.png") });
  });

  await test.step("Copy as Markdown: the same table on the clipboard", async () => {
    await report(page).getByTestId("flow-report-copy").click();
    await expect(report(page).getByTestId("flow-report-copied")).toHaveText("Copied the report as Markdown");
    const md = await page.evaluate(() => navigator.clipboard.readText());
    expect(md).toContain("### Flow report: Pay an invoice");
    expect(md).toContain("3 steps · 0 branches · 2 dead ends");
    expect(md).toContain("| Step | Live | Loading | Empty | Error | Off-system | Changed |");
    expect(md).toMatch(/\| 1\. \/invoices \(dead end\) \| shown \| \w+ \| shown \| shown \| \d+ \| — \|/);
    expect(md).toMatch(/\| 2\. \/dashboard \(dead end\) \| shown \| missing \| missing \| missing \| \d+ \| — \|/);
    expect(md).toMatch(/\| 3\. \/settings \| shown \| missing \| missing \| missing \| \d+ \| — \|/);
  });

  await test.step("it reports only: nothing in the project changed", async () => {
    expect(status()).toBe(before);
    const ws = JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as { flows: unknown };
    expect(ws.flows).toEqual(WORKSPACE.flows);
  });

  await test.step("clicking a cell opens the screen in that state", async () => {
    await cell(page, "s1", "empty").click();
    await expect(page.locator('iframe[title="Your app"]')).toHaveAttribute("src", /\/invoices\?state=empty/, { timeout: 30_000 });
    await expect(page.frameLocator('iframe[title="Your app"]').getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 15_000 });
    // The Live cell opens the screen as it is.
    await openReport(page);
    await cell(page, "s2", "live").click();
    await expect(page.locator('iframe[title="Your app"]')).toHaveAttribute("src", /\/dashboard$/, { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 15_000 });
  });

  await test.step("the report is in the omnibar too, and Esc closes it", async () => {
    await page.getByTestId("canvas-space").focus();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("option", { name: /Flow report… Pay an invoice/ }).click();
    await expect(report(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(report(page)).toHaveCount(0);
    await expect(page.getByTestId("canvas-home")).toBeVisible();
  });
});
