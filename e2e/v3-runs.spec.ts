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
  await expect(page.getByTestId("history")).toBeVisible();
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
  // The fake agent writes an off-token value (`var(--inspa-fake-a, ...)`), so the check pass sends the step back once.
  // The retry is given the designer's answer and does not ask again (#1201): the run lands after one question.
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
  // #1201: count every time a run line goes back to Needs you after the answer (the check-pass retry used to ask again).
  await page.evaluate(() => {
    const w = window as unknown as { __askedAgain: number };
    w.__askedAgain = 0;
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.oldValue === null && (r.target as Element).hasAttribute("data-need")) w.__askedAgain += 1;
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-need"], attributeOldValue: true });
  });
  await q.getByTestId("run-quick-answer").filter({ hasText: "Yes" }).click();
  await expect(l.getByTestId("run-question")).toHaveCount(0, { timeout: 5000 });
  // Folded back into a line that has focus; the run goes on.
  await expect(l).toBeFocused();
  await expect(l).not.toHaveAttribute("data-status", "need", { timeout: 30_000 });
  // The run went on past its question and landed, asking nothing more.
  await expect(l).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await expect(l).not.toHaveAttribute("data-need", "");
  expect(await page.evaluate(() => (window as unknown as { __askedAgain: number }).__askedAgain)).toBe(0);
});

test("T-RN-06 (aura half): edited frame wears the aura and agent-tag; no other frame does; no wash while working", async ({ page }) => {
  test.setTimeout(180_000);
  if (inspa) {
    await killTree(inspa);
    inspa = undefined;
  }
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    ],
  });
  const started = await startInspa(app, { ...hold!.env, INSPA_FAKE_FAIL_FILE: failFile });
  inspa = started.child;
  baseUrl = started.url;
  await open(page);
  // The app can say Running before the canvas has drawn the seeded screens (CI shard 4 read 0 frames 10 ms after
  // Running, #1779): wait for both frames rather than read the count once.
  const frames = page.locator('[data-testid="editor-frame"]');
  await expect.poll(() => frames.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  const editedFrame = page.locator('[data-testid="editor-frame"][data-frame="s1"]');
  const otherFrame = page.locator('[data-testid="editor-frame"][data-frame="s2"]');
  // The "before" read must be the frame's settled surface: while its app is still loading the body shows --paper
  // (editor.css), which would make a wash-free run look like a background change.
  await expect(editedFrame.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const frameBgBefore = await editedFrame.getByTestId("editor-frame-body").evaluate((n) => getComputedStyle(n).backgroundColor);
  hold!.hold();
  try {
    const posted = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/edit");
    await send(page, "Aura check");
    await expect(line(page, "Aura check")).toHaveAttribute("data-status", "running", { timeout: 5000 });
    await posted;
    const aura = editedFrame.getByTestId("editing-live");
    await expect(aura).toHaveAttribute("data-state", "open", { timeout: 5000 });
    await expect(aura).toHaveClass(/\bk-agent\b/);
    // Only the edited frame wears the aura.
    await expect(page.getByTestId("editing-live")).toHaveCount(1);
    await expect(otherFrame.getByTestId("editing-live")).toHaveCount(0);
    // No frame wash while working (frame body background unchanged and zero .k-landed / .ed-wash).
    const frameBgDuring = await editedFrame.getByTestId("editor-frame-body").evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(frameBgDuring).toBe(frameBgBefore);
    // Agent tag sits inside the edited frame at bottom-left.
    const tag = editedFrame.getByTestId("agent-tag");
    await expect(tag).toBeVisible();
    await expect(tag.locator("b")).toContainText(/\S+/);
    const [fb, tb] = await Promise.all([box(editedFrame), box(tag)]);
    expect(tb.x).toBeGreaterThanOrEqual(fb.x - 1);
    expect(tb.x).toBeLessThan(fb.x + 80);
    expect(tb.y + tb.height).toBeLessThanOrEqual(fb.y + fb.height + 2);
    expect(tb.y).toBeGreaterThan(fb.y + fb.height / 2);
    await stopMine(page);
  } finally {
    hold!.release();
  }
});

