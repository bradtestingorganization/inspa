// Playwright project `open-run-held` (OP-5, engine #1448; master doc › PM-Specs-OP, V3-09 Runs): the fake agent's open
// run (a prompt with nothing selected) is held by INSPA_FAKE_HOLD_FILE like any other run (e2e/fake-hold.ts), on
// examples/ledgerly with two screens (Dashboard, Invoices):
//   1. Nothing selected, "make the invoices table header bold", Enter: the run card shows the plan (Invoices) and the
//      Invoices frame wears the open aura while the run is held; the planned file is still untouched.
//   2. On release the run lands, having edited the planned file; the aura goes.
// Screenshots (the held run, light) go to the test's output folder.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};
const PROMPT = "make the invoices table header bold";
const OPEN_LINE = `// FakeAgent open run: ${PROMPT}`;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-open-run-held-");
  seedWorkspace(app, WORKSPACE);
  hold = fakeHold(app);
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  hold?.remove();
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("a held open run shows its plan and the planned screen's aura while held, then lands on release", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("composer")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-target")).toHaveCount(0);
  await page.keyboard.type(PROMPT);
  const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
  await page.keyboard.press("Enter");
  const body = (await edit).postDataJSON() as { selection?: unknown; target?: { kind: string } };
  expect(body.selection).toBeUndefined();
  expect(body.target?.kind).toBe("open");

  // Held: the run card shows the plan, and only the planned screen wears the run's aura.
  const stack = page.getByTestId("runs-stack");
  await expect(stack.getByTestId("run-card").first()).toBeVisible({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+j");
  const line = stack.getByTestId("runs-lines").locator(`[data-testid="run-card"][aria-label*="${PROMPT}"]`);
  await line.getByTestId("run-line-title").click();
  const plan = line.getByTestId("run-open-plan");
  await expect(plan).toBeVisible({ timeout: 15_000 });
  await expect(plan.getByTestId("run-plan-screen")).toHaveText(["Invoices"]);
  const aura = (name: string) => page.locator(`[data-frame-name="${name}"] [data-testid="editing-live"][data-state="open"]`);
  await expect(aura("Invoices").first()).toBeVisible({ timeout: 15_000 });
  await expect(aura("Dashboard")).toHaveCount(0);
  const planned = await plan.getByTestId("run-plan-item").first().getAttribute("title");
  expect(planned).toBeTruthy();
  // Still held with the plan up: the run is still running, nothing landed, nothing written. No sleep here: the hold
  // file, not time, keeps the run held (the fake agent cannot write before hold.release()), so these are state waits.
  await expect(line).toHaveAttribute("data-status", "running");
  await expect(stack).not.toHaveAttribute("data-landed", /[1-9]/);
  await expect(aura("Invoices").first()).toBeVisible();
  expect(readFileSync(join(app, planned!), "utf8")).not.toContain(OPEN_LINE);
  await page.screenshot({ path: info.outputPath("open-run-held.png") });

  // Released: the run lands with the planned file edited, and the aura goes.
  hold!.release();
  await expect(stack).toHaveAttribute("data-landed", /[1-9]/, { timeout: 60_000 });
  await expect(stack).not.toHaveAttribute("data-failed", "1");
  await expect(page.getByTestId("run-failure")).toHaveCount(0);
  expect(readFileSync(join(app, planned!), "utf8")).toContain(OPEN_LINE);
  await expect(aura("Invoices")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("open-run-landed.png") });
});
