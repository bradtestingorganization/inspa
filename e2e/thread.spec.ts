// Playwright project `thread` (derived from this file, see e2e/projects.mjs): the prompt thread (#256): prompt → progress → Stop → Retry → History; starts `inspa` itself
//
// E2E for the prompt thread (#256), with the fake agent held (INSPA_FAKE_HOLD_FILE, e2e/fake-hold.ts):
// prompt → streamed progress in the thread → Stop → "Stopped" → Retry → a reload mid-edit keeps the
// edit running with the progress streamed so far (#266) → a reload during the Retry, which the reloaded UI
// follows to done → the step in History with no second reload (#916), and the thread is still there
// after a UI reload. The reference-image test (#269) needs no held agent: it gets its
// own `inspa` with the instant fake agent (#868).
// Load (#499): a held job stays running until the spec releases it, so a busy shared CI machine can't
// finish it before the "running" checks, the Stop click or the mid-edit reloads, and the spec no longer
// waits out a fixed delay (it was 15 s, sometimes too short under load and always 15 s too long).
// (The entry that vanished right after Apply was a UI bug: a slow thread
// GET answered after the stream named the entry dropped it; fixed in threadModel.ts.)
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

/** Waiting for a job to finish (a released or an instant one), with room for a loaded machine. */
const DONE_MS = 60_000;

/**
 * A demo copy with `inspa` on it for the tests in the enclosing describe. Each describe starts its own
 * in the worker that runs it, so the two describes below can run in parallel without sharing a server.
 * With `held`, its fake agent waits before every edit until the test calls `hold().release()`.
 */
function useInspa(opts: { held?: boolean } = {}): { app: () => string; url: () => string; hold: () => FakeHold } {
  let app = "";
  let inspa: ChildProcess | undefined;
  let inspaUrl = "";
  let hold: FakeHold | undefined;
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    app = makeDemoCopy(".e2e-thread-");
    if (opts.held) hold = fakeHold(app);
    const started = await startInspa(app, hold?.env ?? {}, { screenshots: true });
    inspa = started.child;
    // The editor directly; the canvas home view (#327) has its own spec.
    inspaUrl = new URL("/?view=editor", started.url).toString();
  });
  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    hold?.remove();
    if (app) await removeDir(app);
    expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
  });
  return { app: () => app, url: () => inspaUrl, hold: () => hold! };
}