test("T-RN-10: on release aura reaches closed, run-ripple plays once and leaves, History +1, no frame tint", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  const histChip = page.getByTestId("editor-steps");
  const histBefore = Number((await histChip.innerText()).match(/\d+/)?.[0] ?? "0");
  await page.evaluate(() => {
    const w = window as unknown as { __ripples: number; __rippleRemoved: boolean };
    w.__ripples = 0;
    w.__rippleRemoved = false;
    new MutationObserver((ms) => {
      for (const m of ms) {
        for (const n of Array.from(m.addedNodes)) {
          if (n instanceof HTMLElement && n.dataset.testid === "run-ripple") w.__ripples++;
        }
        for (const n of Array.from(m.removedNodes)) {
          if (n instanceof HTMLElement && n.dataset.testid === "run-ripple") w.__rippleRemoved = true;
        }
      }
    }).observe(document.body, { subtree: true, childList: true });
  });
  hold!.hold();
  try {
    await send(page, "Ripple release");
    await expect(page.getByTestId("editing-live")).toHaveAttribute("data-state", "open", { timeout: 5000 });
  } finally {
    hold!.release();
  }
  const l = line(page, "Ripple release");
  await expect(l).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await expect(l.getByTestId("run-see-change")).toBeVisible();
  await expect(page.getByTestId("editing-live")).toHaveAttribute("data-state", "closed", { timeout: 5000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ripples: number }).__ripples), { timeout: 5000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __rippleRemoved: boolean }).__rippleRemoved), { timeout: 5000 }).toBe(true);
  await expect(page.getByTestId("run-ripple")).toHaveCount(0);
  await expect.poll(async () => Number((await histChip.innerText()).match(/\d+/)?.[0] ?? "0"), { timeout: 10_000 }).toBe(histBefore + 1);
  // Landed line leaves after 4 s (no pointer hovering over it).
  await page.mouse.move(5, 450);
  await expect(l).toHaveCount(0, { timeout: 10_000 });
  // No frame keeps a tint.
  const washCount = await page.evaluate(() => document.querySelectorAll(".k-landed, .ed-wash").length);
  expect(washCount).toBe(0);
});

test("T-RN-11: sampling across landing never flashes white inside the frame app area (held snapshot covers reload)", async ({ page }) => {
  test.setTimeout(180_000);
  // Start a fresh server with screenshots enabled so snapshot tiles load from /api/canvas/shot.
  if (inspa) {
    await killTree(inspa);
    inspa = undefined;
  }
  const started = await startInspa(app, { ...hold!.env, INSPA_FAKE_FAIL_FILE: failFile }, { screenshots: true });
  inspa = started.child;
  baseUrl = started.url;
  await open(page);
  const firstFrame = page.locator('[data-testid="editor-frame"]').first();
  // Wait for the initial snapshot tile to load before running so the pre-landing paint is cached.
  const snap = firstFrame.getByTestId("editor-snapshot");
  await expect(snap).toHaveCount(1, { timeout: 30_000 });
  await expect
    .poll(() => snap.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0), { timeout: 30_000 })
    .toBe(true);

  const fb = await box(firstFrame.getByTestId("editor-frame-body"));
  // Watch for editor-frame-hold in the DOM: it can mount and unmount inside one screenshot IPC round-trip, so the
  // sampling loop below may never catch it. Installed before the run starts, so its first mount is not missed.
  await page.evaluate(() => {
    const w = window as unknown as { __holdSeen?: boolean };
    w.__holdSeen = !!document.querySelector('[data-testid="editor-frame-hold"]');
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="editor-frame-hold"]')) w.__holdSeen = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  hold!.hold();
  await send(page, "Snapshot hold test");
  await expect(firstFrame.getByTestId("editing-live")).toHaveAttribute("data-state", "open", { timeout: 5000 });
  hold!.release();

  // Sample PNG frames across landing for white flash and ensure hold snapshot mounts over iframe during transition.
  let holdSeen = false;
  const observerSawHold = () => page.evaluate(() => (window as unknown as { __holdSeen?: boolean }).__holdSeen === true);
  const pngs: Buffer[] = [];
  const start = Date.now();
  while (Date.now() - start < 15_000) {
    const hasHold = await firstFrame.locator('[data-testid="editor-frame-hold"]').count();
    if (hasHold > 0) holdSeen = true;
    if (pngs.length < 25) {
      pngs.push(
        await page.screenshot({ clip: { x: Math.max(0, fb.x), y: Math.max(0, fb.y), width: Math.min(200, fb.width), height: Math.min(200, fb.height) } }),
      );
    }
    const landedCount = await page.getByTestId("runs-stack").getAttribute("data-landed");
    if (landedCount === "1" && hasHold === 0 && (holdSeen || (await observerSawHold()))) break;
    await page.waitForTimeout(32);
  }
  expect(holdSeen || (await observerSawHold()), "the held snapshot mounted over the frame").toBe(true);
  const shares = await page.evaluate(
    async (all) => {
      const out: number[] = [];
      for (const b64 of all) {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let white = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i]! > 245 && data[i + 1]! > 245 && data[i + 2]! > 245) white++;
        out.push(white / (bitmap.width * bitmap.height));
      }
      return out;
    },
    pngs.map((p) => p.toString("base64")),
  );
  expect(Math.max(...shares), `max white share: ${shares.map((s) => s.toFixed(2)).join(" ")}`).toBeLessThan(0.9);
});

