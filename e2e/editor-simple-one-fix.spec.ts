// Playwright project `editor-simple-one-fix` (derived from this file, see e2e/projects.mjs): on a draft file, a failed
// run tries one fix by itself before the designer sees a failure (#315; master doc › E11 RN-10 and E04 FR-8, Simple
// column; E14 SY-3 Runs row; Decisions › Reliability, "one automatic retry"). examples/ledgerly with the real daemon
// and the FakeAgent, made to crash with its fail file (INSPA_FAKE_FAIL_FILE). The project is shown as a draft file by
// answering `/api/drafts/file` with no repo linked (depth follows the file: no repo, no repo features).
//   1. The fix works: the first edit crashes, the host sends a second edit carrying the error, the fail file goes
//      before it runs, and the same card lands. No failure card, no third edit.
//   2. The fix fails too: the failure card says the agent tried one fix by itself, in plain words; two edits only.
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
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
let inspa: ChildProcess | undefined;
let baseUrl = "";
let src = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-one-fix-");
  seedWorkspace(app, WORKSPACE);
  // Outside the app's folder, so writing or removing it is no change to the project.
  failFile = `${app}-fail.txt`;
  const line =
    readFileSync(join(app, FILE), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
  expect(line).toBeGreaterThan(0);
  src = `${FILE}:${line}:11`;
  const started = await startInspa(app, { INSPA_FAKE_FAIL_FILE: failFile });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (failFile) rmSync(failFile, { force: true });
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Opens the editor as a draft file; counts the edits it sends and hands each to `onEdit` before it goes on. */
async function open(page: Page, onEdit: (n: number) => void): Promise<string[]> {
  const prompts: string[] = [];
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: false }) }),
  );
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    prompts.push((route.request().postDataJSON() as { prompt: string }).prompt);
    onEdit(prompts.length);
    await route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the editor shows a draft.
  await expect(page.getByTestId("editor-handoff")).toHaveText("Make it real", { timeout: 15_000 });
  return prompts;
}

async function send(page: Page, prompt: string) {
  await page.evaluate(
    ({ prompt, src }) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt, selection: { src, component: "InvoiceTable" } } })),
    { prompt, src },
  );
}

test("the agent's one fix lands on the same card, and the designer never sees a failure", async ({ page }, info) => {
  test.setTimeout(90_000);
  writeFileSync(failFile, "crash\n");
  // The second edit is the fix: the crash is gone by the time it runs.
  const prompts = await open(page, (n) => n === 2 && rmSync(failFile, { force: true }));
  await send(page, "Make the header row bolder");
  const pill = page.getByTestId("runs-pill");
  await expect(pill).toContainText("Landed", { timeout: 60_000 });
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain("Make the header row bolder");
  expect(prompts[1]).toContain('Fix this error from "Make the header row bolder"');
  await pill.click();
  const tray = page.getByTestId("runs-tray");
  await expect(tray).toBeVisible();
  await expect(tray.getByTestId("run-failure")).toHaveCount(0);
  await expect(tray).toContainText("Make the header row bolder");
  await page.screenshot({ path: info.outputPath("one-fix-landed.png") });
  expect(prompts).toHaveLength(2);
});

test("when the one fix fails too, the card says so in plain words, and nothing tries a third time", async ({ page }, info) => {
  test.setTimeout(90_000);
  writeFileSync(failFile, "crash\n");
  const prompts = await open(page, () => undefined);
  await send(page, "Make the totals louder");
  const pill = page.getByTestId("runs-pill");
  await expect(pill).toContainText("Didn't land", { timeout: 60_000 });
  await pill.click();
  const card = page.getByTestId("run-failure");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("run-failure-tried")).toHaveText("It tried one fix by itself, and that didn't work either.");
  expect(await card.innerText()).not.toMatch(GIT_WORDS);
  // Plain sentences on a draft file (E04 FR-8 Simple): the error text only when asked, with See error.
  await expect(card.getByTestId("run-failure-error")).toHaveCount(0);
  await expect(card).not.toContainText("FakeAgent");
  await card.getByTestId("run-see-error").click();
  await expect(card.getByTestId("run-failure-whole")).toContainText("FakeAgent");
  await card.getByTestId("run-see-error").click();
  await page.screenshot({ path: info.outputPath("one-fix-failed.png") });
  await card.screenshot({ path: info.outputPath("one-fix-failed-card.png") });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('Fix this error from "Make the totals louder"');
  rmSync(failFile, { force: true });
});
