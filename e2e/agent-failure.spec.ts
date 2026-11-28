// Playwright project `agent-failure` (derived from this file, see e2e/projects.mjs): a failed edit you cannot miss (#1509): the live mark turns failed, a banner for failures that block every edit, Retry; starts `inspa` itself
//
// E2E for agent failures (#1509), with the fake agent told how to fail by its fail file
// (INSPA_FAKE_FAIL_FILE, packages/core/src/agent/index.ts): for each kind of failure, the live mark is in
// its failed state and its popover names the failure, the thread shows the inline error with Retry, and
// the banner under the top bar is there only for a failure that blocks every edit. Then the banner's
// Retry on a signed-in agent (the fail file deleted) reruns the prompt, changes the file and clears both.
// Since #1453 the first prompt with the fake agent "signed out" (fail file `auth`, which /api/setup reports too)
// is held before it reaches the agent: the same mark and banner, no thread entry, and the button says "Check again".
// A lost connection is not something an agent can report: the spec cuts the edit request instead.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let failFile = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-agent-failure-");
  // In the OS temp dir, not the copy, so the project itself never changes when the file does.
  failFile = join(tmpdir(), `${basename(app)}.fake-fail`);
  rmSync(failFile, { force: true });
  const started = await startInspa(app, { INSPA_FAKE_FAIL_FILE: failFile });
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (failFile) rmSync(failFile, { force: true });
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** What the designer must see for each way the fake agent fails. */
const KINDS: Array<{ mode: string; says: RegExp; fix?: RegExp; banner: boolean; inline: RegExp }> = [
  { mode: "auth", says: /not signed in/, fix: /INSPA_FAKE_FAIL_FILE/, banner: true, inline: /Failed/ },
  { mode: "not-installed", says: /not installed/, fix: /npm ci/, banner: true, inline: /Failed/ },
  { mode: "rate-limited", says: /rate or usage limit/, fix: /wait a few minutes/, banner: true, inline: /Failed/ },
  { mode: "model-unavailable", says: /model is not available/, fix: /Settings/, banner: true, inline: /Failed/ },
  { mode: "timeout", says: /timed out/, banner: false, inline: /Failed/ },
  { mode: "crash", says: /stopped before it finished/, banner: false, inline: /Failed/ },
  { mode: "no-change", says: /without changing anything/, banner: false, inline: /No files changed/ },
];

test("each failure fails the live mark; blocking ones get a banner; Retry on a working agent clears both", async ({ page }) => {
  test.setTimeout(240_000);
  const rel = join("src", "billing", "InvoiceTable.tsx");
  const original = readFileSync(join(app, rel), "utf8");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const status = page.getByTestId("agent-status");
  const banner = page.getByTestId("agent-failure-banner");
  const pop = page.getByTestId("live-mark-pop");
  const prompt = page.getByLabel("Describe the change");
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  const lastEntry = page.getByTestId("thread-entry").last();

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(status).not.toHaveAttribute("data-state", "error");
  await expect(banner).toHaveCount(0);

  for (const k of KINDS) {
    await test.step(`${k.mode}: the mark is failed and says why${k.banner ? ", with a banner" : ", no banner"}`, async () => {
      writeFileSync(failFile, k.mode);
      await prompt.fill(`make the header pop (${k.mode})`);
      await expect(apply).toBeEnabled();
      await apply.click();
      // The live mark: failed, and its name and popover say what happened (and the fix).
      await expect(status).toHaveAttribute("data-state", "error", { timeout: 60_000 });
      await expect(status).toHaveAttribute("aria-label", k.says);
      // The mark is the sr-only agent-status above (data-state) plus the button that opens its popover.
      await expect(page.getByTestId("live-mark")).toBeVisible();
      await page.getByTestId("live-mark").click();
      await expect(pop.getByTestId("live-mark-title")).toHaveText(k.says);
      if (k.fix) await expect(pop.getByTestId("agent-failure-fix")).toHaveText(k.fix);
      await page.keyboard.press("Escape");
      // The inline error in the thread, as before (a prompt held for sign-in never started one, #1453).
      if (k.mode !== "auth") {
        await expect(lastEntry.getByTestId("thread-prompt")).toContainText(`(${k.mode})`);
        await expect(lastEntry).toContainText(k.inline);
      }
      // The banner: only for a failure that blocks every edit.
      if (k.banner) {
        await expect(banner).toHaveAttribute("role", "alert");
        await expect(banner).toHaveAttribute("data-kind", "error");
        await expect(banner).toContainText(k.says);
        await expect(banner).toContainText(k.fix!);
        await expect(banner.getByRole("button", { name: k.mode === "auth" ? "Check again" : "Retry" })).toBeEnabled();
        // It appeared without taking focus.
        expect(await banner.evaluate((el) => el.contains(document.activeElement))).toBe(false);
      } else {
        await expect(banner).toHaveCount(0);
      }
      expect(readFileSync(join(app, rel), "utf8")).toBe(original);
    });
  }

  await test.step("a lost connection: failed mark and a banner", async () => {
    rmSync(failFile, { force: true });
    // Everything to the Inspa server fails, as it does when `inspa` is gone.
    const cut = /\/api\/(edit|session\/thread)$/;
    await page.route(cut, (route) => route.abort("connectionreset"));
    await prompt.fill("make the header pop (connection)");
    await apply.click();
    await expect(status).toHaveAttribute("data-state", "error", { timeout: 60_000 });
    await expect(status).toHaveAttribute("aria-label", /Lost the connection/);
    await expect(banner).toContainText("Lost the connection to Inspa.");
    await expect(lastEntry.getByTestId("thread-prompt")).toContainText("(connection)");
    await expect(lastEntry).toContainText("Failed");
    await page.unroute(cut);
  });

  await test.step("closing the banner keeps the mark failed", async () => {
    await banner.getByRole("button", { name: "Dismiss" }).click();
    await expect(banner).toHaveCount(0);
    await expect(status).toHaveAttribute("data-state", "error");
  });

  await test.step("Retry from the banner reruns the same prompt on the same element and clears the mark and the banner", async () => {
    writeFileSync(failFile, "auth");
    await prompt.fill("make the header pop (retry)");
    await apply.click();
    await expect(banner).toContainText(/not signed in/, { timeout: 60_000 });
    rmSync(failFile, { force: true }); // "signed in" now
    await banner.getByRole("button", { name: "Check again" }).click();
    await expect(banner).toHaveCount(0, { timeout: 60_000 });
    await expect(status).not.toHaveAttribute("data-state", "error");
    await expect(status).not.toHaveAttribute("data-state", "busy", { timeout: 60_000 });
    await expect(status).not.toHaveAttribute("data-state", "error");
    // The same prompt ran again and made the session's first step.
    await expect(page.getByRole("button", { name: /^1 make the header pop \(retry\)/ })).toBeVisible();
    expect(readFileSync(join(app, rel), "utf8")).toContain('data-inspa-edit="a"');
    await expectInApp(page, () => expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 30_000 }));
  });

  await test.step("Dismiss in the mark's popover clears a one-off failure", async () => {
    writeFileSync(failFile, "crash");
    await prompt.fill("make the header pop (dismiss)");
    await apply.click();
    await expect(status).toHaveAttribute("data-state", "error", { timeout: 60_000 });
    await page.getByTestId("live-mark").click();
    await pop.getByTestId("agent-failure-dismiss").click();
    await expect(status).not.toHaveAttribute("data-state", "error");
  });
});