test.describe("T-RN-14 (visuals): states A to H in light and dark", () => {
  test("T-RN-14 (visuals): working aura, stack and dark state screenshots", async ({ page }, info) => {
    test.setTimeout(180_000);
    const dir = process.env.INSPA_POLISH_DIR;
    await open(page);
    hold!.hold();
    try {
      await send(page, "Visual screenshot run");
      const firstFrame = page.locator('[data-testid="editor-frame"]').first();
      await expect(firstFrame.getByTestId("editing-live")).toHaveAttribute("data-state", "open", { timeout: 5000 });
      await expect(page.getByTestId("runs-stack")).toBeVisible();

      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate((s) => {
          document.documentElement.dataset.theme = s;
        }, scheme);
        const stackShot = await page.getByTestId("runs-stack").screenshot({
          path: dir ? join(dir, `v3-runs-stack-${scheme}.png`) : info.outputPath(`v3-runs-stack-${scheme}.png`),
        });
        const frameShot = await firstFrame.screenshot({
          path: dir ? join(dir, `v3-runs-frame-${scheme}.png`) : info.outputPath(`v3-runs-frame-${scheme}.png`),
        });
        expect(stackShot.byteLength).toBeGreaterThan(100);
        expect(frameShot.byteLength).toBeGreaterThan(100);
        const axe = await new AxeBuilder({ page }).include('[data-testid="runs-stack"]').analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      }
      await stopMine(page);
    } finally {
      hold!.release();
    }
  });
});

