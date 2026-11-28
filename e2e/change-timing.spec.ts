// Playwright project `change-timing` (derived from this file, see e2e/projects.mjs): the spec starts `inspa` itself (fake agent) on a temp copy of the demo
//
// Change timing (#1372): after an edit, the change's row in Changes shows how long it took ("1.4 s") and,
// in its details, the breakdown as a small bar with its four parts labelled (Start, Reading, Writing,
// Reload). The app's real Vite hot reload is reported back, so the step records "hot reload seen".
// A second edit that needs a wider search (#1370, the fake agent's `fake:wider`) says so on its row.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openChangeDetails, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-change-timing-");
  // A slow fake agent, so the agent's part of the time is visibly larger than Inspa's own.
  const started = await startInspa(tmp, { INSPA_FAKE_DELAY_MS: "700" });
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Timing {
  mode: string;
  model?: string;
  agentStartedMs?: number;
  firstWriteMs?: number;
  agentFinishedMs?: number;
  doneMs?: number;
  reloadMs?: number;
  widened?: boolean;
}

test("a change's row shows its total, its details the four-part breakdown; the hot reload is recorded", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("table").getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await selectInApp(page, target, "<InvoiceTable> src/billing/InvoiceTable.tsx:");

  const steps = async (): Promise<Array<{ n: number; timing?: Timing }>> =>
    (((await (await page.request.get(new URL("/api/session", inspaUrl).toString())).json()) as { session: { steps: Array<{ n: number; timing?: Timing }> } | null }).session?.steps ?? []);

  await page.getByLabel("Describe the change").fill("make the table stand out");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 45_000 });

  // The step carries the whole timing, and the real hot reload of the app frame was reported back.
  await expect.poll(async () => (await steps()).at(-1)?.timing?.reloadMs, { timeout: 30_000 }).toBeGreaterThan(0);
  const t = (await steps()).at(-1)!.timing!;
  expect(t.mode).toBe("scoped");
  expect(t.model).toBe("fake");
  expect(t.agentFinishedMs! - t.agentStartedMs!).toBeGreaterThanOrEqual(650);
  expect(t.firstWriteMs!).toBeGreaterThanOrEqual(t.agentStartedMs!);
  expect(t.doneMs!).toBeGreaterThanOrEqual(t.agentFinishedMs!);
  expect(t.reloadMs!).toBeGreaterThanOrEqual(t.firstWriteMs!);

  // Changes: the row shows the total, and its details the four parts.
  await openPanel(page, "history");
  await openChangeDetails(page, 1); // Ink v8: the timing is behind the change's Details
  const row = page.getByTestId("history-step-1");
  const total = page.getByTestId("history-total-1");
  await expect(total).toBeVisible();
  await expect(total).toHaveText(/^\d+\.\d s$/);
  const timing = page.getByTestId("history-timing-1");
  await expect(timing).toBeVisible();
  await expect(timing).toHaveAttribute("data-mode", "scoped");
  await expect(timing.locator(".ip-timing-legend li")).toHaveText([/^Start/, /^Reading/, /^Writing/, /^Reload/]);
  await expect(timing.getByText("Scoped", { exact: true })).toBeVisible();
  await expect(timing.locator(".ip-timing-bar")).toHaveAttribute("aria-label", /^Where the time went: Start .+, Reading .+, Writing .+, Reload .+$/);
  // The bar has room and its segments are drawn (the fake agent waits before it writes, so Start is the wide one).
  const bar = (await timing.locator(".ip-timing-bar").boundingBox())!;
  expect(bar.width).toBeGreaterThan(100);
  const start = (await timing.locator('.ip-timing-seg[data-part="start"]').boundingBox())!;
  expect(start.width).toBeGreaterThan(bar.width / 2);
  // No "no reload seen" note once the reload was recorded and the row re-read.
  await expect(timing).not.toContainText("no reload seen", { timeout: 15_000 });
  await test.info().attach("change-row-timing.png", { body: await row.screenshot(), contentType: "image/png" });
  if (process.env.INSPA_E2E_SHOT_DIR) await row.screenshot({ path: `${process.env.INSPA_E2E_SHOT_DIR}/change-row-timing.png` });

  // A second edit that the scoped run cannot finish: retried as an open task, and the change says so.
  // (A style line, so the fake agent changes the file again; `fake:wider` in it makes its scoped run ask for more.)
  await page.getByLabel("Describe the change").fill("- padding: 4px fake:wider");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(async () => (await steps()).length, { timeout: 45_000 }).toBe(3);
  expect((await steps()).at(-1)!.timing).toMatchObject({ mode: "open", widened: true });
  const wider = page.getByTestId("history-timing-2");
  await openChangeDetails(page, 2);
  await expect(wider).toBeVisible({ timeout: 15_000 });
  await expect(wider).toContainText("Open (needed a wider search)");
  // #1494: the prompt's entry in that row says the path and the time itself.
  await expect(page.getByTestId("history-step-2").getByTestId("thread-path")).toHaveText(/^ · Open \(needed a wider search\) · \d+(\.\d s| s| ms)$/);
  // With two timed changes, the session's time per mode shows above the list.
  const sessionTiming = page.getByTestId("history-session-timing");
  await expect(sessionTiming.locator("summary")).toHaveText(/^2 timed changes · \d+\.\d s$/);
  await sessionTiming.locator("summary").click();
  await expect(page.getByTestId("history-timing-mode-scoped")).toContainText("1 change");
  await expect(page.getByTestId("history-timing-mode-open")).toContainText("1 change");
  if (process.env.INSPA_E2E_SHOT_DIR) await page.getByTestId("history-panel").screenshot({ path: `${process.env.INSPA_E2E_SHOT_DIR}/changes-timing.png` });
});
