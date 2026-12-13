// Crash reports from a frame and from inspa going away (FB-2, #1535; master doc › PM-Specs-FB), on a Ledgerly demo copy
// whose Invoices table really throws (`TypeError: items is undefined`), INSPA_AGENT=fake. The daemon crash toast, the
// sheet and Never for a daemon crash are in editor-feedback.spec.ts.
//   1. A frame crash raises the toast "inspa hit a problem · Send report" once, and nothing opens before the click.
//      Send report opens the sheet with the screen's error in What happened; Open in GitHub opens the issue link, which
//      carries it and the redacted setup. The frame crash card's own Send report opens the same sheet.
//   2. A report too long for a link (FB-3's length guard: `/api/feedback/url` answers `clipboard`, answered here by
//      page.route until the daemon's link builder sends it): the diagnostics are on the clipboard after the click and the
//      sheet says to paste them.
//   3. Settings › Privacy › Never: a frame crash shows its card, but no toast.
//   4. inspa stops: the daemon-lost banner's Send report opens the sheet, and Open in GitHub still opens a link the
//      browser builds from what the sheet shows (github.com is answered by page.route throughout).
import type { ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
};
const FILE = "src/billing/InvoiceTable.tsx";
const CRASH_TEXT = "The screen Invoices crashed";

test.describe.configure({ mode: "serial" });

/** Polish evidence (FB_SHOTS=<dir>): screenshots of the frame crash toast and the sheets, and a video of the run. */
const SHOTS = process.env.FB_SHOTS;
if (SHOTS) test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