test.describe("T-RN-15: reduced motion keeps all states reachable without aura drift or ripple transform", () => {
  test.use({ reducedMotion: "reduce" });

  test("T-RN-15: aura animation-name is none, run-ripple has no transform keyframe, live region announces", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as { __rippleAnims: string[]; __liveTexts: string[] };
      w.__rippleAnims = [];
      w.__liveTexts = [];
      new MutationObserver((ms) => {
        for (const m of ms) {
          for (const n of Array.from(m.addedNodes)) {
            if (n instanceof HTMLElement && n.dataset.testid === "run-ripple") {
              requestAnimationFrame(() => {
                w.__rippleAnims.push(getComputedStyle(n).animationName);
                w.__rippleAnims.push(getComputedStyle(n, "::before").animationName);
              });
            }
          }
        }
        const liveText = document.querySelector('[data-testid="runs-live"]')?.textContent?.trim();
        if (liveText) w.__liveTexts.push(liveText);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    hold!.hold();
    try {
      await send(page, "Reduced run");
      const aura = page.getByTestId("editing-live");
      await expect(aura).toHaveAttribute("data-state", "open", { timeout: 5000 });
      const anims = await aura.evaluate((n) => [getComputedStyle(n).animationName, getComputedStyle(n, "::before").animationName]);
      expect(anims).toEqual(["none", "none"]);
    } finally {
      hold!.release();
    }
    await expect(line(page, "Reduced run")).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
    const { anims, lives } = await page.evaluate(() => {
      const w = window as unknown as { __rippleAnims: string[]; __liveTexts: string[] };
      return { anims: w.__rippleAnims, lives: w.__liveTexts };
    });
    expect(anims.every((a) => a === "none" || !a.includes("scale"))).toBe(true);
    expect(lives.some((t) => t.includes("landed"))).toBe(true);
  });
});

// AU-10 (#1311, audit #1299): a held run shows where and how far it is: four step segments on its line, the agent tag
// "<agent> · step n of 4", and a run-skeleton over what it rewrites, gone once it lands. The expanded deck says why a
// line stays past its 4 s. Screenshots of working, landing and the expanded deck, light and dark, for polish evidence.
test("AU-10: a held run has 4 step segments, a step n of 4 agent tag and a skeleton over its region; landing clears it; the deck says why lines stay", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  if (inspa) {
    await killTree(inspa);
    inspa = undefined;
  }
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    ],
  });
  const started = await startInspa(app, { ...hold!.env, INSPA_FAKE_FAIL_FILE: failFile });
  inspa = started.child;
  baseUrl = started.url;
  await open(page);
  const editedFrame = page.locator('[data-testid="editor-frame"][data-frame="s1"]');
  await expect(editedFrame.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const shots = process.env.INSPA_SHOTS;
  const shoot = async (name: string) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const path = info.outputPath(`au10-${name}-${scheme}.png`);
      await page.screenshot({ path });
      if (shots) await page.screenshot({ path: join(shots, `au10-${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
  hold!.hold();
  try {
    await send(page, "Status header louder");
    const l = line(page, "Status header louder");
    await expect(l).toHaveAttribute("data-status", "running", { timeout: 5000 });
    // RN-3: four segments (plan, edit, check, land); the held fake agent is editing, so step 2 is active.
    await expect(l.locator(".ed-line-seg")).toHaveCount(4);
    await expect(l.locator('.ed-line-seg[data-seg="active"]')).toHaveCount(1, { timeout: 10_000 });
    const tag = editedFrame.getByTestId("agent-tag");
    await expect(tag).toBeVisible({ timeout: 5000 });
    await expect(tag).toHaveText(/^Fake agent ?step [1-4] of 4$/, { timeout: 10_000 });
    expect(await tag.innerText()).not.toMatch(/\bYou\b|\.tsx\b|\bfake\b/);
    // The skeleton covers what the run rewrites, inside the edited frame only.
    const skel = editedFrame.getByTestId("run-skeleton").first();
    await expect(skel).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-frame="s2"] [data-testid="run-skeleton"]')).toHaveCount(0);
    const [fb, sb] = await Promise.all([box(editedFrame.getByTestId("editor-frame-body")), box(skel)]);
    expect(sb.x).toBeGreaterThanOrEqual(fb.x - 1);
    expect(sb.y).toBeGreaterThanOrEqual(fb.y - 1);
    expect(sb.x + sb.width).toBeLessThanOrEqual(fb.x + fb.width + 1);
    expect(sb.y + sb.height).toBeLessThanOrEqual(fb.y + fb.height + 1);
    expect(sb.width * sb.height).toBeGreaterThan(0);
    // MO-RN-3: a 1.8 s linear loop; a static tint with reduced motion (this config's default).
    expect(await skel.evaluate((n) => getComputedStyle(n, "::before").animationName)).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await skel.evaluate((n) => getComputedStyle(n, "::before").animationDuration)).toBe("1.8s");
    expect(await skel.evaluate((n) => getComputedStyle(n, "::before").animationTimingFunction)).toBe("linear");
    await shoot("working");
  } finally {
    hold!.release();
  }
  const l = line(page, "Status header louder");
  await expect(l).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  // Looking at it (keyboard focus) keeps it past its 4 s (MO-RN-12).
  await l.focus();
  await expect(page.getByTestId("run-skeleton")).toHaveCount(0, { timeout: 5000 });
  // The landed line says so (MO-RN-11): "Landed · title" with See changes, its steps over.
  await expect(l).toContainText("Landed · Status header louder");
  await shoot("landing");
  // The deck, expanded with ⌘J: past its 4 s the kept line says why it stays.
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.getByTestId("runs-stack")).toHaveAttribute("data-expanded", "");
  await l.focus();
  await expect(page.getByTestId("runs-kept")).toHaveText("Kept while you look · ⌘J to fold", { timeout: 8000 });
  await expect(l).toHaveCount(1);
  await shoot("expanded-deck");
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.getByTestId("runs-kept")).toHaveCount(0);
});