// "slowed": held until the test releases it (the name is kept so the test's history stays comparable).
test.describe("slowed fake agent", () => {
  const server = useInspa({ held: true });

  // One test, not two (#868): the first job is the one reloaded mid-edit (#266) before it's stopped;
  // the Retry is the one that is released and finishes.
  test("prompt → progress → a reload mid-edit keeps it running → Stop → Retry → step in History; the thread survives a reload", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const app = server.app();
    const rel = "src/billing/InvoiceTable.tsx";
    const original = readFileSync(join(app, rel), "utf8");
    const frame = page.frameLocator('iframe[title="Your app"]');
    await page.goto(server.url());
    const target = frame.getByRole("columnheader", { name: "Customer" });
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    const chip = page.getByTestId("selection-chip");
    await expect(async () => {
      await target.click();
      await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });

    // Prompt: the thread shows the running entry and the agent's streamed progress.
    await page.getByLabel("Describe the change").fill("make the header pop");
    const apply = page.getByRole("button", { name: "Apply", exact: true });
    await expect(apply).toBeEnabled();
    await apply.click();
    const entries = page.getByTestId("thread-entry");
    const entry = entries.first();
    await expect(entry).toHaveAttribute("data-status", "running", { timeout: 20_000 });
    await expect(entry.getByTestId("thread-progress")).toContainText("FakeAgent: editing", { timeout: 10_000 });

    // #266: a reload mid-edit doesn't stop it: still running, with the lines streamed so far.
    await page.reload();
    await openPanel(page, "history"); // the panel opens on Design (Ink v8); the thread is in Changes
    await expect(entries).toHaveCount(1, { timeout: 30_000 });
    await expect(entry).toHaveAttribute("data-status", "running");
    const progress = entry.getByTestId("thread-progress");
    await expect(progress).toContainText("Starting your agent…");
    await expect(progress).toContainText("FakeAgent: editing");
    await expect(progress).not.toContainText("Waiting for your agent…");

    // Stop, from the reloaded UI: the job is cancelled and the entry says Stopped; the file is untouched.
    await entry.getByTestId("thread-stop").click();
    await expect(entry).toHaveAttribute("data-status", "stopped", { timeout: 10_000 });
    await expect(entry.getByTestId("thread-status")).toContainText("Stopped");
    expect(readFileSync(join(app, rel), "utf8")).toBe(original);

    // Retry: the same prompt on the same element, as a new entry that finishes.
    await entry.getByTestId("thread-retry").click();
    const retried = entries.nth(1);
    await expect(retried).toHaveAttribute("data-status", "running", { timeout: 20_000 });
    // #916: reload while the retry runs, so the reloaded UI follows it to the end (not this page load's
    // own edit); its step must still reach History without a second reload.
    await page.reload();
    await openPanel(page, "history"); // the panel opens on Design (Ink v8); the thread is in Changes
    await expect(entries).toHaveCount(2, { timeout: 30_000 });
    // Still held: the reloaded UI shows the Retry running. Release it, and this UI follows it to done.
    await expect(retried).toHaveAttribute("data-status", "running");
    server.hold().release();
    await expect(retried).toHaveAttribute("data-status", "done", { timeout: DONE_MS });
    await expect(retried.getByTestId("thread-files")).toContainText(rel);
    // Done, so it is now the detail of step 1's row (#1345), which has the Diff.
    await expect(page.getByTestId("history-step-1").getByTestId("thread-entry")).toHaveAttribute("data-status", "done", { timeout: 10_000 });
    await expect(page.getByTestId("history-diff-1")).toBeAttached(); // in the row's ⋯ menu
    expect(readFileSync(join(app, rel), "utf8")).toContain('data-inspa-edit="a"');

    // The step is in History, with no second reload (#916).
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toContainText("make the header pop", { timeout: 5_000 });

    // Back on Prompt, and after a reload: the thread is read from the server.
    await openPanel(page, "prompt");
    await expect(entries).toHaveCount(2);
    await page.reload();
    await openPanel(page, "history"); // the panel opens on Design (Ink v8); the thread is in Changes
    await expect(entries).toHaveCount(2, { timeout: 30_000 });
    await expect(entries.nth(0)).toHaveAttribute("data-status", "stopped");
    await expect(entries.nth(1)).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId("history-step-1")).toContainText("make the header pop");

    // ↑ in the empty composer brings the prompt back (once something is selected).
    await expect(async () => {
      await target.click();
      await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    const input = page.getByLabel("Describe the change");
    await input.focus();
    await input.press("ArrowUp");
    await expect(input).toHaveValue("make the header pop");
  });
});

test.describe("instant fake agent", () => {
  const server = useInspa();

  test("reference image (#269): paste a screenshot, prompt, the fake agent reports the image count", async ({ page }) => {
    test.setTimeout(180_000);
    const frame = page.frameLocator('iframe[title="Your app"]');
    await page.goto(server.url());
    const target = frame.getByRole("columnheader", { name: "Customer" });
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    const chip = page.getByTestId("selection-chip");
    await expect(async () => {
      await target.click();
      await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });

    // Paste a (1×1 PNG) screenshot into the composer: a thumbnail shows.
    const input = page.getByLabel("Describe the change");
    await input.evaluate((el) => {
      const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], "mock.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect(page.getByTestId("composer-images").getByRole("img")).toHaveCount(1);

    await input.fill("make it look like this");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    const entry = page.getByTestId("thread-entry").last();
    await expect(entry.getByTestId("thread-images").getByRole("img")).toHaveCount(1);
    await expect(entry).toHaveAttribute("data-status", "done", { timeout: DONE_MS });
    // #334: the headline is in the status line; the full summary is behind View more.
    await expect(entry.getByTestId("thread-headline")).toContainText("New background colour on the selected element");
    await expect(entry.getByTestId("thread-summary")).toBeHidden();
    // Ink v8: the agent's summary is behind the change's Details.
    await page.locator(".ip-history-step[data-current]").getByRole("button", { name: "Details" }).click();
    await entry.getByText("View more").click();
    await expect(entry.getByTestId("thread-summary")).toContainText("(with 1 reference image)");
    await expect(page.getByTestId("composer-images")).toHaveCount(0);

    // After a reload the thumbnail is served from the server's memory, not the project.
    await page.reload();
    await openPanel(page, "history"); // the panel opens on Design (Ink v8); the thread is in Changes
    const again = page.getByTestId("thread-entry").last();
    const img = again.getByTestId("thread-images").getByRole("img");
    await expect(img).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1);
    expect(existsSync(join(server.app(), "mock.png"))).toBeFalsy();
  });
});
