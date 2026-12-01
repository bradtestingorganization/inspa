// Playwright project `editor-history` (derived from this file, see e2e/projects.mjs): History and changes (#880; master
// doc › Canvas screens › C11 · A run lands, C11 · History and changes, C11 · One change opened; E12 SF-10, E07 SH-12)
// on a copy of Ledgerly with the fake agent:
//   1. A run lands: the landed toast and the run card both offer See changes, the History button gets its blue dot,
//      and each way in opens the sheet on that turn.
//   2. The conversation: the prompt turn (prompt bubble, target chip, the agent's reply) and the direct edit as its own
//      entry, grouped by day; the filters and search narrow it.
//   3. Selecting a turn shows its changes; opening one shows before and after; Revert this change adds one entry.
//   4. A follow-up from the sheet lands as the next entry; a run is one turn (#879 runId); Compare with main (repo
//      files) and the Send to dev footer.
//   6. Keyboard only: ⇧H opens it, arrows move, ↵ opens a change, Esc goes back, then closes; focus returns to History.
//   7. One change opened: Side by side, Slider, and Code (repo files) views.
//   8. A draft file (no components): no file paths, no Code view, no Compare with main and no git words in the sheet.
//   9. Motion: the sheet rises 8 px and fades in 220 ms, leaves in 140 ms, selection crossfades; reduced motion is still.
//      A video of it goes to the test's output folder.
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};
const REL = "src/components/StateMessage.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let original = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-history-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  original = readFileSync(join(app, REL), "utf8");
  // A direct edit made outside the agent, recorded as one step (the MCP record_step path). The first call starts the
  // session from the files as they are (nothing to record yet); the second records the edit.
  const checkpoint = () =>
    request.post(new URL("/api/session/checkpoint", baseUrl).toString(), {
      headers: { origin: new URL(baseUrl).origin },
      data: { summary: "Letter spacing on the empty state's title" },
    });
  await checkpoint();
  writeFileSync(join(app, "src", "history-e2e.css"), ".state-message__title { letter-spacing: 0.01em; }\n");
  const res = await checkpoint();
  expect(res.status(), await res.text()).toBe(200);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await page.mouse.click(720, 450);
}

test("a run lands: toast, run card and the History dot each open the sheet on that turn", async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page);
  const history = page.getByTestId("editor-steps");
  await expect(history).not.toHaveAttribute("data-new", "");

  const line = original.split(/\r?\n/).findIndex((l) => l.includes('className="state-message__title"')) + 1;
  await page.evaluate(
    ({ src }) =>
      window.dispatchEvent(
        new CustomEvent("inspa:prompt", {
          detail: { prompt: "make the empty title red\n- color: var(--color-danger)", selection: { src, component: "StateMessage", tag: "p" } },
        }),
      ),
    { src: `${REL}:${line}:7` },
  );

  // 1. The landed toast offers See changes, and the History button has its dot.
  const toastAction = page.getByTestId("editor-toast-action");
  await expect(toastAction).toHaveText("See changes", { timeout: 60_000 });
  await expect(history).toHaveAttribute("data-new", "", { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("landed-toast.png") });
  await toastAction.click();
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  const selected = sheet.locator('[data-testid="history-entry"][aria-selected="true"]');
  await expect(selected).toHaveAttribute("data-kind", "prompt");
  await expect(selected).toContainText("make the empty title red");
  await expect(selected.locator(".i-chip")).toHaveText("◇ StateMessage");
  await expect(history).not.toHaveAttribute("data-new", "");
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath("history-sheet.png") });

  // Esc closes it, and focus goes back to the History button.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(history).toBeFocused();

  // The run card's See changes opens it on the same turn. Pressed from the keyboard: the welcome toast can sit over the
  // runs pill for a moment and take a mouse click.
  const press = async (testId: string) => {
    const el = page.getByTestId(testId).first();
    await el.focus();
    await page.keyboard.press("Enter");
  };
  await press("runs-pill");
  const seeChanges = page.getByTestId("run-see-changes").first();
  await expect(page.getByTestId("runs-group-ended").or(seeChanges).first()).toBeVisible();
  if (!(await seeChanges.isVisible())) await press("runs-group-ended");
  await press("run-see-changes");
  await expect(sheet.locator('[data-testid="history-entry"][aria-selected="true"]')).toContainText("make the empty title red");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // The History button opens it on the latest entry.
  await history.click();
  await expect(sheet.locator('[data-testid="history-entry"][aria-selected="true"]')).toHaveAttribute("data-kind", "prompt");
  await page.keyboard.press("Escape");
});

