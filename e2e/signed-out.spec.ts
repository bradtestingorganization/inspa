// Playwright project `signed-out` (derived from this file, see e2e/projects.mjs): agent sign-in is asked at the first prompt, not at startup (#1453); starts `inspa` itself, twice
//
// E2E for #1453, on throwaway copies of examples/invoices:
// (#1633: keyboard-only steps, one fix wording, Check again acts on the status it reads.)
// 1. The Claude agent selected and an empty home folder (so it is not signed in): `inspa` prints nothing
//    about sign-in and the UI shows nothing about it; selecting an element, the Inspector and one direct
//    write (no agent) work. The first prompt that needs the agent is not sent: the banner (#1509) says the
//    agent is not signed in with the exact command, and the composer's status says "Not sent".
//    Nothing reaches the agent, so no real Claude runs.
// 2. The fake agent told to fail as signed out (INSPA_FAKE_FAIL_FILE = "auth", which /api/setup reports
//    too): the first prompt is held the same way; the fail file is deleted ("signed in") and "Check again"
//    re-reads the status and sends the same prompt, with no restart.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

const SIGNED_OUT_ENV = {
  ANTHROPIC_API_KEY: "",
  CLAUDE_CODE_OAUTH_TOKEN: "",
  CLAUDE_CONFIG_DIR: "",
  CLAUDE_CODE_USE_BEDROCK: "",
  CLAUDE_CODE_USE_VERTEX: "",
};

/** Every POST the page makes to the agent's edit route. */
function agentCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && /\/api\/(edit|variants)$/.test(req.url())) calls.push(req.url());
  });
  return calls;
}

test.describe("Claude selected, empty home folder", () => {
  let tmp = "";
  let home = "";
  let inspa: ChildProcess | undefined;
  let inspaUrl = "";
  let log: () => string = () => "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    tmp = makeDemoCopy(".e2e-signed-out-");
    home = mkdtempSync(join(tmpdir(), "inspa-e2e-home-"));
    const started = await startInspa(tmp, { ...SIGNED_OUT_ENV, INSPA_AGENT: "claude", HOME: home, USERPROFILE: home });
    inspa = started.child;
    log = started.log;
    inspaUrl = new URL("/?view=editor", started.url).toString();
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (tmp) await removeDir(tmp);
    if (home) rmSync(home, { recursive: true, force: true });
    expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
  });

  test("nothing about sign-in at startup; select, Inspector and a direct write work; the first prompt says how to sign in", async ({ page }) => {
    test.setTimeout(180_000);
    const calls = agentCalls(page);
    const app = page.frameLocator('iframe[title="Your app"]');
    const title = app.getByRole("heading", { level: 1 });
    const composer = page.getByLabel("Describe the change");
    const banner = page.getByTestId("agent-failure-banner");
    const status = page.locator('.ip-status[role="status"][data-state]');
    const css = join(tmp, "src", "layout", "PageHeader.css");
    const original = readFileSync(css, "utf8");

    await test.step("startup says nothing about sign-in, in the terminal or the UI", async () => {
      expect(log()).not.toMatch(/signed in|sign in/i);
      await page.goto(inspaUrl);
      await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
      await expect(page.getByText(/not signed in|isn't signed in/)).toHaveCount(0);
      await expect(banner).toHaveCount(0);
    });

    await test.step("selecting an element and the Inspector work signed out", async () => {
      await selectInApp(page, title, "PageHeader.tsx:14");
      await openPanel(page, "inspector");
      await expect(page.getByTestId("inspector-target")).toContainText("PageHeader.tsx", { timeout: 10_000 });
    });

    await test.step("a direct write works signed out, with no agent call", async () => {
      await composer.fill("a bit smaller");
      await expect(page.getByTestId("direct-chip")).toContainText("Direct write", { timeout: 30_000 });
      await composer.press("Enter");
      await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
      expect(readFileSync(css, "utf8")).not.toBe(original);
      expect(calls).toEqual([]);
      await expect(banner).toHaveCount(0);
    });

    await test.step("the first prompt that needs the agent is not sent, and says how to sign in", async () => {
      await composer.fill("make the title pop");
      await composer.press("Enter");
      await expect(banner).toContainText("The agent is not signed in.", { timeout: 30_000 });
      // One wording (#1633): the same fix a run that failed as signed out gets.
      await expect(banner).toContainText("Sign in to Claude Code: run `claude` and type /login");
      await expect(banner.getByRole("button", { name: "Check again" })).toBeEnabled();
      await expect(status).toContainText("Not sent");
      expect(calls).toEqual([]);
    });

    await test.step("keyboard only: Tab from the composer reaches Check again; still signed out, it says so and sends nothing (#1633)", async () => {
      await composer.focus();
      await page.keyboard.press("Tab");
      await expect(banner.getByRole("button", { name: "Check again" })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(composer).toBeFocused();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await expect(banner).toContainText("Still not signed in.", { timeout: 30_000 });
      expect(calls).toEqual([]);
    });
  });
});

test.describe("the fake agent signed out, then signed in", () => {
  let tmp = "";
  let failFile = "";
  let inspa: ChildProcess | undefined;
  let inspaUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    tmp = makeDemoCopy(".e2e-signed-out-fake-");
    failFile = join(tmpdir(), `${basename(tmp)}.fake-fail`);
    writeFileSync(failFile, "auth");
    const started = await startInspa(tmp, { INSPA_FAKE_FAIL_FILE: failFile });
    inspa = started.child;
    inspaUrl = new URL("/?view=editor", started.url).toString();
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (failFile) rmSync(failFile, { force: true });
    if (tmp) await removeDir(tmp);
    expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
  });

  test("Check again re-reads the status and sends the same prompt, with no restart", async ({ page }) => {
    test.setTimeout(180_000);
    const calls = agentCalls(page);
    const app = page.frameLocator('iframe[title="Your app"]');
    const target = app.getByRole("columnheader", { name: "Customer" });
    const composer = page.getByLabel("Describe the change");
    const banner = page.getByTestId("agent-failure-banner");
    const file = join(tmp, "src", "billing", "InvoiceTable.tsx");

    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    await expect(banner).toHaveCount(0);
    await selectInApp(page, target, "<InvoiceTable>");

    await composer.fill("make the header pop (signed out)");
    await composer.press("Enter");
    await expect(banner).toContainText("The agent is not signed in.", { timeout: 30_000 });
    expect(calls).toEqual([]);

    rmSync(failFile, { force: true }); // signed in now
    // Keyboard only (#1633): Tab from the composer, Enter on Check again.
    await composer.focus();
    await page.keyboard.press("Tab");
    await expect(banner.getByRole("button", { name: "Check again" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(banner).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByRole("button", { name: /^1 make the header pop \(signed out\)/ })).toBeVisible({ timeout: 60_000 });
    expect(calls).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toContain('data-inspa-edit="a"');
  });
});
