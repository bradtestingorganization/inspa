// V3-09 Runs (master doc › Canvas screens › V3-09 Runs: the agent at work, in place), the e2e half of its test table,
// first half (P7a of #1089): the run stack above the composer, its lines and their order, the fold, the cards a line
// grows into, the landed line's 4 s, stop and failure. T-RN-06 (geometry), 07, 08, 09, 12, 13. The aura, ripple,
// skeleton and snapshot hold (T-RN-06's aura half, 10, 11, 14, 15) land in P7b.
// The fake agent is held with INSPA_FAKE_HOLD_FILE (e2e/fake-hold.ts) and made to fail with INSPA_FAKE_FAIL_FILE.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const REL = "src/billing/InvoiceTable.tsx";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;
let failFile = "";
let selection: { src: string; component: string; tag: string; text: string };

// Each test has its own copy of the demo and its own server: a server stays busy for a while after a run's line says
// Landed or Stopped, and a test's first edit must not be refused as busy because of the test before it (#1089).
test.beforeEach(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-runs-");
  seedWorkspace(app);
  hold = fakeHold(app);
  hold.release();
  failFile = join(tmpdir(), `${basename(app)}.fake-fail`);
  rmSync(failFile, { force: true });
  const lines = readFileSync(join(app, REL), "utf8").split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
  expect(at).toBeGreaterThan(0);
  selection = { src: `${REL}:${at}:11`, component: "InvoiceTable", tag: "th", text: "Status" };
  const started = await startInspa(app, { ...hold.env, INSPA_FAKE_FAIL_FILE: failFile });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterEach(async () => {
  hold?.release();
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (failFile) rmSync(failFile, { force: true });
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
  await expect(page.getByTestId("composer")).toBeVisible();
}

async function send(page: Page, prompt: string) {
  await page.evaluate(([prompt, selection]) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt, selection } })), [
    prompt,
    selection,
  ] as const);
}