test("the conversation: the turn and the direct edit by day; filters and search narrow it", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  await expect(sheet.locator(".ed-hist-day").first()).toHaveText("Today");
  await expect(sheet.getByTestId("history-here")).toHaveCount(1);
  // Under the newest entry the files are at (C11), here the landed turn.
  await expect(sheet.locator(".ed-hist-slot").first().getByTestId("history-here")).toHaveCount(1);
  await expect(entries.nth(1)).toHaveAttribute("data-kind", "edit");
  await expect(entries.nth(1)).toContainText("Letter spacing");

  await sheet.getByTestId("history-filter-direct").click();
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toContainText("Letter spacing");
  await sheet.getByTestId("history-filter-agents").click();
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toHaveAttribute("data-kind", "prompt");
  await sheet.getByTestId("history-filter-all").click();
  await sheet.getByTestId("history-search").fill("letter");
  await expect(entries).toHaveCount(1);
  await sheet.getByTestId("history-search").fill("nothing like this");
  await expect(sheet.getByTestId("history-empty")).toHaveText("Nothing matches");
  await sheet.getByTestId("history-search").fill("");
  await expect(entries).toHaveCount(2);
});

test("keyboard only: ⇧H, arrows, ↵ opens a change, Esc back then closed, focus back on History", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("history-entry");
  await entries.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(entries.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(entries.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(entries.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(sheet.getByTestId("history-change-opened")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet.getByTestId("history-change-opened")).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("editor-steps")).toBeFocused();
});

test("a step's time shows the app as it was, read-only, with Viewing HH:MM and Back to now; each turn has its avatar", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  // Every entry has its person's avatar (initials), before the name.
  await expect(entries.locator(".ed-hist-who .v-av")).toHaveCount(2);
  await expect(entries.first().locator(".ed-hist-who .v-av")).not.toHaveText("");

  // The latest turn: no later step changed its screen, so the frame stays live under a read-only cover.
  const time = entries.first().getByTestId("history-view-at");
  const at = (await time.textContent())!.trim();
  expect(at).toMatch(/^\d\d:\d\d$/);
  // A 24 px hit target (docs/polish.md), and only the selected entry's time is in the Tab order (roving, like entries).
  expect((await time.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await expect(time).toHaveAttribute("tabindex", "0");
  await expect(entries.nth(1).getByTestId("history-view-at")).toHaveAttribute("tabindex", "-1");
  await time.click();
  await expect(sheet).toHaveCount(0);
  const banner = page.getByTestId("editor-banner");
  await expect(banner).toHaveAttribute("data-kind", "viewing");
  await expect(banner).toContainText(`Viewing ${at}`);
  const cover = page.getByTestId("history-viewing-cover");
  await expect(cover).toHaveCount(1);
  await expect(cover).toHaveAttribute("data-view", "live");
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("viewing-banner.png") });
  // Clicking a frame while viewing selects nothing in the app: the cover takes the pointer.
  await expect(cover).toHaveCSS("cursor", "not-allowed");

  await banner.getByTestId("history-back-to-now").click();
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  await expect(cover).toHaveCount(0);

  // The direct edit, before the turn changed the screen: its picture from then, or a plain line saying there is none,
  // never the app as it is now.
  await page.keyboard.press("Shift+H");
  await expect(entries).toHaveCount(2);
  // From the keyboard: ↵ on the time presses it (it doesn't open the entry's change).
  await entries.nth(1).getByTestId("history-view-at").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("history-sheet")).toHaveCount(0);
  await expect(page.getByTestId("editor-banner")).toHaveAttribute("data-kind", "viewing");
  await expect(cover).toHaveAttribute("data-view", /shot|none|missing/);
  await expect(cover.getByTestId("history-viewing-shot").or(cover.getByText(/No picture of this screen at|History doesn't keep pictures/))).toBeVisible({
    timeout: 15_000,
  });
  await page.screenshot({ path: info.outputPath("viewing-earlier.png") });
  // Esc is Back to now while the banner is the top layer (SF-6), and focus goes back to the History button.
  await expect(page.getByTestId("history-back-to-now")).toHaveAttribute("aria-keyshortcuts", "Escape");
  await expect(page.getByTestId("history-back-to-now")).toHaveAttribute("data-tip-key", "Esc");
  await page.getByTestId("history-back-to-now").hover();
  await page.waitForTimeout(700);
  await page.screenshot({ path: info.outputPath("viewing-back-to-now-tip.png") });
  await page.mouse.move(5, 400);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  await expect(cover).toHaveCount(0);
  await expect(page.getByTestId("editor-steps")).toBeFocused();

  // With the sheet open over a viewed step, Esc closes the sheet first; the next Esc is Back to now.
  await page.keyboard.press("Shift+H");
  await expect(entries).toHaveCount(2);
  await entries.first().getByTestId("history-view-at").click();
  await expect(page.getByTestId("editor-banner")).toHaveAttribute("data-kind", "viewing");
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("history-sheet")).toHaveCount(0);
  await expect(page.getByTestId("editor-banner")).toHaveAttribute("data-kind", "viewing");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
});