test.describe("crash reports from a frame and from inspa going away (FB-2, #1535)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-feedback-crash-");
    seedWorkspace(app, WORKSPACE);
    const lines = readFileSync(join(app, FILE), "utf8").split("\n");
    const at = lines.findIndex((l) => l.startsWith("export function InvoiceTable("));
    expect(at).toBeGreaterThanOrEqual(0);
    lines.splice(at + 1, 0, '  throw new TypeError("items is undefined");');
    writeFileSync(join(app, FILE), lines.join("\n"));
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa, { descendants: true });
    if (app) await removeDir(app);
  });

  /** Opens the editor with both frames in view; github.com is answered here. Returns the URLs the browser opened. */
  async function open(page: Page): Promise<string[]> {
    const opened: string[] = [];
    await page.context().route(/^https:\/\/github\.com\//, (route) => {
      opened.push(route.request().url());
      return route.fulfill({ status: 200, contentType: "text/html", body: "<title>stub</title>" });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.keyboard.press("Shift+!");
    return opened;
  }

  const crashCard = (page: Page) => page.locator('[data-frame="s2"]').getByTestId("editor-frame-status-card");
  const crashToast = (page: Page) => page.getByTestId("editor-toast").filter({ hasText: "inspa hit a problem" });

  async function openInGitHub(page: Page, opened: string[]): Promise<URL> {
    const popup = page.waitForEvent("popup");
    await page.getByTestId("feedback-open").click();
    await (await popup).waitForLoadState("domcontentloaded").catch(() => {});
    await expect.poll(() => opened.length, { timeout: 10_000 }).toBe(1);
    return new URL(opened[0]!);
  }

  test("a frame crash offers Send report once; the link carries the screen's error", async ({ page }) => {
    const opened = await open(page);
    await expect(crashCard(page)).toHaveAttribute("data-status", "crashed", { timeout: 30_000 });
    const toast = crashToast(page);
    await expect(toast).toBeVisible({ timeout: 10_000 });
    await expect(toast).toHaveCount(1);
    expect(opened, "nothing opened before the click").toEqual([]);
    await shot(page, "frame-crash-toast");

    await toast.getByTestId("editor-toast-action").click();
    const sheet = page.getByTestId("sheet-feedback");
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("feedback-doing")).toHaveValue(new RegExp(`^${CRASH_TEXT}: .*items is undefined`));
    await expect(page.getByTestId("feedback-include")).toBeChecked();
    await page.getByTestId("feedback-details").locator("summary").click();
    await expect(page.getByTestId("feedback-diagnostics")).toHaveValue(/### Setup/, { timeout: 30_000 });
    await shot(page, "frame-crash-sheet");
    const url = await openInGitHub(page, opened);
    expect(url.pathname).toMatch(/\/issues\/new$/);
    expect(url.searchParams.get("title")).toMatch(new RegExp(`^Feedback: ${CRASH_TEXT}`));
    const body = url.searchParams.get("body") ?? "";
    expect(body).toContain(CRASH_TEXT);
    expect(body).toContain("items is undefined");
    expect(body).toContain("### Setup");
    await expect(page.getByTestId("feedback-sent")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    // The crash card's own Send report opens the same sheet; the toast is not offered again for the same crash.
    await crashCard(page).getByTestId("editor-frame-status-report").click();
    await expect(page.getByTestId("sheet-feedback")).toBeVisible();
    await expect(page.getByTestId("feedback-doing")).toHaveValue(new RegExp(`^${CRASH_TEXT}: .*items is undefined`));
    expect(await crashToast(page).count(), "the same crash is not offered twice").toBe(0);
  });

  test("a report too long for a link: the diagnostics go to the clipboard on the click, and the sheet says paste", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(baseUrl).origin });
    const opened = await open(page);
    // FB-3's answer for a long report: the link's diagnostics box says paste, and `clipboard` holds them.
    let sentBody = "";
    await page.route(/\/api\/feedback\/url$/, async (route) => {
      sentBody = (JSON.parse(route.request().postData() ?? "{}") as { body?: string }).body ?? "";
      const link = `https://github.com/inspa-test/inspa/issues/new?${new URLSearchParams({ template: "feedback.yml", doctor: "paste here" })}`;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: link, clipboard: `diagnostics:\n${sentBody}` }) });
    });
    await page.getByTestId("editor-mark").click();
    await page.getByTestId("editor-menu-feedback").click();
    await expect(page.getByTestId("sheet-feedback")).toBeVisible();
    await page.getByTestId("feedback-details").locator("summary").click();
    await expect(page.getByTestId("feedback-diagnostics")).toHaveValue(/inspa doctor/, { timeout: 30_000 });
    await page.getByTestId("feedback-doing").fill("A long one");
    await openInGitHub(page, opened);
    await expect(page.getByTestId("feedback-pasted")).toContainText("on your clipboard");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain("diagnostics:");
    expect(clip).toContain("### inspa doctor");
    await shot(page, "feedback-pasted");
  });

  test("Never: a frame crash shows its card but no toast", async ({ page }) => {
    await open(page);
    await page.getByTestId("editor-mark").click();
    await page.getByTestId("editor-menu-settings").click();
    await page.getByTestId("editor-settings-tab-privacy").click();
    await page.getByTestId("editor-settings-crash-never").check();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sheet-settings")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.keyboard.press("Shift+!");
    await expect(crashCard(page)).toHaveAttribute("data-status", "crashed", { timeout: 30_000 });
    // The toast is raised synchronously by the frames store's subscriber, before React renders the card from the same
    // facts (toast() emits at once). So with the card on screen, two frames later any toast would be on screen too.
    // One count, not toHaveCount(0): that retries until the toast's own 8 s timer has taken it away.
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(await crashToast(page).count(), "no crash toast with Never").toBe(0);
    // Back to Ask for the next test's page (the choice is per computer).
    await page.evaluate(() => localStorage.removeItem("inspa.editor.crashReports"));
  });

  test("inspa stops: the banner's Send report opens the sheet and Open in GitHub still works", async ({ page }) => {
    test.setTimeout(90_000);
    const opened = await open(page);
    await expect(page.getByTestId("editor-frame")).toHaveCount(2);
    await killTree(inspa!, { descendants: true });
    inspa = undefined;
    const banner = page.getByTestId("editor-banner");
    await expect(banner).toHaveAttribute("data-kind", "disconnected", { timeout: 15_000 });
    await banner.getByTestId("editor-banner-report").click();
    await expect(page.getByTestId("sheet-feedback")).toBeVisible();
    await expect(page.getByTestId("feedback-doing")).toHaveValue(/inspa stopped answering/);
    // Plain words, not the browser's "Failed to fetch", and no "Reading diagnostics…" that never ends.
    await expect(page.getByTestId("feedback-error")).toHaveText("inspa isn't answering, so it can't add its diagnostics. What you write here still goes.");
    await expect(page.getByTestId("feedback-details").locator("summary")).toHaveText("No diagnostics to add");
    await shot(page, "banner-report-sheet");
    const url = await openInGitHub(page, opened);
    expect(url.pathname).toMatch(/\/issues\/new$/);
    expect(url.searchParams.get("body") ?? "").toContain("inspa stopped answering");
  });
});