/** The line of the run whose prompt has `text` (by its name, which a line grown into a card keeps). */
function line(page: Page, text: string): Locator {
  return page.getByTestId("runs-stack").locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(text)}]`);
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b, "a box").toBeTruthy();
  return b!;
}

/** ⌘. stops my running run (the server gets its cancel) and drops the queued ones: no line is left working. */
async function stopMine(page: Page) {
  const cancelled = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/edit/cancel");
  await page.keyboard.press("ControlOrMeta+Period");
  expect((await cancelled).ok()).toBe(true);
  await expect(page.getByTestId("runs-stack").locator('[data-status="running"], [data-status="queued"]')).toHaveCount(0, { timeout: 30_000 });
}

const GIT_WORDS = /\b(merge|branch|commit|ref|pull|push|PR)\b/i;

test("T-RN-06: a sent prompt shows one stack line within 1 s, 8 px above the composer, with its x and width; no pill, no tray", async ({ page }) => {
  test.setTimeout(180_000);
  hold!.hold();
  try {
    await open(page);
    const stack = page.getByTestId("runs-stack");
    await expect(stack).toHaveAttribute("role", "region");
    await expect(stack).toHaveAccessibleName("Runs");
    await expect(stack.getByTestId("run-card")).toHaveCount(0);
    const t0 = Date.now();
    await send(page, "Overdue rows louder");
    const l = line(page, "Overdue rows louder");
    await expect(l).toHaveCount(1, { timeout: 1000 });
    expect(Date.now() - t0).toBeLessThan(1500);
    await expect(l).toHaveAttribute("data-status", "running");
    await expect(l).toHaveAccessibleName(/^Working.*, Overdue rows louder$/);
    await expect(l.getByTestId("run-stop")).toBeVisible();
    // Directly above the composer: 8 px gap, same x and width.
    await expect(async () => {
      const [lb, cb] = await Promise.all([box(l), box(page.getByTestId("composer"))]);
      expect(Math.abs(cb.y - (lb.y + lb.height) - 8)).toBeLessThanOrEqual(1);
      expect(Math.abs(lb.x - cb.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(lb.width - cb.width)).toBeLessThanOrEqual(1);
      expect(lb.height).toBe(40);
    }).toPass({ timeout: 3000 });
    // The E11 pill and tray are gone.
    await expect(page.getByTestId("runs-pill")).toHaveCount(0);
    await expect(page.getByTestId("runs-tray")).toHaveCount(0);
    expect(await stack.innerText()).not.toMatch(GIT_WORDS);
  } finally {
    hold!.release();
  }
  // It lands: the line says Landed with See changes, announced, and leaves after its 4 s.
  const l = line(page, "Overdue rows louder");
  await expect(l).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await expect(l).toContainText("Landed · Overdue rows louder");
  await expect(l.getByTestId("run-see-change")).toBeVisible();
  await expect(page.getByTestId("runs-live")).toHaveText("Overdue rows louder landed");
  // No landed toast: the line says it.
  await expect(page.getByTestId("editor-toast").filter({ hasText: "landed" })).toHaveCount(0);
  await expect(l).toHaveCount(0, { timeout: 8000 });
});

test("T-RN-12: ⌘. stops my run: the line says Stopped with Resume and leaves after 4 s; a failing step grows into run-failure with Fix it", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await open(page);
  hold!.hold();
  const posted = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/edit");
  await send(page, "Tighter table rows");
  const l = line(page, "Tighter table rows");
  await expect(l).toHaveAttribute("data-status", "running");
  await posted;
  const cancelled = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/edit/cancel");
  await page.keyboard.press("ControlOrMeta+Period");
  await cancelled;
  hold!.release();
  await expect(l).toHaveAttribute("data-status", "stopped", { timeout: 30_000 });
  await expect(l).toContainText("Stopped · Tighter table rows");
  await expect(l.getByTestId("run-resume")).toBeVisible();
  await page.mouse.move(5, 450);
  await expect(l).toHaveCount(0, { timeout: 8000 });

  writeFileSync(failFile, "crash");
  try {
    await send(page, "Break the table");
    const f = line(page, "Break the table");
    await expect(f).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
    // It opens as its failure card (MO-RN-14), danger-ringed, and stays.
    const card = f.getByTestId("run-failure");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-state", /open|opening/);
    await expect(card).toContainText("This step didn't land");
    await expect(card.getByTestId("run-fix")).toBeVisible();
    await expect(card.getByTestId("run-failure-where")).toHaveText("Nothing changed. You're still on the last good step.");
    expect(await card.innerText()).not.toMatch(GIT_WORDS);
    await f.getByTestId("run-dismiss").click();
    await expect(f).toHaveCount(0);
  } finally {
    rmSync(failFile, { force: true });
  }
});

test("T-RN-02 (e2e): hovering a landed line keeps it; leaving lets its 4 s run out; See changes removes it at once", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Quieter header");
  const l = line(page, "Quieter header");
  await expect(l).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await l.hover();
  // Held well past its 4 s while the pointer is on it (polled, not slept).
  const held = Date.now();
  await expect(async () => {
    expect(await l.count()).toBe(1);
    expect(Date.now() - held).toBeGreaterThan(4500);
  }).toPass({ timeout: 8000, intervals: [500] });
  await page.mouse.move(5, 450);
  await expect(l).toHaveCount(0, { timeout: 8000 });

  await send(page, "Calmer header");
  const l2 = line(page, "Calmer header");
  await expect(l2).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await l2.getByTestId("run-see-change").click();
  await expect(l2).toHaveCount(0, { timeout: 1000 });
  await expect(page.getByTestId("history-sheet")).toBeVisible();
});

// T-RN-07: Visual only is on by default, so `fake:sort` (it adds a sort to the file: a behaviour change) is held.
test("T-RN-07: a behaviour step's line leads with data-need; ↵ grows it into run-approval at the line's x; Skip drops it; Allow folds it and the run lands", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page);
  hold!.hold();
  await send(page, "A run that keeps working");
  await expect(line(page, "A run that keeps working")).toHaveCount(1, { timeout: 5000 });
  const sortLine = "const fakeOverdueFirst = ";
  // Skip: dropped, the file untouched. (The held run above is queued behind nothing: it holds the agent.)
  hold!.release();
  await expect(line(page, "A run that keeps working")).toHaveAttribute("data-status", "landed", { timeout: 60_000 });

  await send(page, "Sort overdue first fake:sort");
  const need = line(page, "Sort overdue first");
  await expect(need).toHaveAttribute("data-need", "", { timeout: 60_000 });
  await expect(need).toHaveAttribute("data-status", "need");
  // It leads the stack.
  await expect(page.getByTestId("runs-stack").getByTestId("run-card").first()).toHaveAttribute("data-run", (await need.getAttribute("data-run"))!);
  await expect(need).toHaveAccessibleName(/^Needs you, Sort overdue first/);
  await expect(page.getByTestId("runs-live")).toHaveText("Sort overdue first fake:sort needs you");
  // ↵ on the focused line grows it into the approval card, anchored to the line's x.
  const lineBox = await box(need);
  await need.focus();
  await page.keyboard.press("Enter");
  const card = need.getByTestId("run-approval");
  await expect(card).toHaveAttribute("data-state", "open", { timeout: 5000 });
  await expect(card).toHaveAttribute("data-motion", /glide|fade/);
  const cb = await box(card);
  expect(Math.abs(cb.x - lineBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(cb.width - lineBox.width)).toBeLessThanOrEqual(1);
  await expect(card).toContainText("changes behaviour");
  await expect(card.getByTestId("run-behaviour-flag")).toHaveText("Behaviour change");
  // Its first action has focus.
  await expect(card.getByTestId("run-allow")).toBeFocused();
  expect(await card.innerText()).not.toMatch(GIT_WORDS);
  await card.getByTestId("run-skip").click();
  await expect(need).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("runs-live")).toHaveText("Sort overdue first fake:sort skipped");
  expect(readFileSync(join(app, REL), "utf8")).not.toContain(sortLine);

  // Allow, right on the line: the step lands.
  await send(page, "Sort overdue first again fake:sort");
  const again = line(page, "Sort overdue first again");
  await expect(again).toHaveAttribute("data-need", "", { timeout: 60_000 });
  await again.getByTestId("run-line-open").click();
  await expect(again.getByTestId("run-approval")).toHaveAttribute("data-state", "open");
  await again.getByTestId("run-allow").click();
  await expect(again.getByTestId("run-approval")).toHaveCount(0, { timeout: 30_000 });
  await expect(again).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  expect(readFileSync(join(app, REL), "utf8")).toContain(sortLine);
  // Put the file back for the tests after this one.
  writeFileSync(
    join(app, REL),
    readFileSync(join(app, REL), "utf8")
      .split("\n")
      .filter((l) => !l.startsWith(sortLine))
      .join("\n"),
  );
});

test("T-RN-09: four held runs fold into one summary line; ⌘J expands it, Esc folds it; hover expands and leaving folds after 600 ms", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  hold!.hold();
  try {
    for (const p of ["One more", "Two more", "Three more", "Four more"]) await send(page, p);
    const summary = page.getByTestId("runs-summary");
    await expect(summary).toBeVisible({ timeout: 5000 });
    await expect(summary).toHaveText(/^4 runs · 1 working · 3 queued/);
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("runs-stack")).toHaveAttribute("data-folded", "");
    await expect(page.getByTestId("runs-stack").getByTestId("run-card")).toHaveCount(0);
    // ⌘J expands it, focus on the first line; Esc folds it.
    await page.mouse.move(5, 450);
    await page.keyboard.press("ControlOrMeta+j");
    await expect(page.getByTestId("runs-stack")).toHaveAttribute("data-expanded", "");
    await expect(page.getByTestId("runs-stack").getByTestId("run-card")).toHaveCount(4);
    await expect(page.getByTestId("runs-stack").getByTestId("run-card").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("runs-stack").getByTestId("run-card").nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(summary).toBeVisible();
    // Hover expands; leaving folds after 600 ms.
    await summary.hover();
    await expect(page.getByTestId("runs-stack").getByTestId("run-card")).toHaveCount(4);
    const left = Date.now();
    await page.mouse.move(5, 450);
    await expect(summary).toBeVisible({ timeout: 3000 });
    expect(Date.now() - left).toBeGreaterThanOrEqual(550);
    await stopMine(page);
  } finally {
    hold!.release();
  }
});

// RN-11: the server doesn't turn the check pass on for the fake yet (#444), so this adds one to the run's `done` line.
test("T-RN-13: opening a line shows its check pass rows and the on-system score", async ({ page }) => {
  test.setTimeout(120_000);
  const result = (attempt: number, findings: object[], share: number) => ({
    attempt,
    passed: !findings.some((f) => (f as { blocking: boolean }).blocking),
    findings,
    rendered: true,
    score: { tokens: 3, components: 0, raw: share === 1 ? 0 : 1, share },
    durationMs: 800,
  });
  const offToken = { kind: "off-token", message: "#d92d20 is not a token; use --color-danger", value: "#d92d20", blocking: true };
  const check = { first: result(1, [offToken], 0.75), result: result(2, [], 1), retried: true, marked: false };
  await page.route("**/api/edit", async (route) => {
    const res = await route.fetch();
    const body = (await res.text())
      .split("\n")
      .map((l) => (l.includes('"type":"done"') ? JSON.stringify({ ...JSON.parse(l), check }) : l))
      .join("\n");
    await route.fulfill({ response: res, body });
  });
  await open(page);
  await send(page, "Checked header");
  const l = line(page, "Checked header");
  await expect(l).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await l.hover();
  await l.getByTestId("run-line-title").click();
  const rows = l.getByTestId("run-checks").locator("li");
  await expect(rows).toHaveText([/1Edited/, /2Check.*1 off-token value/, /3Retry 1/, /4Check.*On-system 100%/]);
  await expect(l.getByTestId("run-score")).toHaveText("On-system 100%");
  await page.unroute("**/api/edit");
});

test("T-RN-14 (axe half): axe finds nothing on the stack with a line, a grown card and the summary", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  hold!.hold();
  try {
    await send(page, "Axe one");
    await expect(line(page, "Axe one")).toHaveCount(1, { timeout: 5000 });
    const scan = async () => {
      const r = await new AxeBuilder({ page }).include('[data-testid="runs-stack"]').analyze();
      expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    };
    await scan();
    await line(page, "Axe one").getByTestId("run-line-title").click();
    await expect(line(page, "Axe one").getByTestId("run-detail")).toBeVisible();
    await scan();
    for (const p of ["Axe two", "Axe three", "Axe four"]) await send(page, p);
    await page.mouse.move(5, 450);
    await expect(page.getByTestId("runs-summary")).toBeVisible({ timeout: 5000 });
    await scan();
    await stopMine(page);
  } finally {
    hold!.release();
  }
});

test("T-RN-08: run-question opens from its line; a quick answer lets the run go on; focus returns to the line", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Bolder header ask: Bold or caps?");
  const l = line(page, "Bolder header");
  await expect(l).toHaveAttribute("data-need", "", { timeout: 60_000 });
  await expect(l.getByTestId("run-line-open")).toHaveText("Answer");
  await l.getByTestId("run-line-open").click();
  const q = l.getByTestId("run-question");
  await expect(q).toHaveAttribute("data-state", "open");
  await expect(q.getByTestId("run-question-text")).toHaveText("Bold or caps?");
  await expect(q.getByTestId("run-quick-answer")).toHaveText(["Yes", "No"]);
  await q.getByTestId("run-quick-answer").filter({ hasText: "Yes" }).click();
  await expect(l.getByTestId("run-question")).toHaveCount(0, { timeout: 5000 });
  // Folded back into a line that has focus; the run goes on.
  await expect(l).toBeFocused();
  await expect(l).not.toHaveAttribute("data-status", "need", { timeout: 30_000 });
  // Not asserted: the landing. The fake agent asks again on its check-pass retry (reported on #610).
});