/** Every source file of the demo copy, to prove a step's viewing wrote nothing. */
function srcSnapshot(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(`${p}\n${readFileSync(p, "utf8")}`);
    }
  };
  walk(join(app, "src"));
  return out.join("\n");
}

/** Hovers the first `sel` of frame s1 until the overlay names it `name`, then clicks it. */
async function selectInFrame(page: Page, sel: string, name: string) {
  const frame = page.locator(`[data-frame="s1"] iframe.ed-app`);
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(sel).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await frame.evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(`[data-frame="s1"] iframe.ed-app`)
      .locator(sel)
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 12, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
}

test("viewing a step is read-only everywhere: the inspector says so and writes nothing, the canvas's edit keys do nothing, the composer holds its prompt; Back to now edits again", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  await open(page);
  // Something selected before viewing stays selected, so the inspector and the element bar are what could still write.
  await selectInFrame(page, ".invoice-table .pill", "StatusPill");
  const inspector = page.getByTestId("editor-inspector");
  await expect(inspector).toHaveAttribute("data-context", /element|instance|component/, { timeout: 15_000 });
  await expect(page.getByTestId("editor-elbar-delete")).toBeVisible();
  await expect(page.getByTestId("inspector-viewing")).toHaveCount(0);

  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  const time = entries.nth(1).getByTestId("history-view-at");
  const at = (await time.textContent())!.trim();
  await time.click();
  await expect(page.getByTestId("editor-banner")).toHaveAttribute("data-kind", "viewing");
  const before = srcSnapshot();

  // The inspector: one line says it's read-only, and the element's write buttons are gone.
  const note = page.getByTestId("inspector-viewing");
  await expect(note).toHaveText(`Viewing ${at} · read-only. Back to now to edit`);
  await expect(page.getByTestId("editor-elbar-delete")).toHaveCount(0);
  await expect(page.getByTestId("editor-elbar-duplicate")).toHaveCount(0);
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("viewing-read-only.png") });

  // The canvas's direct-edit keys on the selection write nothing (Delete, ⌘D).
  await page.mouse.move(5, 400);
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+d");

  // The composer: it says why, keeps what you type, and ↵ doesn't send.
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveAttribute("placeholder", `Viewing ${at} · Back to now to ask the agent`);
  await input.click();
  await input.fill("make the pill rounder");
  await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("composer-hint")).toHaveText("Back to now to send");
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("viewing-composer.png") });
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("make the pill rounder");
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("runs-pill")).toHaveCount(0);
  expect(srcSnapshot()).toBe(before);

  // Back to now: the note goes, the element bar's writes come back, and the kept prompt can be sent.
  await page.getByTestId("history-back-to-now").click();
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  await expect(note).toHaveCount(0);
  await expect(input).toHaveValue("make the pill rounder");
  await input.click();
  await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "false");
  await expect(page.getByTestId("composer-hint")).not.toHaveText("Back to now to send");
  await input.fill("");
  await expect(input).not.toHaveAttribute("placeholder", /Viewing/);
  await page.keyboard.press("Escape");
  await selectInFrame(page, ".invoice-table .pill", "StatusPill");
  await expect(page.getByTestId("editor-elbar-delete")).toBeVisible();
  // History still has its two entries: viewing added none.
  await page.keyboard.press("Shift+H");
  await expect(entries).toHaveCount(2);
});

