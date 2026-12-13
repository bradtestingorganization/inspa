// V3-10 History and changes (master doc › Canvas screens › V3-10): History lives in the right slot, morphs
// with the inspector, previews turns by scrubbing the timeline, opens one change into an interactive compare split,
// and restores without rewriting past turns. T-HI-05 to T-HI-12.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const REL = "src/billing/InvoiceTable.tsx";
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;
let failFile = "";
let selection: { src: string; component: string; tag: string; text: string };

test.beforeEach(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-history-");
  seedWorkspace(app, WORKSPACE);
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
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

async function send(page: Page, prompt: string, route?: string) {
  const stepsButton = page.getByTestId("editor-steps");
  const stepsBefore = (await stepsButton.getAttribute("aria-label")) ?? "";
  await page.evaluate(([p, sel, r]) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt: p, selection: sel, route: r } })), [
    prompt,
    selection,
    route,
  ] as const);
  const title = prompt.split("\n")[0]!;
  const card = page.getByTestId("runs-stack").locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(title)}]`);
  await expect(card).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  // "Landed" shows before the editor has read the run's step back (#1339): the card learns its step, and the session
  // its count, a moment later. Wait for both, so See changes opens on the turn (MO-HI-8) and History opens on a list
  // that already holds it, rather than seeing it land after History opened (MO-HI-9, MO-HI-10).
  // The landed line can leave the stack on a busy machine before this reads it; only a line still there must know its step.
  await expect
    .poll(
      async () =>
        (await card.count()) === 0 ||
        /^\d+$/.test(
          (await card
            .first()
            .getAttribute("data-step", { timeout: 500 })
            .catch(() => null)) ?? "",
        ),
      {
        timeout: 10_000,
      },
    )
    .toBe(true);
  await expect(stepsButton).not.toHaveAttribute("aria-label", stepsBefore, { timeout: 10_000 });
}

async function selectStatusPill(page: Page) {
  const pill = page.frameLocator("iframe.ed-app").first().locator(".invoice-table .pill").first();
  await expect(pill).toBeVisible({ timeout: 30_000 });
  const frameEl = page.locator("iframe.ed-app").first();
  await expect(async () => {
    const f = await frameEl.evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const b = await pill.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const cx = f.x + (b.x + b.width / 2) * f.k;
    const cy = f.y + (b.y + b.height / 2) * f.k;
    await page.mouse.move(cx, cy);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", /StatusPill|span/, { timeout: 1500 });
    await page.mouse.click(cx, cy);
    await expect(page.getByTestId("editor-sel")).toHaveCount(1, { timeout: 2000 });
    await expect(page.getByTestId("editor-inspector")).toHaveAttribute("data-state", "open", { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
}

test("T-HI-05: ⇧H and History button open [data-testid=history] in the right slot without covering the canvas", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-steps").click();
  const history = page.getByTestId("history");
  await expect(history).toBeVisible({ timeout: 5000 });
  const hb = (await history.boundingBox())!;
  expect(hb.x + hb.width).toBeGreaterThanOrEqual(1440 - 16);
  expect(hb.x + hb.width).toBeLessThanOrEqual(1440);
  expect(hb.y).toBeGreaterThanOrEqual(60);
  expect(hb.y).toBeLessThanOrEqual(70);
  // Canvas is still uncovered to the left of History's left edge.
  const hitLeft = await page.evaluate((hx) => document.elementFromPoint(hx - 20, 300)?.closest('[data-testid="history"]') !== null, hb.x);
  expect(hitLeft).toBe(false);

  await page.keyboard.press("Shift+H");
  await expect(history).toHaveCount(0, { timeout: 5000 });
  await page.keyboard.press("Shift+H");
  await expect(history).toBeVisible({ timeout: 5000 });
});

test("T-HI-06: with inspector open, History reuses the same right-slot island and Esc restores inspector selection", async ({ page }) => {
  await open(page);
  await selectStatusPill(page);
  const slot = page.getByTestId("editor-inspector");
  await expect(slot).toHaveAttribute("data-slot", "inspector");
  const handle = await slot.elementHandle();

  await page.keyboard.press("Shift+H");
  await expect(slot).toHaveAttribute("data-slot", "history", { timeout: 5000 });
  await expect(page.getByTestId("history")).toBeVisible();
  const sameAfterOpen = await page.evaluate((el) => el === document.querySelector('[data-testid="editor-inspector"]'), handle);
  expect(sameAfterOpen).toBe(true);

  await page.keyboard.press("Escape");
  await expect(slot).toHaveAttribute("data-slot", "inspector", { timeout: 5000 });
  await expect(slot).toHaveAttribute("data-tenant", "inspect");
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  const sameAfterEsc = await page.evaluate((el) => el === document.querySelector('[data-testid="editor-inspector"]'), handle);
  expect(sameAfterEsc).toBe(true);
});

test("T-HI-07: arrowing down previews an older turn with banner and data-viewing; Esc clears both", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "First table change\n- color: var(--color-danger)");
  await send(page, "Second table change\n- font-weight: 700");

  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(2, { timeout: 10_000 });
  await list.getByTestId("history-entry").first().focus();
  await page.keyboard.press("ArrowDown");

  const banner = page.getByTestId("history-viewing");
  await expect(banner).toBeVisible({ timeout: 5000 });
  await expect(banner).toContainText("Viewing 1 turn ago");
  await expect(page.locator('[data-testid="editor-frame"][data-viewing]').first()).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator('[data-testid="editor-frame"][data-viewing]')).toHaveCount(0);
});

test("T-HI-08: opening a change shows [data-testid=compare-slider] at 50; ArrowRight sets 60; drag to 25% sets ~25", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Slider table change\n- color: var(--color-danger)");

  await page.keyboard.press("Shift+H");
  const entry = page.getByTestId("history-entry").first();
  await entry.click();
  await entry.getByTestId("history-open-change").first().click();
  await expect(page.getByTestId("history-change-opened")).toBeVisible({ timeout: 5000 });

  const slider = page.getByTestId("compare-slider");
  await expect(slider).toBeVisible({ timeout: 5000 });
  const handle = page.getByTestId("compare-handle");
  await expect(handle).toHaveAttribute("aria-valuenow", "50");
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect(handle).toHaveAttribute("aria-valuenow", "60");

  const sb = (await slider.boundingBox())!;
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width * 0.25, hb.y + hb.height / 2, { steps: 6 });
  await page.mouse.up();
  const val = Number(await handle.getAttribute("aria-valuenow"));
  expect(Math.abs(val - 25)).toBeLessThanOrEqual(2);
});

test("#1300 MO-HI-4/6: scrubbing to a turn on Invoices edges and pictures Invoices, dims Dashboard to 55%, and its change splits Invoices", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await open(page);
  // Three turns, viewing the middle one: the session's first step has no before picture (#1582 notes it), so it isn't the one opened.
  await send(page, "Scrub change one\n- color: var(--color-danger)", "/invoices");
  await send(page, "Scrub change two\n- font-weight: 700", "/invoices");
  await send(page, "Scrub change three\n- color: var(--color-ink)", "/invoices");

  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(3, { timeout: 10_000 });
  await list.getByTestId("history-entry").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("history-viewing")).toContainText("Viewing 1 turn ago", { timeout: 5000 });

  const invoices = page.locator('[data-testid="editor-frame"][aria-label$="/invoices"]');
  const dashboard = page.locator('[data-testid="editor-frame"][aria-label$="/dashboard"]');
  // The frame the turn changed carries the 1.5 px ink edge and shows its picture from then, never "No picture".
  await expect(invoices).toHaveAttribute("data-viewing", /\d/);
  await expect(invoices).not.toHaveAttribute("data-viewing-dim", /.*/);
  await expect(invoices.getByTestId("history-viewing-shot")).toBeVisible({ timeout: 10_000 });
  await expect(invoices.getByTestId("history-viewing-note")).toHaveCount(0);
  // The edge is 1.5 screen px at any zoom: its spread in frame px times the frame's on-screen scale.
  const edge = await invoices.locator(":scope > .ed-frame").evaluate((el) => {
    const spread = /0px 0px 0px ([\d.]+)px/.exec(getComputedStyle(el).boxShadow)?.[1];
    return spread ? Number(spread) * (el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth) : 0;
  });
  expect(edge).toBeCloseTo(1.5, 1);
  // The frame it didn't touch steps back to 55%, with no ink edge.
  await expect(dashboard).toHaveAttribute("data-viewing-dim", "");
  await expect(dashboard).not.toHaveAttribute("data-viewing", /.*/);
  await expect.poll(() => dashboard.evaluate((el) => getComputedStyle(el).opacity), { timeout: 5000 }).toBe("0.55");

  // ↵ opens the change: the split sits on the changed frame (Invoices), with its Before and After pictures and a 26 px knob.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("history-change-opened")).toBeVisible({ timeout: 5000 });
  const slider = invoices.getByTestId("compare-slider");
  await expect(slider).toBeVisible({ timeout: 5000 });
  await expect(dashboard.getByTestId("compare-slider")).toHaveCount(0);
  await expect(slider.locator('img[alt="Before screen"]')).toHaveCount(1, { timeout: 10_000 });
  await expect(slider.locator('img[alt="After screen"]')).toHaveCount(1);
  const knob = (await slider.locator(".ed-cmp-knob").boundingBox())!;
  expect(Math.round(knob.width)).toBe(26);
  expect(Math.round(knob.height)).toBe(26);
  // The frame is still viewed (its picture cover stays mounted), and the split paints above that cover, so the person
  // sees Before | After and the knob, not the cover's picture. The cover ignores the pointer, so a hit test can't tell:
  // compare the two siblings' stacking in the frame.
  const cover = invoices.getByTestId("history-viewing-cover");
  await expect(cover).toHaveCount(1);
  const z = (l: typeof cover) => l.evaluate((el) => Number(getComputedStyle(el).zIndex) || 0);
  expect(await z(slider)).toBeGreaterThan(await z(cover));
});

test("T-HI-09: Restore to here adds a Restore turn and reverts file content; Undo restore adds another and restores file", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Turn one change\n- color: var(--color-danger)");
  const afterOne = readFileSync(join(app, REL), "utf8");
  await send(page, "Turn two change\n- font-weight: 700");
  const afterTwo = readFileSync(join(app, REL), "utf8");
  expect(afterTwo).not.toBe(afterOne);

  await page.keyboard.press("Shift+H");
  const older = page.getByTestId("history-entry").nth(1);
  await older.click();
  await page.getByTestId("history-revert-turn").click();

  await expect(page.getByTestId("history-entry")).toHaveCount(3, { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(afterOne);
  // The toast reads the new Restore card's own line, so both say the same words.
  const card = (await page.getByTestId("history-entry").first().innerText()).trim();
  expect(card).toContain('Undid "Turn two change"');
  await expect(page.getByTestId("editor-toast").filter({ hasText: 'Undid "Turn two change"' })).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId("editor-toast").filter({ hasText: /turns? undone/ })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("history-restore-toast.png") });

  const undoBtn = page.getByTestId("editor-toast-action");
  await expect(undoBtn).toHaveText("Undo", { timeout: 5000 });
  await undoBtn.click();
  await expect(page.getByTestId("history-entry")).toHaveCount(4, { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(afterTwo);
});

test("V3-10 Restore toast: Undo restore only when the restore undid several turns", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Several one change\n- color: var(--color-danger)");
  const afterOne = readFileSync(join(app, REL), "utf8");
  await send(page, "Several two change\n- font-weight: 700");
  await send(page, "Several three change\n- font-style: italic");

  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-entry")).toHaveCount(3, { timeout: 10_000 });
  const oldest = page.getByTestId("history-entry").nth(2);
  await oldest.click();
  await oldest.getByTestId("history-revert-turn").click();

  await expect(page.getByTestId("history-entry")).toHaveCount(4, { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(afterOne);
  const toast = page.getByTestId("editor-toast").filter({ hasText: 'Restored to "Several one change" · Undid 2 turns' });
  await expect(toast).toBeVisible({ timeout: 5000 });
  await expect(toast.getByTestId("editor-toast-action")).toHaveText("Undo restore");
  await page.screenshot({ path: test.info().outputPath("history-restore-several-toast.png") });
});

test("V3-10 Viewing banner: Restore to here adds one Restore turn from the banner, and the banner leaves", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Banner one change\n- color: var(--color-danger)");
  const afterOne = readFileSync(join(app, REL), "utf8");
  await send(page, "Banner two change\n- font-weight: 700");
  expect(readFileSync(join(app, REL), "utf8")).not.toBe(afterOne);

  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(2, { timeout: 10_000 });
  await list.getByTestId("history-entry").first().focus();
  await page.keyboard.press("ArrowDown");

  const banner = page.getByTestId("editor-banner");
  await expect(page.getByTestId("history-viewing")).toContainText("Viewing 1 turn ago");
  // Anatomy: "Viewing 1 turn ago · read-only", Back to now (Esc), Restore to here.
  await expect(banner.getByRole("button")).toHaveText(["Back to now", "Restore to here"]);
  await banner.getByRole("button", { name: "Restore to here" }).click();

  await expect(page.getByTestId("history-viewing")).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator('[data-testid="editor-frame"][data-viewing]')).toHaveCount(0);
  await expect(list.getByTestId("history-entry")).toHaveCount(3, { timeout: 15_000 });
  await expect(list.getByTestId("history-entry").first()).toContainText('Undid "Banner two change');
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(afterOne);
  await expect(page.getByTestId("editor-toast").filter({ hasText: 'Undid "Banner two change"' })).toBeVisible({ timeout: 5000 });
  // One turn undone: the toast says 'Undid "…"', so its button is plain Undo (Undo restore is for several turns).
  await expect(page.getByTestId("editor-toast-action")).toHaveText("Undo");
  // Focus goes to the turn restored to, rather than falling to the page as the banner leaves.
  await expect(list.getByTestId("history-entry").filter({ hasText: "Banner one change" })).toBeFocused();

  // The newest turn is now: arrowing to it shows no banner, so there is no Restore to here to press.
  await list.getByTestId("history-entry").first().focus();
  await expect(page.getByTestId("history-banner-restore")).toHaveCount(0);
});

test("V3-10 ⌘Z in History: undoes the last turn as a new Undo turn, even while viewing; the toast's Undo takes it back", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  const original = readFileSync(join(app, REL), "utf8");
  await send(page, "Turn one change\n- color: var(--color-danger)");
  const afterOne = readFileSync(join(app, REL), "utf8");
  await send(page, "Turn two change\n- font-weight: 700");
  const afterTwo = readFileSync(join(app, REL), "utf8");
  expect(afterTwo).not.toBe(afterOne);
  expect(afterOne).not.toBe(original);

  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-entry")).toHaveCount(2, { timeout: 10_000 });
  // Viewing the older turn: ⌘Z still undoes the newest turn on now (never rewrites the past), and ends viewing.
  await page.getByTestId("history-entry").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("history-viewing")).toBeVisible({ timeout: 5000 });
  await page.keyboard.press("ControlOrMeta+z");

  await expect(page.getByTestId("history-entry")).toHaveCount(3, { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(afterOne);
  await expect(page.getByTestId("history-viewing")).toHaveCount(0);
  await expect(page.getByTestId("editor-toast").filter({ hasText: 'Undid "Turn two change"' })).toBeVisible({ timeout: 5000 });
  // History stays open: the Undo turn is a new card at the top.
  await expect(page.getByTestId("history")).toBeVisible();

  // A second ⌘Z walks back to the turn before (past the Undo turn), not a toggle.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("history-entry")).toHaveCount(4, { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(original);
  const undidOne = page.getByTestId("editor-toast").filter({ hasText: 'Undid "Turn one change"' });
  await expect(undidOne).toBeVisible({ timeout: 5000 });
  await page.screenshot({ path: test.info().outputPath("history-cmd-z-undid.png") });

  // The toast's Undo takes that Undo turn back as one more turn.
  const undoBtn = undidOne.getByTestId("editor-toast-action");
  await expect(undoBtn).toHaveText("Undo");
  await undoBtn.click();
  await expect(page.getByTestId("history-entry")).toHaveCount(5, { timeout: 15_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(afterOne);
});

test("V3-10 MO-HI-9: a second ⌘Z pressed while the first undo runs queues behind it instead of being dropped", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  const original = readFileSync(join(app, REL), "utf8");
  await send(page, "Queue one change\n- color: var(--color-danger)");
  await send(page, "Queue two change\n- font-weight: 700");
  expect(readFileSync(join(app, REL), "utf8")).not.toBe(original);

  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-entry")).toHaveCount(2, { timeout: 10_000 });
  await page.getByTestId("history-entry").first().focus();
  // Two presses back to back: the second lands while the first Undo turn is still being written.
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");

  // Both run, one after the other: two Undo turns, and the file is back where it started.
  await expect(page.getByTestId("history-entry")).toHaveCount(4, { timeout: 20_000 });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(original);
  await expect(page.getByTestId("history-entry").filter({ hasText: "Undid" })).toHaveCount(2);
  await expect(page.getByTestId("editor-toast").filter({ hasText: 'Undid "Queue one change"' })).toBeVisible({ timeout: 5000 });
  // Nothing more is queued: the list stays at four.
  await page.waitForTimeout(500);
  await expect(page.getByTestId("history-entry")).toHaveCount(4);
});

test("T-HI-10: landed run See changes opens History on that turn and fits the changed frame in the canvas safe area", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "Camera fit change");
  const seeBtn = page.getByTestId("runs-stack").getByTestId("run-see-change");
  await seeBtn.click();

  const history = page.getByTestId("history");
  await expect(history).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId("history-entry").first()).toContainText("Camera fit change");

  await expect(async () => {
    const [fb, hb] = await Promise.all([page.locator('[data-testid="editor-frame"][data-frame="s1"]').boundingBox(), history.boundingBox()]);
    expect(fb && hb).toBeTruthy();
    expect(fb!.x).toBeGreaterThanOrEqual(48);
    expect(fb!.x + fb!.width).toBeLessThanOrEqual(hb!.x + 2);
  }).toPass({ timeout: 5000 });
});

/** Samples the s1 frame every frame for 2 s from now: whether it carried the MO-HI-8 pulse, and its animation's keyframes. */
function samplePulse(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ marked: boolean; frames: { opacity?: string; transform?: string }[]; props: string[] }>((resolve) => {
        let marked = false;
        let frames: { opacity?: string; transform?: string }[] = [];
        const props = new Set<string>();
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector<HTMLElement>('[data-testid="editor-frame"][data-frame="s1"]');
          if (el?.hasAttribute("data-changed-pulse")) marked = true;
          for (const a of document.getAnimations()) {
            if ((a as CSSAnimation).animationName !== "ed-changed-pulse") continue;
            const kfs = (a.effect as KeyframeEffect).getKeyframes();
            frames = kfs.map((k) => ({ opacity: k.opacity as string | undefined, transform: k.transform as string | undefined }));
            for (const k of kfs) for (const key of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(key)) props.add(key);
          }
          if (performance.now() - t0 > 2000) return resolve({ marked, frames, props: [...props] });
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

test.describe("MO-HI-8 (motion on): See changes pulses the changed frame's ring once", () => {
  test.use({ reducedMotion: "no-preference" });

  test("MO-HI-8: the Changed ring pulses scale 1 -> 1.02 -> 1, ring opacity .4 -> 1, transform and opacity only, then clears", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await send(page, "Pulse change", "/invoices");
    const sampling = samplePulse(page);
    await page.getByTestId("runs-stack").getByTestId("run-see-change").click();
    await expect(page.getByTestId("history")).toBeVisible({ timeout: 5000 });
    const got = await sampling;
    expect(got.marked).toBe(true);
    expect(got.props.sort()).toEqual(["opacity", "transform"]);
    expect(got.frames[0]).toMatchObject({ opacity: "0.4" });
    expect(got.frames.some((f) => /scale\(1\.02\)/.test(f.transform ?? ""))).toBe(true);
    expect(got.frames.some((f) => f.opacity === "1")).toBe(true);
    // Once: the mark clears when the pulse ends, and the other frame never pulsed.
    await expect(page.locator('[data-testid="editor-frame"][data-frame="s1"]')).not.toHaveAttribute("data-changed-pulse", "", { timeout: 3000 });
    await expect(page.locator("[data-changed-pulse]")).toHaveCount(0);
  });
});

test("MO-HI-8 (reduced motion): See changes opens History with no pulse", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await send(page, "Quiet change", "/invoices");
  const sampling = samplePulse(page);
  await page.getByTestId("runs-stack").getByTestId("run-see-change").click();
  await expect(page.getByTestId("history")).toBeVisible({ timeout: 5000 });
  const got = await sampling;
  expect(got.marked).toBe(false);
  expect(got.frames).toEqual([]);
});

test.describe("T-HI-11 (motion on): slot morph curves, compositor-only, and single scrub dot", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-HI-11: History open enters on glide with compositor props and uses one [data-glide=history-scrub] dot", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await send(page, "One turn\n- color: var(--color-danger)");
    await send(page, "Two turn\n- font-weight: 700");
    await send(page, "Three turn\n- letter-spacing: 0.04em");

    const sampling = page.evaluate(
      () =>
        new Promise<{ states: string[]; motions: string[]; props: string[] }>((resolve) => {
          const states: string[] = [];
          const motions: string[] = [];
          const props = new Set<string>();
          const t0 = performance.now();
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="editor-inspector"][data-slot="history"]');
            if (el) {
              if (el.dataset.state) states.push(el.dataset.state);
              if (el.dataset.motion) motions.push(el.dataset.motion);
              for (const a of el.getAnimations()) {
                const eff = a.effect as KeyframeEffect | null;
                if (!eff) continue;
                for (const kf of eff.getKeyframes()) {
                  for (const k of Object.keys(kf)) {
                    if (k !== "offset" && k !== "easing" && k !== "composite" && k !== "computedOffset") props.add(k);
                  }
                }
              }
            }
            if ((el?.dataset.state === "open" && states.includes("opening")) || performance.now() - t0 > 3000) {
              return resolve({ states, motions, props: [...props] });
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );

    await page.keyboard.press("Shift+H");
    const res = await sampling;
    expect(res.states).toContain("open");
    expect(res.motions).toContain("glide");
    for (const p of res.props) expect(["transform", "opacity", "clipPath", "clip-path"]).toContain(p);

    const scrub = page.locator('[data-glide="history-scrub"]');
    await expect(scrub).toHaveCount(1);
    const dotHandle = await scrub.elementHandle();
    const entries = page.getByTestId("history-entry");
    const count = await entries.count();
    for (let i = 0; i < count; i++) {
      await entries.nth(i).hover();
    }
    await expect(scrub).toHaveCount(1);
    const sameDot = await page.evaluate((d) => d === document.querySelector('[data-glide="history-scrub"]'), dotHandle);
    expect(sameDot).toBe(true);
  });
});

test.describe("MO-HI-9 (motion on): a new turn is born at the top and the cards below FLIP down", () => {
  test.use({ reducedMotion: "no-preference" });

  test("MO-HI-9: Restore adds a card that enters on soft while the older cards glide down on transform only", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await send(page, "Turn one change\n- color: var(--color-danger)");
    await send(page, "Turn two change\n- font-weight: 700");
    await page.keyboard.press("Shift+H");
    await expect(page.getByTestId("history-entry")).toHaveCount(2);
    await expect(page.getByTestId("history-entry").first()).not.toHaveAttribute("data-born", "");
    const ids = await page.getByTestId("history-entry").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.entry!));
    await page.getByTestId("history-entry").nth(1).click();

    // Sample every frame from the click until the new card has settled.
    const sampling = page.evaluate(
      (old) =>
        new Promise<{
          born: string[];
          motions: string[];
          states: string[];
          moved: string[];
          props: string[];
          tops: Record<string, number[]>;
          fromY: Record<string, number>;
        }>((resolve) => {
          const born = new Set<string>();
          const motions: string[] = [];
          const states: string[] = [];
          const moved = new Set<string>();
          const props = new Set<string>();
          const tops: Record<string, number[]> = {};
          // Where each older card's FLIP starts (its first keyframe's translateY): read off the animation itself, so a busy
          // machine that draws few frames of the glide still shows it started from the old spot (#1339).
          const fromY: Record<string, number> = {};
          const t0 = performance.now();
          const tick = () => {
            for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="history-entry"]'))) {
              const id = el.dataset.entry!;
              if (el.hasAttribute("data-born")) {
                born.add(id);
                if (el.dataset.motion) motions.push(el.dataset.motion);
                if (el.dataset.state) states.push(el.dataset.state);
              }
              if (old.includes(id)) (tops[id] ??= []).push(Math.round(el.getBoundingClientRect().top));
              for (const a of el.getAnimations()) {
                const eff = a.effect as KeyframeEffect | null;
                if (!eff || a instanceof CSSAnimation || a instanceof CSSTransition) continue;
                if (old.includes(id)) {
                  moved.add(id);
                  const m = /translate\([^,]+,\s*(-?[\d.]+)px\)/.exec(String(eff.getKeyframes()[0]?.transform ?? ""));
                  if (m && !(id in fromY)) fromY[id] = Number(m[1]);
                }
                for (const kf of eff.getKeyframes()) {
                  for (const k of Object.keys(kf)) if (!["offset", "easing", "composite", "computedOffset"].includes(k)) props.add(k);
                }
              }
            }
            const settled =
              born.size > 0 &&
              states.at(-1) === "open" &&
              [...moved].every((id) => {
                const el = document.querySelector<HTMLElement>(`[data-entry="${id}"]`);
                return !el?.getAnimations().some((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
              });
            if (settled || performance.now() - t0 > 8000) {
              return resolve({ born: [...born], motions, states, moved: [...moved], props: [...props], tops, fromY });
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      ids,
    );
    await page.getByTestId("history-revert-turn").click();
    const res = await sampling;

    await expect(page.getByTestId("history-entry")).toHaveCount(3);
    const first = page.getByTestId("history-entry").first();
    // The Restore card is the one born at the top, on liquid's soft spring.
    expect(res.born).toEqual([await first.getAttribute("data-entry")]);
    expect(res.motions).toContain("soft");
    expect(res.states).toContain("opening");
    await expect(first).toHaveAttribute("data-state", "open");
    // Both older cards glided down with a FLIP on transform only, never a jump: each starts from where it was drawn (a
    // translate up by the new card's height), and each frame's top is at or below the last.
    expect(res.moved.sort()).toEqual([...ids].sort());
    for (const p of res.props) expect(["transform", "opacity"]).toContain(p);
    for (const id of ids) {
      const t = res.tops[id]!;
      expect(t.length).toBeGreaterThan(3);
      for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThanOrEqual(t[i - 1]! - 1);
      expect(t.at(-1)! - t[0]!).toBeGreaterThan(20);
      expect(res.fromY[id]).toBeLessThan(-20);
    }
  });

  test("MO-HI-9 reduced motion: the list reflows at once and the new card only fades", async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page);
    await send(page, "Turn one change\n- color: var(--color-danger)");
    await send(page, "Turn two change\n- font-weight: 700");
    await page.keyboard.press("Shift+H");
    await expect(page.getByTestId("history-entry")).toHaveCount(2);
    await page.getByTestId("history-entry").nth(1).click();
    const flips = page.evaluate(
      () =>
        new Promise<{ motions: string[]; flips: number }>((resolve) => {
          const motions: string[] = [];
          let flips = 0;
          const t0 = performance.now();
          const tick = () => {
            for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="history-entry"]'))) {
              if (el.hasAttribute("data-born") && el.dataset.motion) motions.push(el.dataset.motion);
              flips += el.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length;
            }
            if (performance.now() - t0 > 2500) return resolve({ motions, flips });
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.getByTestId("history-revert-turn").click();
    const res = await flips;
    await expect(page.getByTestId("history-entry")).toHaveCount(3);
    expect(res.flips).toBe(0);
    expect(new Set(res.motions)).toEqual(new Set(["fade"]));
  });
});

for (const motion of ["reduce", "no-preference"] as const) {
  test(`MO-HI-9 (${motion}): a Restore from a card lower in a scrolled list brings the list to the top, so the new card is in view`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ reducedMotion: motion });
    await open(page);
    await send(page, "Scroll turn one\n- color: var(--color-danger)");
    await send(page, "Scroll turn two\n- font-weight: 700");
    await send(page, "Scroll turn three\n- letter-spacing: 1px");
    // A shorter window, so three turns overflow the timeline and the oldest card sits below the fold.
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.keyboard.press("Shift+H");
    await expect(page.getByTestId("history-entry")).toHaveCount(3);
    const list = page.getByTestId("history-entries");
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 40)).toBe(true);
    const oldest = page.getByTestId("history-entry").nth(2);
    await oldest.scrollIntoViewIfNeeded();
    await oldest.click();
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    // Keyboard only (AC6): the turn's actions are not focusable inside its listbox option (axe nested-interactive,
    // #1312), so the keyboard restores the way V3-10 draws it: the selected turn is viewed and the Viewing banner's
    // Restore to here is pressed with Enter.
    await oldest.focus();
    const restore = page.getByTestId("editor-banner").getByRole("button", { name: "Restore to here" });
    await restore.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("history-entry")).toHaveCount(4);
    const first = page.getByTestId("history-entry").first();
    await expect(first).toHaveAttribute("data-born", "");
    // The list glides back to the top and the Restore card is drawn inside it.
    await expect.poll(() => list.evaluate((el) => el.scrollTop), { timeout: 5000 }).toBe(0);
    await expect
      .poll(() =>
        first.evaluate((card) => {
          const box = card.closest('[data-testid="history-entries"]')!.getBoundingClientRect();
          const r = card.getBoundingClientRect();
          return r.top >= box.top - 1 && r.top < box.bottom;
        }),
      )
      .toBe(true);
    // Focus follows the list to the new card (never left on the Restore button now below the fold), and it is the
    // selected turn, so the arrows, Enter and Esc carry on from there.
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute("data-selected", "true");
    await expect(oldest.getByTestId("history-revert-turn")).not.toBeFocused();
    if (process.env.INSPA_POLISH_DIR) await page.screenshot({ path: join(process.env.INSPA_POLISH_DIR, `880-restore-focus-${motion}.png`) });
    await page.keyboard.press("ArrowDown");
    const second = page.getByTestId("history-entry").nth(1);
    await expect(second).toHaveAttribute("data-selected", "true");
    await expect(second).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(first).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("history-change-opened")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("history-change-opened")).toHaveCount(0);
    await expect(first).toBeFocused();

    // Undo by keyboard too: ⌘Z (Ctrl+Z here) from the oldest card in the scrolled list adds an Undo turn at the top;
    // the list goes back up to it and focus follows.
    const entries = page.getByTestId("history-entry");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(entries.nth(3)).toBeFocused();
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("Control+z");
    await expect(entries).toHaveCount(5, { timeout: 15_000 });
    const undid = entries.first();
    await expect(undid).toHaveAttribute("data-born", "");
    await expect(undid).toHaveAttribute("data-kind", "revert");
    await expect.poll(() => list.evaluate((el) => el.scrollTop), { timeout: 5000 }).toBe(0);
    await expect
      .poll(() =>
        undid.evaluate((card) => {
          const box = card.closest('[data-testid="history-entries"]')!.getBoundingClientRect();
          const r = card.getBoundingClientRect();
          return r.top >= box.top - 1 && r.top < box.bottom;
        }),
      )
      .toBe(true);
    await expect(undid).toBeFocused();
    await expect(undid).toHaveAttribute("data-selected", "true");
  });
}

test("T-HI-12: light and dark screenshots and axe audit across History open, viewing, and opened change", async ({ page }, info) => {
  test.setTimeout(180_000);
  const dir = process.env.INSPA_POLISH_DIR;
  await open(page);
  await send(page, "Visual turn one\n- color: var(--color-danger)");
  await send(page, "Visual turn two\n- font-weight: 700");

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((s) => {
      document.documentElement.dataset.theme = s;
    }, scheme);
    await page.keyboard.press("Shift+H");
    await expect(page.getByTestId("history")).toBeVisible({ timeout: 5000 });

    const shot1 = await page.screenshot({ path: dir ? join(dir, `v3-history-timeline-${scheme}.png`) : info.outputPath(`v3-history-timeline-${scheme}.png`) });
    expect(shot1.byteLength).toBeGreaterThan(1000);
    const axe1 = await new AxeBuilder({ page }).include('[data-testid="editor-inspector"]').analyze();
    expect(axe1.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

    await page.getByTestId("history-entry").nth(1).hover();
    await expect(page.getByTestId("history-viewing")).toBeVisible({ timeout: 5000 });
    const axe2 = await new AxeBuilder({ page }).include('[data-testid="editor-inspector"]').analyze();
    expect(axe2.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

    await page.getByTestId("history-entry").first().getByTestId("history-open-change").first().click();
    await expect(page.getByTestId("history-change-opened")).toBeVisible({ timeout: 5000 });
    const shot2 = await page.screenshot({ path: dir ? join(dir, `v3-history-change-${scheme}.png`) : info.outputPath(`v3-history-change-${scheme}.png`) });
    expect(shot2.byteLength).toBeGreaterThan(1000);
    const axe3 = await new AxeBuilder({ page }).include('[data-testid="editor-inspector"]').analyze();
    expect(axe3.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("history")).toHaveCount(0);
  }
});

// MO-HI-5 (V3-10 › Motion): when the distance changes ("1 turn" → "2 turns"), the Viewing banner's words crossfade on
// the 120 ms fade and its width morphs (FLIP) on glide; reduced motion keeps the crossfade and drops the morph.
async function watchBanner(page: Page) {
  await page.evaluate(() => {
    const seen = { out: [] as string[], scales: [] as number[], motions: [] as string[], props: [] as string[], longest: 0 };
    (window as unknown as { __mohi5: typeof seen }).__mohi5 = seen;
    const look = () => {
      const banner = document.querySelector<HTMLElement>('[data-testid="editor-banner"]');
      if (!banner) return;
      const out = banner.querySelector('[data-testid="history-viewing-out"]');
      if (out?.textContent && !seen.out.includes(out.textContent)) seen.out.push(out.textContent);
      const m = /scale\(([\d.e-]+)/.exec(banner.style.transform);
      if (m) seen.scales.push(Number(m[1]));
      if (banner.dataset.motion && !seen.motions.includes(banner.dataset.motion)) seen.motions.push(banner.dataset.motion);
      for (const el of Array.from(banner.querySelectorAll(".ed-banner-text *"))) {
        for (const a of el.getAnimations()) {
          const t = a.effect?.getTiming();
          seen.longest = Math.max(seen.longest, Number(t?.duration) || 0);
          for (const k of (a.effect as KeyframeEffect).getKeyframes())
            for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p) && !seen.props.includes(p)) seen.props.push(p);
        }
      }
    };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-state"] });
    const tick = () => {
      look();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function viewTwoAgo(page: Page) {
  await send(page, "Distance one\n- color: var(--color-danger)");
  await send(page, "Distance two\n- font-weight: 700");
  await send(page, "Distance three\n- letter-spacing: 1px");
  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(3, { timeout: 10_000 });
  // Click the cards rather than arrow: under load, focus moves on its own while the newest card is still being born.
  await list.getByTestId("history-entry").filter({ hasText: "Distance two" }).click();
  const banner = page.getByTestId("editor-banner");
  await expect(page.getByTestId("history-viewing")).toHaveText("Viewing 1 turn ago · read-only");
  await expect(banner).toHaveAttribute("data-state", "open", { timeout: 5000 });
  await watchBanner(page);
  await list.getByTestId("history-entry").filter({ hasText: "Distance one" }).click();
  await expect(page.getByTestId("history-viewing")).toHaveText("Viewing 2 turns ago · read-only");
  // The old words leave (animationend), the banner settles at rest: no transform left behind.
  await expect(page.getByTestId("history-viewing-out")).toHaveCount(0, { timeout: 2000 });
  await expect(banner).toHaveAttribute("data-state", "open", { timeout: 3000 });
  await expect.poll(() => banner.evaluate((el) => el.style.transform)).toBe("");
  return page.evaluate(
    () => (window as unknown as { __mohi5: { out: string[]; scales: number[]; motions: string[]; props: string[]; longest: number } }).__mohi5,
  );
}

test.describe("MO-HI-5 motion on", () => {
  test.use({ reducedMotion: "no-preference" });
  test("MO-HI-5: the Viewing banner's words crossfade and its width morphs on glide when the distance changes", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    const seen = await viewTwoAgo(page);
    expect(seen.out).toEqual(["Viewing 1 turn ago · read-only"]);
    expect(seen.props).toEqual(["opacity"]);
    expect(seen.longest).toBeLessThanOrEqual(120);
    expect(seen.motions).toContain("glide");
    // The banner was drawn narrower than its new width and grew into it (FLIP: scale < 1 toward 1).
    expect(seen.scales.some((s) => s < 0.999)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("mo-hi-5-banner.png") });
    // Back to now after the width morph: the banner exits toward its own origin, top centre, not the morph's 0 0.
    await page.evaluate(() => {
      const w = window as unknown as { __exitOrigin: string | null };
      w.__exitOrigin = null;
      new MutationObserver(() => {
        const b = document.querySelector<HTMLElement>('[data-testid="editor-banner-leaving"][data-kind="viewing"]');
        if (b && b.dataset.state === "closing" && w.__exitOrigin === null) w.__exitOrigin = b.style.transformOrigin;
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-state", "data-testid"] });
    });
    await page.getByTestId("history-back-to-now").click();
    await expect(page.getByTestId("history-viewing")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __exitOrigin: string | null }).__exitOrigin)).toBe("50% 0%");
  });
});

// MO-HI-5 (V3-10 › Motion): the Viewing banner enters from the top edge on glide: translateY -12 → 0, scale .96 → 1,
// opacity 0 → 1, origin top centre. Reduced motion: a fade, no transform. The pose is read the moment the banner is
// added (the layout effect has painted the from-pose, no frame has run yet).
async function viewingEnterPose(page: Page) {
  await send(page, "Pose one\n- color: var(--color-danger)");
  await send(page, "Pose two\n- font-weight: 700");
  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(2, { timeout: 10_000 });
  await page.evaluate(() => {
    const w = window as unknown as { __pose: { motion?: string; transform: string; origin: string; opacity: string; tys: number[] } | null };
    w.__pose = null;
    const obs = new MutationObserver(() => {
      const b = document.querySelector<HTMLElement>('[data-testid="editor-banner"][data-kind="viewing"]');
      if (!b) return;
      if (!w.__pose) w.__pose = { motion: b.dataset.motion, transform: b.style.transform, origin: b.style.transformOrigin, opacity: b.style.opacity, tys: [] };
      const m = /translate\(\s*-?[\d.e-]+px,\s*(-?[\d.e-]+)px/.exec(b.style.transform);
      if (m && b.dataset.state === "opening") w.__pose.tys.push(Number(m[1]));
    });
    obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-state"] });
  });
  await list.getByTestId("history-entry").filter({ hasText: "Pose one" }).click();
  const banner = page.getByTestId("editor-banner");
  await expect(page.getByTestId("history-viewing")).toHaveText("Viewing 1 turn ago · read-only");
  await expect(banner).toHaveAttribute("data-state", "open", { timeout: 5000 });
  await expect.poll(() => banner.evaluate((el) => el.style.transform)).toBe("");
  return page.evaluate(() => (window as unknown as { __pose: { motion?: string; transform: string; origin: string; opacity: string; tys: number[] } }).__pose);
}

test.describe("MO-HI-5 enter, motion on", () => {
  test.use({ reducedMotion: "no-preference" });
  test("MO-HI-5: the Viewing banner enters from the top edge on glide (y -12, scale .96, origin top centre)", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    const pose = await viewingEnterPose(page);
    expect(pose.motion).toBe("glide");
    expect(pose.origin).toBe("50% 0%");
    expect(Number(pose.opacity)).toBe(0);
    const ty = Number(/translate\(\s*-?[\d.e-]+px,\s*(-?[\d.e-]+)px/.exec(pose.transform)?.[1]);
    const sc = Number(/scale\(([\d.e-]+)/.exec(pose.transform)?.[1]);
    expect(ty).toBeCloseTo(-12, 1);
    expect(sc).toBeCloseTo(0.96, 2);
    // It comes down: never above where it started, and it reaches rest (glide may overshoot by under 3%).
    expect(pose.tys.every((y) => y >= -12.001 && y <= 0.4)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("mo-hi-5-enter.png") });
  });
});

test("MO-HI-5 enter, reduced motion: the Viewing banner fades in with no transform", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  const pose = await viewingEnterPose(page);
  expect(pose.motion).toBe("fade");
  expect(pose.transform).toBe("");
  expect(pose.tys).toEqual([]);
});

test("MO-HI-5 reduced motion: the words still crossfade on the fade, the width changes at once", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  const seen = await viewTwoAgo(page);
  expect(seen.out).toEqual(["Viewing 1 turn ago · read-only"]);
  expect(seen.props).toEqual(["opacity"]);
  expect(seen.longest).toBeLessThanOrEqual(120);
  expect(seen.scales.filter((s) => Math.abs(s - 1) > 0.001)).toEqual([]);
});

// #1312 (AU-11): History reads like a conversation a designer can follow.
test("AU-11 empty state: a fresh project's History says nothing has changed yet, with no list and a way in that counts no turns", async ({ page }) => {
  await open(page);
  const way = page.getByTestId("editor-steps");
  await expect(way).toHaveAttribute("aria-label", "History, no turns");
  await expect(way).toHaveAttribute("data-tip", "History");
  await expect(way).toHaveAttribute("data-tip-key", "⇧H");
  await page.keyboard.press("Shift+H");
  const history = page.getByTestId("history");
  await expect(history).toBeVisible({ timeout: 5000 });
  const empty = history.getByTestId("history-empty");
  await expect(empty).toBeVisible();
  await expect(empty.locator("b")).toHaveText("Nothing has changed yet");
  await expect(empty.locator("p")).toHaveText("Every prompt, direct edit and pick lands here as a turn. You can go back to any of them.");
  await expect(history.getByRole("listbox")).toHaveCount(0);
  await expect(history.getByTestId("history-turns-count")).toHaveCount(0);
  const axe = await new AxeBuilder({ page }).include('[data-testid="editor-inspector"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  // Polish evidence: the empty state in light and dark (board state 4 is drawn dark).
  const dir = process.env.INSPA_POLISH_DIR;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((s) => {
      document.documentElement.dataset.theme = s;
    }, scheme);
    await expect(empty).toBeVisible();
    if (dir) await page.screenshot({ path: join(dir, `au11-history-empty-${scheme}.png`) });
  }
});

test("AU-11 turn card: avatar on a tinted disc, relative time with the absolute on hover, the agent's name, the prompt once, a listbox of options", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await open(page);
  await send(page, "First table change\n- color: var(--color-danger)");
  await send(page, "Second table change\n- font-weight: 700");

  const way = page.getByTestId("editor-steps");
  await expect(way).toHaveAttribute("aria-label", /^History, 2 turns/);
  await expect(way).toHaveAttribute("data-tip", "History, 2 turns");
  await expect(way).toHaveAttribute("data-tip-key", "⇧H");

  await page.keyboard.press("Shift+H");
  const history = page.getByTestId("history");
  const list = history.getByRole("listbox", { name: "Turns" });
  await expect(list).toBeVisible({ timeout: 10_000 });
  const options = list.getByRole("option");
  await expect(options).toHaveCount(2, { timeout: 10_000 });
  await expect(list.getByTestId("history-entry")).toHaveCount(2);
  // Each option's name is its prompt; who and when describe it.
  const first = options.first();
  await expect(first).toHaveAccessibleName(/Second table change/);
  await expect(first).toHaveAccessibleDescription(/You · (just now|\d+ sec ago)/);
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "false");

  // A visible avatar: initials on a tinted disc, not a transparent box.
  const av = first.getByTestId("history-avatar");
  await expect(av).toBeVisible();
  const look = await av.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, fg: cs.color, text: el.textContent };
  });
  expect(look.bg).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(look.bg).not.toBe(look.fg);
  expect(look.text).toMatch(/^[A-Z]{1,2}$/);

  // Relative time, absolute on hover.
  const when = first.getByTestId("history-when");
  await expect(when).toHaveText(/just now|\d+ sec ago/);
  await expect(when).toHaveAttribute("title", /\d{4}, \d\d:\d\d$/);
  await expect(when).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);

  // The agent's product name (the fake adapter's display name here), never the model id "default".
  const meta = first.locator(".ed-turn-meta");
  await expect(meta).toContainText("Fake agent · 1 change");
  await expect(meta).not.toContainText("default");

  // The prompt shows once per card.
  const text = (await first.innerText()).split("Second table change").length - 1;
  expect(text).toBe(1);

  // "N changes not sent to dev" is in the sans UI face, not mono.
  const notSent = history.locator(".ed-hist-subtools .src");
  await expect(notSent).toHaveText(/changes? not sent to dev/);
  const font = await notSent.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(font.toLowerCase()).not.toMatch(/mono/);

  // Viewing the past: the banner is a status.
  await first.focus();
  await page.keyboard.press("ArrowDown");
  const banner = page.getByTestId("editor-banner");
  await expect(banner).toHaveAttribute("data-kind", "viewing", { timeout: 5000 });
  await expect(banner).toHaveAttribute("role", "status");
  await expect(page.getByRole("status").filter({ hasText: "Viewing 1 turn ago" })).toBeVisible();

  const axe = await new AxeBuilder({ page }).include('[data-testid="editor-inspector"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});
