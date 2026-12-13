// Send feedback and crash reports (FB-2, #1535; master doc › PM-Specs-FB), on the Ledgerly demo with INSPA_AGENT=fake:
//   1. A daemon crash (the record FB-1's crash capture writes as the daemon dies, `.inspa/last-crash.json`, holding a
//      home path and a key-shaped string) is offered once as the toast "inspa hit a problem · Send report". Send report
//      opens the sheet; Open in GitHub opens the issue link, which carries the redacted report: the crash, the person's
//      words, the setup, and neither the home path nor the key. Nothing else leaves (github.com is answered by page.route).
//   2. Settings › Privacy › Never: the next crash shows no toast. The inspa menu's Send feedback still opens the sheet,
//      with the diagnostics on, their full text one click away and editable, and the edit is what the link carries.
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
};

// Built at run time: never commit a credential-shaped literal.
const KEY = ["gh", "p_", "Z".repeat(36)].join("");
const HOME_PATH = join(homedir(), "secret-project", "server.ts");

function writeCrash(app: string): void {
  mkdirSync(join(app, ".inspa"), { recursive: true });
  const stack = `TypeError: Cannot read properties of undefined (reading 'frames')\n    at boot (${HOME_PATH}:12:3)\n    token=${KEY}`;
  writeFileSync(join(app, ".inspa", "last-crash.json"), JSON.stringify({ at: new Date().toISOString(), where: "daemon", stack, offered: false }));
}

test.describe.configure({ mode: "serial" });

/** Polish evidence (FB_SHOTS=<dir>): screenshots of the toast and the sheet, and a video of the run. */
const SHOTS = process.env.FB_SHOTS;
if (SHOTS) test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

test.describe("send feedback and crash reports (FB-2, #1535)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-feedback-");
    seedWorkspace(app, WORKSPACE);
    writeCrash(app);
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
  });

  /** Opens the editor; github.com is answered here so the test never reaches it. Returns the URLs the browser opened. */
  async function open(page: Page): Promise<string[]> {
    const opened: string[] = [];
    await page.context().route(/^https:\/\/github\.com\//, (route) => {
      opened.push(route.request().url());
      return route.fulfill({ status: 200, contentType: "text/html", body: "<title>stub</title>" });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
    return opened;
  }

  test("a crash offers Send report; the link carries the redacted report", async ({ page }) => {
    const opened = await open(page);
    const toast = page.getByTestId("editor-toast").filter({ hasText: "inspa hit a problem" });
    await expect(toast).toBeVisible({ timeout: 15_000 });
    expect(opened, "nothing opened before the click").toEqual([]);
    await shot(page, "crash-toast");
    await toast.getByTestId("editor-toast-action").click();
    const sheet = page.getByTestId("sheet-feedback");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "Send report" })).toBeVisible();
    await page.getByTestId("feedback-doing").fill("I opened the Ledgerly demo");
    await page.getByTestId("feedback-details").locator("summary").click();
    const diag = page.getByTestId("feedback-diagnostics");
    await expect(diag).toBeVisible();
    const shown = await diag.inputValue();
    expect(shown).toContain("Cannot read properties of undefined");
    expect(shown, "key redacted in the sheet").not.toContain(KEY);
    expect(shown, "home path redacted in the sheet").not.toContain(homedir());
    await shot(page, "report-sheet");

    const popup = page.waitForEvent("popup");
    await page.getByTestId("feedback-open").click();
    await (await popup).waitForLoadState("domcontentloaded").catch(() => {});
    await expect.poll(() => opened.length, { timeout: 10_000 }).toBe(1);
    const url = new URL(opened[0]!);
    expect(url.pathname).toMatch(/\/issues\/new$/);
    const title = url.searchParams.get("title") ?? "";
    const body = url.searchParams.get("body") ?? "";
    expect(title).toMatch(/^Crash \(daemon\): TypeError/);
    expect(body).toContain("I opened the Ledgerly demo");
    expect(body).toContain("Cannot read properties of undefined");
    expect(body).toContain("### Setup");
    expect(decodeURIComponent(opened[0]!), "no key in the link").not.toContain(KEY);
    expect(decodeURIComponent(opened[0]!), "no home path in the link").not.toContain(homedir());
    await expect(page.getByTestId("feedback-sent")).toBeVisible();
  });

  test("Never: no toast after a crash; Send feedback still opens the sheet with editable diagnostics", async ({ page }) => {
    const opened = await open(page);
    // Settings › Privacy › Never.
    await page.getByTestId("editor-mark").click();
    await page.getByTestId("editor-menu-settings").click();
    await page.getByTestId("editor-settings-tab-privacy").click();
    await expect(page.getByTestId("editor-settings-crash-ask")).toBeChecked();
    await page.getByTestId("editor-settings-crash-never").check();
    await shot(page, "settings-privacy");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sheet-settings")).toHaveCount(0);

    // Another crash, then the editor opens again: no toast.
    writeCrash(app);
    const asked: string[] = [];
    page.on("request", (r) => void (r.url().includes("/api/feedback/crash") && asked.push(r.url())));
    await page.reload();
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
    // The offer runs as the editor mounts, before its frames: by now Ask would have asked and toasted.
    expect(asked, "Never does not ask the daemon for a crash").toEqual([]);
    await expect(page.getByTestId("editor-toast").filter({ hasText: "inspa hit a problem" })).toHaveCount(0);
    // Never does not even ask the daemon: the crash is still unoffered on disk.
    expect(JSON.parse(readFileSync(join(app, ".inspa", "last-crash.json"), "utf8")).offered).toBe(false);

    // The inspa menu › Send feedback.
    await page.getByTestId("editor-mark").click();
    await page.getByTestId("editor-menu-feedback").click();
    const sheet = page.getByTestId("sheet-feedback");
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("feedback-include")).toBeChecked();
    await page.getByTestId("feedback-details").locator("summary").click();
    const diag = page.getByTestId("feedback-diagnostics");
    await expect(diag).toHaveValue(/### Setup/, { timeout: 30_000 });
    await expect(diag).toHaveValue(/inspa doctor/);
    await diag.fill(`${await diag.inputValue()}\nEdited by me`);
    await page.getByTestId("feedback-doing").fill("The canvas froze after a drag");
    await shot(page, "feedback-sheet");
    const popup = page.waitForEvent("popup");
    await page.getByTestId("feedback-open").click();
    await (await popup).waitForLoadState("domcontentloaded").catch(() => {});
    await expect.poll(() => opened.length, { timeout: 10_000 }).toBe(1);
    const url = new URL(opened[0]!);
    expect(url.searchParams.get("title")).toBe("Feedback: The canvas froze after a drag");
    expect(url.searchParams.get("body")).toContain("Edited by me");
  });
});