test("a turn's changes: open one for before and after, Revert this change adds one entry", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  await entries.first().click();
  await expect(sheet.getByTestId("history-change")).toHaveCount(1);
  await expect(sheet.getByTestId("history-file").first()).toContainText("StateMessage.tsx");
  await sheet.getByTestId("history-open-change").click();
  const opened = sheet.getByTestId("history-change-opened");
  await expect(opened.getByTestId("history-before-after")).toBeVisible();
  await expect(opened.getByText("Before", { exact: true })).toBeVisible();
  await expect(opened.getByText("After", { exact: true })).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("change-opened.png") });

  const changed = readFileSync(join(app, REL), "utf8");
  expect(changed).not.toBe(original);
  await opened.getByTestId("history-revert-change").click();
  await expect(entries).toHaveCount(3, { timeout: 20_000 });
  await expect(entries.first()).toHaveAttribute("data-kind", "revert");
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(original);
});

test("a follow-up from the sheet sends with the turn's target and lands as the next entry", async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(3);
  const turn = sheet.locator('[data-testid="history-entry"][data-kind="prompt"]');
  await turn.click();
  const box = sheet.getByTestId("history-follow");
  await expect(box.locator(".i-chip")).toHaveText("◇ StateMessage");
  const input = box.getByTestId("history-follow-input");
  await expect(input).toHaveAttribute("placeholder", /^Follow up on make the empty title red/);
  await expect(box.getByTestId("history-follow-send")).toBeDisabled();

  // Typing a capital H in the box types it; ⇧H doesn't close the sheet. Esc clears the text first.
  await input.click();
  await page.keyboard.type("Hello");
  await expect(input).toHaveValue("Hello");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue("");
  await expect(sheet).toBeVisible();

  await input.fill("make the empty title bolder too\n- font-weight: 700");
  await page.waitForTimeout(150);
  await page.screenshot({ path: info.outputPath("follow-up.png") });
  await input.press("Enter");
  await expect(input).toHaveValue("");

  // The run lands as the next entry, on the same element, and is selected.
  await expect(entries).toHaveCount(4, { timeout: 60_000 });
  const top = entries.first();
  await expect(top).toHaveAttribute("data-kind", "prompt");
  await expect(top).toContainText("make the empty title bolder too");
  await expect(top.locator(".i-chip")).toHaveText("◇ StateMessage");
  await expect(top).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).not.toBe(original);
  // The landing is already here as the next entry: no landed toast over the box.
  await page.waitForTimeout(250);
  await expect(page.getByTestId("editor-toast-action")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("follow-up-landed.png") });
});

test("a run is one turn with its check; Compare with main and the Send to dev footer", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  const entries = sheet.getByTestId("history-entry");
  // The follow-up's run is one entry: grouped by its run (#879), never one entry per step.
  await expect(entries).toHaveCount(4);
  const top = entries.first();
  await top.click();
  const steps = await sheet.getByTestId("history-change").count();
  expect(steps).toBeGreaterThanOrEqual(1);
  await expect(top.locator(".ed-hist-pill").first()).toHaveText(steps === 1 ? "1 change" : `${steps} changes`);

  // Repo files: Compare with main is there. The footer sends the changes not sent to dev.
  // No git words unless I ship code is on: "with the original", as the Inspector says it.
  await expect(sheet.getByTestId("history-compare")).toHaveText("Compare with the original");
  const send = sheet.getByTestId("history-send-to-dev");
  await expect(send).toHaveText(/^Send to dev · [1-9]\d*$/);
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("send-to-dev-footer.png") });
  await send.click();
  await expect(page.getByTestId("handoff-sheet")).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("handoff-sheet")).toHaveCount(0);

  // Compare with main closes the sheet and puts the slider on the turn's screen.
  await page.keyboard.press("Shift+H");
  await entries.first().click();
  await sheet.getByTestId("history-compare").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("compare-slider")).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("compare-with-main.png") });
});

