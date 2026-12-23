// Playwright project `open-run-held` (OP-5, engine #1448; master doc › PM-Specs-OP, V3-09 Runs): the fake agent's open
// run (a prompt with nothing selected) is held by INSPA_FAKE_HOLD_FILE like any other run (e2e/fake-hold.ts), on
// examples/ledgerly with two screens (Dashboard, Invoices):
//   1. Nothing selected, "make the invoices table header bold", Enter: the run card shows the plan (Invoices) and the
//      Invoices frame wears the open aura while the run is held; the planned file is still untouched.
//   2. On release the run lands, having edited the planned file; the aura goes.
// Screenshots (the held run, light) go to the test's output folder.
import { execFileSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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

test("a held open run lights the planned screen while held, then lands on release", async ({ page }, info) => {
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

  // Held: only the planned screen wears the run's aura.
  const said = page.getByTestId("chat-entry").last();
  const changed = () => execFileSync("git", ["diff", "--", "src"], { cwd: designDir(app), encoding: "utf8" });
  const aura = (name: string) => page.locator(`[data-frame-name="${name}"] [data-testid="editing-live"][data-state="open"]`);
  await expect(aura("Invoices").first()).toBeVisible({ timeout: 15_000 });
  await expect(aura("Dashboard")).toHaveCount(0);
  // Sent within a second of opening, and still the editor follows to the design the message made.
  await expect(said).not.toContainText("Making a design", { timeout: 10_000 });
  // The hold file, not time, keeps the run held: nothing landed, nothing written.
  await expect(said).toHaveAttribute("data-status", "working");
  await expect(aura("Invoices").first()).toBeVisible();
  expect(changed()).toBe("");
  await page.screenshot({ path: info.outputPath("open-run-held.png") });

  // Released: the run lands with the planned file edited, and the aura goes.
  hold!.release();
  await expect(said).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await expect(page.getByTestId("run-failure")).toHaveCount(0);
  expect(changed()).toContain(OPEN_LINE);
  await expect(aura("Invoices")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("open-run-landed.png") });
});
