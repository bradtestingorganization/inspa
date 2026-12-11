// Playwright project `editor-frame-one-fix` (derived from this file, see e2e/projects.mjs): on a draft file, a frame
// that crashes gets one fix by itself before the card asks the designer (#315; master doc › E04 FR-8 Frame status,
// Simple column; E14 SY-3 Runs row; Decisions › Reliability, "one automatic retry"). examples/ledgerly with the real
// daemon and the FakeAgent. The project is shown as a draft file by answering `/api/drafts/file` with no repo linked.
// The crash is reported the way the editor relays the overlay's `inspa:frame-error`: `POST /api/frames/status`, once
// the frame has said `inspa:ready` (a ready after the crash would clear it). The FakeAgent is held (e2e/fake-hold.ts)
// while the spec looks at "trying", so a fast fix can't land before the card is read.
//   1. The fix works: one fix run goes by itself while the card says "Trying one fix by itself…"; it lands, the frame
//      loads again, the overlay says it's ready, and the card goes. One edit only.
//   2. The fix fails (the FakeAgent's fail file): the card says the agent tried one fix, in plain words, and offers
//      one action, "Ask to fix" (AU-4 #1193). Nothing tries a second time by itself.
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};
const FILE = "src/billing/InvoiceTable.tsx";
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff|refs?)\b/i;

let app = "";
let failFile = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let baseUrl = "";
let line = 0;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-fix-");
  seedWorkspace(app, WORKSPACE);
  // Outside the app's folder, so writing or removing it is no change to the project.
  failFile = `${app}-fail.txt`;
  line =
    readFileSync(join(app, FILE), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
  expect(line).toBeGreaterThan(0);
  hold = fakeHold(app);
  const started = await startInspa(app, { INSPA_FAKE_FAIL_FILE: failFile, ...hold.env });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (failFile) rmSync(failFile, { force: true });
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Opens the editor as a draft file, with the frame live; returns the prompts of the edits it sends. */
async function open(page: Page): Promise<string[]> {
  const prompts: string[] = [];
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: false }) }),
  );
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    prompts.push((route.request().postDataJSON() as { prompt: string }).prompt);
    await route.continue();
  });
  // Counts the frames' `inspa:ready`: the host clears a crash on a ready, so the crash goes in after the frame's.
  await page.addInitScript(() => {
    const w = window as unknown as { __inspaReady?: number };
    w.__inspaReady = 0;
    window.addEventListener("message", (e) => {
      if (e.source !== window && (e.data as { type?: unknown } | null)?.type === "inspa:ready") w.__inspaReady = (w.__inspaReady ?? 0) + 1;
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the editor shows a draft.
  await expect(page.getByTestId("editor-make-real")).toHaveText("Make it real", { timeout: 15_000 });
  await expect(page.locator('[data-frame="s1"] iframe').first()).toBeAttached({ timeout: 30_000 });
  await page.waitForFunction(() => ((window as unknown as { __inspaReady?: number }).__inspaReady ?? 0) > 0, null, { timeout: 30_000 });
  return prompts;
}

/** Reports a crash on the frame, as the editor does for the overlay's `inspa:frame-error`. */
async function crash(page: Page) {
  const status = { kind: "crashed", message: "TypeError: items is undefined", source: { file: FILE, line } };
  const ok = await page.evaluate(
    (status) =>
      fetch("/api/frames/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frameId: "s1", status }) }).then(
        (r) => r.ok,
      ),
    status,
  );
  expect(ok).toBe(true);
}

test("a crashed draft frame tries one fix by itself; it lands and the screen comes back", async ({ page }, info) => {
  test.setTimeout(90_000);
  hold?.hold();
  const prompts = await open(page);
  await crash(page);
  const card = page.getByTestId("editor-frame-status-card");
  await expect(card).toHaveAttribute("data-fix", "trying", { timeout: 15_000 });
  await expect(card).toContainText("Trying one fix by itself…");
  await expect(card.locator("button")).toHaveCount(0);
  await expect(page.getByTestId("editor-frame-status")).toHaveText("Working…");
  // Retrying, not a one-off read: the fake fix can land and take the card away before a bare innerText runs.
  await expect(card).not.toContainText(GIT_WORDS);
  // Its toast and run card say it plainly too: no error text, no stack.
  await expect(page.getByText("Invoices crashed")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("frame-fix-trying.png") });
  hold?.release();
  // The fix lands, the frame loads again, and the overlay's ready clears the crash.
  await expect(card).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("editor-frame-status")).toHaveCount(0);
  expect(prompts).toHaveLength(1);
  // The card names the fix plainly; the error goes to the agent with it.
  expect(prompts[0]).toContain("Fix the problem on Invoices");
  expect(prompts[0]).toContain("Invoices crashed: TypeError: items is undefined");
  await page.screenshot({ path: info.outputPath("frame-fix-landed.png") });
});

test("when the one fix fails, the card says so in plain words and the designer gets one action, Ask to fix", async ({ page }, info) => {
  test.setTimeout(90_000);
  hold?.release();
  writeFileSync(failFile, "crash\n");
  const prompts = await open(page);
  await crash(page);
  const card = page.getByTestId("editor-frame-status-card");
  await expect(card).toHaveAttribute("data-fix", "tried", { timeout: 60_000 });
  await expect(card).toContainText("It tried one fix by itself, and that didn't work either.");
  await expect(card.getByRole("button", { name: "Ask to fix" })).toBeVisible();
  // AU-4 (#1193): one fix action, never two side by side.
  await expect(card.getByRole("button", { name: /fix/i })).toHaveCount(1);
  // Plain sentences on a draft file: no stack, no file and line.
  await expect(card.getByTestId("editor-frame-status-detail")).toHaveCount(0);
  expect(await card.innerText()).not.toMatch(GIT_WORDS);
  await expect(page.getByTestId("editor-frame-status")).toHaveText("Problem");
  await page.screenshot({ path: info.outputPath("frame-fix-tried.png") });
  await card.screenshot({ path: info.outputPath("frame-fix-tried-card.png") });
  // Nothing tries a second time by itself.
  await page.waitForTimeout(4000);
  expect(prompts).toHaveLength(1);
  rmSync(failFile, { force: true });
});