test("one change opened: Side by side, Slider and Code views", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  // The follow-up's run (test 5): an agent turn on StateMessage, in a repo file.
  const turn = sheet.locator('[data-testid="history-entry"][data-kind="prompt"]').first();
  // Hovering an entry outlines the frames it changed (the Invoices screen); leaving it takes the outline away.
  const outlined = page.locator('[data-testid="editor-frame"][data-hist-hover]');
  await turn.hover();
  await expect(outlined).toHaveCount(1);
  await expect(outlined).toHaveAttribute("data-frame-name", "Invoices");
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("entry-hover-outline.png") });
  await sheet.getByTestId("history-turn-title").hover();
  await expect(outlined).toHaveCount(0);
  await turn.click();
  await sheet.getByTestId("history-open-change").first().click();
  const opened = sheet.getByTestId("history-change-opened");
  const views = opened.getByTestId("history-views");
  await expect(views.getByRole("tab")).toHaveText(["Side by side", "Slider", "Code"]);
  await expect(opened.getByTestId("history-view-side")).toHaveAttribute("aria-selected", "true");
  await expect(opened.getByTestId("history-before-after")).toBeVisible();

  await opened.getByTestId("history-view-slider").click();
  await expect(opened.getByTestId("history-view-slider")).toHaveAttribute("aria-selected", "true");
  await expect(opened.getByTestId("history-slider")).toBeVisible();
  await expect(opened.getByTestId("history-before-after")).toHaveCount(0);
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("change-slider.png") });

  // Code: what this one step changed (`/api/session/diff?step=n`), the file named and its added lines marked.
  await opened.getByTestId("history-view-code").click();
  const code = opened.getByTestId("history-code");
  await expect(code).toBeVisible({ timeout: 10_000 });
  await expect(code).toContainText("# src/components/StateMessage");
  await expect(code.locator("span.a").first()).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("change-code.png") });

  // Esc goes back one level, to the turn's changes; the sheet stays.
  await page.keyboard.press("Escape");
  await expect(opened).toHaveCount(0);
  await expect(sheet).toBeVisible();
});

// The e2e runs without a screenshot browser, so the daemon's shots are stood in for here (`GET /api/session/shots`,
// core's session/shots.ts shape): pending first, then a screen and an element close-up on each side.
const SHOT_SVG = (fill: string, label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="${fill}"/><text x="16" y="64" font-size="20" font-family="sans-serif">${label}</text></svg>`;

test("before and after: a skeleton while the after picture is taken, then the element close-ups and what they were shot in", async ({ page }, info) => {
  test.setTimeout(60_000);
  // The after picture is "taken" when the test says so, so the sheet must ask again on its own to show it.
  let ready = false;
  await page.route("**/__e2e-shot/**", (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const [side, of] = name.replace(".svg", "").split("-");
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: SHOT_SVG(side === "before" ? "#eef" : "#efe", `${side} ${of}`) });
  });
  await page.route("**/api/session/shots**", (route) => {
    const steps = Array.from({ length: 40 }, (_, i) => ({
      n: i + 1,
      before: { page: "/__e2e-shot/before-page.svg", element: "/__e2e-shot/before-element.svg" },
      ...(ready ? { after: { page: "/__e2e-shot/after-page.svg", element: "/__e2e-shot/after-element.svg" } } : { pending: true }),
      conditions: { width: 1280, height: 800, theme: "dark", route: "/invoices" },
    }));
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session: "s", cur: 40, steps, compare: {} }) });
  });
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  await sheet.locator('[data-testid="history-entry"][data-kind="prompt"]').first().click();
  await sheet.getByTestId("history-open-change").first().click();
  const opened = sheet.getByTestId("history-change-opened");
  const ba = opened.getByTestId("history-before-after");
  // The after picture is still being taken: its slot breathes, and the before close-up already shows.
  await expect(ba.locator('[data-testid^="history-shot-pending-"]')).toBeVisible();
  await expect(ba.locator("img")).toHaveCount(1);
  await expect(ba.locator("img").first()).toHaveAttribute("src", /before-element\.svg$/);
  await page.screenshot({ path: info.outputPath("change-shot-pending.png") });
  ready = true;
  // The sheet asks again (every 1.5 s): the element close-ups on both sides (editor 1's ChangeShots, #1369), and what
  // both were shot in, by frame name.
  await expect(ba.locator('[data-testid^="history-shot-pending-"]')).toHaveCount(0, { timeout: 5_000 });
  await expect(ba).toHaveAttribute("data-of", "element");
  await expect(ba.locator("img")).toHaveCount(2);
  await expect(ba.locator("img").first()).toHaveAttribute("src", /before-element\.svg$/);
  await expect(ba.locator("img").nth(1)).toHaveAttribute("src", /after-element\.svg$/);
  await expect(opened.getByTestId("history-shot-in")).toHaveText("Shot at 1280 × 800 · dark theme · Invoices");
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("change-element-shots.png") });
  // The Slider compares the same pair.
  await opened.getByTestId("history-view-slider").click();
  const slider = opened.getByTestId("history-slider");
  await expect(slider.locator("img").first()).toHaveAttribute("src", /before-element\.svg$/);
  await expect(slider.locator("img").nth(1)).toHaveAttribute("src", /after-element\.svg$/);
  await page.keyboard.press("Escape");
  await expect(opened).toHaveCount(0);
});

test("before and after with no screenshot browser: the opened change says why, with the fix", async ({ page }) => {
  test.setTimeout(60_000);
  const fix = "Install Microsoft Edge or Google Chrome.";
  await page.route("**/api/session/shots**", (route) => {
    const steps = Array.from({ length: 40 }, (_, i) => ({
      n: i + 1,
      before: { skipped: "no screenshot browser (offline)" },
      after: { skipped: "no screenshot browser (offline)" },
    }));
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session: "s", cur: 40, steps, compare: {}, fix }) });
  });
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  await sheet.locator('[data-testid="history-entry"][data-kind="prompt"]').first().click();
  await sheet.getByTestId("history-open-change").first().click();
  const opened = sheet.getByTestId("history-change-opened");
  await expect(opened.getByTestId("history-shots-why")).toHaveText(`No before and after: no screenshot browser (offline). ${fix}`);
  await expect(opened.getByTestId("history-shot-in")).toHaveCount(0);
});

// What a draft never shows (Decisions › Files, not modes; Terms › Words the app doesn't use).
const FILE_PATH = /[\w-]+\.(tsx?|jsx?|css|html?|json)\b|\bsrc\//;
const GIT_WORDS = /\b(PRs?|branch(es)?|commits?|pull|push|merge|rebase|diffs?|main)\b/i;

test("a draft file: no file paths, no Code view and no git words anywhere in the sheet", async ({ page }, info) => {
  test.setTimeout(60_000);
  // A draft file: no repo linked (depth follows the file), as in editor-draft-share.spec.ts.
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: false }) }),
  );
  await open(page);
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the editor shows a draft.
  await expect(page.getByTestId("editor-handoff")).toHaveText("Make it real", { timeout: 15_000 });
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("history-entry");
  await expect(entries.first()).toBeVisible();
  const n = await entries.count();
  expect(n).toBeGreaterThan(1);
  // Every entry, its changes and each change opened: no files, no Code tab, no Compare with main.
  for (let i = 0; i < n; i++) {
    await entries.nth(i).click();
    await expect(sheet.getByTestId("history-compare")).toHaveCount(0);
    await expect(sheet.getByTestId("history-file")).toHaveCount(0);
    expect(await sheet.innerText()).not.toMatch(FILE_PATH);
    expect(await sheet.innerText()).not.toMatch(GIT_WORDS);
    const opens = sheet.getByTestId("history-open-change");
    if ((await opens.count()) === 0) continue;
    await opens.first().click();
    const opened = sheet.getByTestId("history-change-opened");
    await expect(opened.getByTestId("history-views").getByRole("tab")).toHaveText(["Side by side", "Slider"]);
    await expect(opened.getByTestId("history-view-code")).toHaveCount(0);
    await expect(opened.getByTestId("history-file")).toHaveCount(0);
    expect(await sheet.innerText()).not.toMatch(FILE_PATH);
    expect(await sheet.innerText()).not.toMatch(GIT_WORDS);
    if (i === 0) {
      await page.waitForTimeout(250);
      await page.screenshot({ path: info.outputPath("draft-change-opened.png") });
    }
    await opened.getByTestId("history-back").click();
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

type SheetFrame = { t: number; o: number; y: number; ending: boolean; dur: string };

/**
 * Samples the History sheet's opacity and rise every frame from now until `until` holds ("settled": shown, opaque and
 * in place; "gone": unmounted), or 5 s. The sheet may not exist yet when it starts.
 */
async function sampleSheet(page: Page, until: "settled" | "gone"): Promise<SheetFrame[]> {
  return page.evaluate(
    (until) =>
      new Promise<SheetFrame[]>((resolve) => {
        const out: SheetFrame[] = [];
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector<HTMLElement>('[data-testid="history-sheet"]');
          let done: boolean;
          if (el) {
            const cs = getComputedStyle(el);
            const y = cs.transform === "none" ? 0 : new DOMMatrixReadOnly(cs.transform).m42;
            const f = {
              t: Math.round(performance.now() - t0),
              o: Number(cs.opacity),
              y,
              ending: el.hasAttribute("data-ending-style"),
              dur: cs.transitionDuration,
            };
            out.push(f);
            done = until === "settled" && f.o === 1 && f.y === 0 && !el.hasAttribute("data-starting-style");
          } else done = until === "gone" && out.length > 0;
          if (done || performance.now() - t0 > 5000) resolve(out);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    until,
  );
}

test("motion: the sheet rises 8 px and fades in 220 ms, closes in 140 ms, crossfades selection; reduced motion is still", async ({ browser }, info) => {
  test.setTimeout(90_000);
  // Motion on (the config's contexts default to reduced motion), with a video for the polish evidence.
  const ctx = await browser.newContext({ reducedMotion: "no-preference", recordVideo: { dir: info.outputPath("video"), size: { width: 1440, height: 900 } } });
  const page = await ctx.newPage();
  await open(page);
  const sheet = page.getByTestId("history-sheet");

  // Open: a 220 ms transition, drawn first up to 8 px low and not yet opaque, then settled.
  const opening = sampleSheet(page, "settled");
  await page.keyboard.press("Shift+H");
  const inFrames = await opening;
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => getComputedStyle(el).transitionDuration)).toContain("0.22s");
  const first = inFrames[0]!;
  expect(first.o).toBeLessThan(1);
  expect(first.y).toBeGreaterThan(0);
  expect(first.y).toBeLessThanOrEqual(8);
  const last = inFrames[inFrames.length - 1]!;
  expect(last.o).toBe(1);
  expect(last.y).toBe(0);
  // Timing is read from the computed transition, not the wall clock: headless frames under a video are uneven.
  expect(inFrames.some((f) => f.o > 0 && f.o < 1)).toBe(true);

  // Selection crossfades: the changes column fades in on its own (--dur-2).
  const entries = sheet.getByTestId("history-entry");
  await expect(entries.first()).toBeVisible();
  await entries.last().click();
  const det = await sheet.locator(".ed-hist-det").evaluate((el) => [getComputedStyle(el).animationName, getComputedStyle(el).animationDuration]);
  expect(det).toEqual(["ed-hist-in", "0.14s"]);
  await page.waitForTimeout(300);

  // Close: the leaving pose for 140 ms, then gone.
  const closing = sampleSheet(page, "gone");
  await page.keyboard.press("Escape");
  const outFrames = await closing;
  const leaving = outFrames.filter((f) => f.ending);
  expect(leaving.length).toBeGreaterThan(0);
  expect(leaving[0]!.dur).toContain("0.14s");
  expect(leaving[0]!.dur).not.toContain("0.22s");
  await expect(sheet).toHaveCount(0);
  await ctx.close();

  // Reduced motion: shown at once without the rise, no crossfade, gone at once.
  const still = await browser.newContext({ reducedMotion: "reduce" });
  const page2 = await still.newPage();
  await open(page2);
  const opening2 = sampleSheet(page2, "settled");
  await page2.keyboard.press("Shift+H");
  const frames2 = await opening2;
  const sheet2 = page2.getByTestId("history-sheet");
  await expect(sheet2).toBeVisible();
  expect(frames2.length).toBeGreaterThan(0);
  // No in-between frame: at most the one mounting frame in the hidden pose, then shown.
  expect(frames2.some((f) => f.o > 0 && f.o < 1)).toBe(false);
  expect(frames2.at(-1)).toMatchObject({ o: 1, y: 0 });
  expect(
    await sheet2.evaluate((el) =>
      getComputedStyle(el)
        .transitionDuration.split(", ")
        .every((d) => d === "0s"),
    ),
  ).toBe(true);
  expect(await sheet2.locator(".ed-hist-det").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  await page2.keyboard.press("Escape");
  await expect(sheet2).toHaveCount(0, { timeout: 100 });
  await still.close();
});

// 10. A behaviour change you skipped (#879): Visual only holds `fake:sort`, Skip drops it. It made no step, so it comes
//     from `GET /api/session/history`: its turn shows "1 skipped", its change reads "not made" with Run it now, and
//     Run it now starts it again as a new run on the same element (held again, as Visual only is still on).
test("a skipped behaviour change: its turn shows 1 skipped, the change reads not made, Run it now starts it again", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const headers = { origin: new URL(baseUrl).origin };
  const url = (p: string) => new URL(p, baseUrl).toString();
  const held = async () => ((await (await request.get(url("/api/runs/held"), { headers })).json()) as { runs: Array<{ id: string }> }).runs;
  const line = original.split(/\r?\n/).findIndex((l) => l.includes('className="state-message__title"')) + 1;
  const prompt = "Sort the empty states first fake:sort";
  const res = await request.post(url("/api/edit"), {
    headers,
    data: { prompt, selection: { src: `${REL}:${line}:7`, component: "StateMessage", tag: "p" }, route: "/invoices" },
    timeout: 120_000,
  });
  expect(res.status(), await res.text()).toBe(200);
  const id = ((await res.json()) as { needsApproval?: { id: string } }).needsApproval?.id;
  expect(id, "Visual only holds the sort for approval").toBeTruthy();
  const skip = await request.post(url("/api/runs/reject"), { headers, data: { id } });
  expect(skip.status(), await skip.text()).toBe(200);
  expect(await held()).toEqual([]);

  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  const turn = sheet.getByTestId("history-entry").filter({ hasText: prompt });
  await expect(turn).toHaveCount(1, { timeout: 10_000 });
  await expect(turn).toHaveAttribute("data-kind", "prompt");
  await expect(turn.getByTestId("history-skipped-pill")).toHaveText("1 skipped");
  await turn.click();
  await expect(turn).toHaveAttribute("aria-selected", "true");
  const change = sheet.getByTestId("history-skipped");
  await expect(change).toHaveCount(1);
  await expect(change).toContainText("Not made");
  await expect(change).toContainText("Behaviour change");
  await expect(change).toContainText(/skipped at \d\d:\d\d/);
  await expect(sheet.getByTestId("history-change")).toHaveCount(0);
  // Nothing landed, so there is nothing to revert in this turn.
  await expect(sheet.getByTestId("history-revert-turn")).toBeDisabled();
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("skipped-change.png") });

  // Run it now: a new run with the same prompt and element, held for approval again.
  const runNow = change.getByTestId("history-run-now");
  await expect(runNow).toHaveText("Run it now");
  await runNow.click();
  await expect.poll(async () => (await held()).length, { timeout: 60_000 }).toBe(1);
  expect(readFileSync(join(app, REL), "utf8")).not.toContain("fakeOverdueFirst");
  await expect(runNow).toHaveText("Run it now", { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("skipped-run-again.png") });
  // The same prompt, on the same element's file. Then leave nothing held behind.
  const again = (await held())[0]! as { id: string; prompt?: string; files?: string[] };
  expect(again.prompt).toContain(prompt);
  expect(again.files).toContain(REL);
  await request.post(url("/api/runs/reject"), { headers, data: { id: again.id } });
});
