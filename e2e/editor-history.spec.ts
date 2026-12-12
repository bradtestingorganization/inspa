// Playwright project `editor-history` (derived from this file, see e2e/projects.mjs): History and changes (#880; master
// doc › Canvas screens › C11 · A run lands, C11 · History and changes, C11 · One change opened; E12 SF-10, E07 SH-12)
// on a copy of Ledgerly with the fake agent:
//   1. A run lands: its landed line (V3-09) and its run card both offer See changes, the History button gets its blue dot,
//      and each way in opens the sheet on that turn.
//   2. The conversation: the prompt turn (prompt bubble, target chip, the agent's reply) and the direct edit as its own
//      entry, grouped by day; the filters and search narrow it.
//   3. Selecting a turn shows its changes; opening one shows before and after; Revert this change adds one entry.
//   4. A follow-up from the sheet lands as the next entry; a run is one turn (#879 runId); Compare with main (repo
//      files) and the Send to dev footer.
//   6. Keyboard only: ⇧H opens it, arrows move, ↵ opens a change, Esc goes back, then closes; focus returns to History.
//   7. One change opened: Side by side, Slider, and Code (repo files) views; the step's check findings sit under the added
//      line they flag.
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

/**
 * Waits for the page to settle before a screenshot: one frame, so whatever the last change started has started, then
 * until every finite animation has finished. Looping ones (the aura, spinners) never finish, so they are left out.
 */
async function settle(page: Page) {
  await page.evaluate(() => new Promise((ok) => requestAnimationFrame(ok)));
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity));
}

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await page.mouse.click(720, 450);
  // That click selects the frame and its inspector enters on the same sheet History uses; on a busy machine Shift+H can
  // land while it is still entering, and History would then open already opaque. Start from no inspector at all.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-inspector")).toHaveCount(0);
}

test("a run lands: its landed line, its run card and the History dot each open the sheet on that turn", async ({ page }, info) => {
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

  // 1. The run's landed line offers See changes (V3-09: it took the landed toast's place), and the History button has
  // its dot.
  const seeLine = page.getByTestId("runs-stack").getByTestId("run-see-change");
  await expect(seeLine).toHaveText("See changes", { timeout: 60_000 });
  await expect(history).toHaveAttribute("data-new", "", { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("landed-line.png") });
  await seeLine.click();
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const selected = sheet.locator('[data-testid="history-entry"][data-selected="true"]');
  await expect(selected).toHaveAttribute("data-kind", "prompt");
  await expect(selected).toContainText("make the empty title red");
  await expect(history).not.toHaveAttribute("data-new", "");
  await settle(page);
  await page.screenshot({ path: info.outputPath("history-sheet.png") });

  // Esc closes it, and focus goes back to the History button.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(history).toBeFocused();

  // The run's See changes opens it on the same turn. Its landed line leaves after 4 s (V3-09 MO-RN-12); then the run
  // is under Landed today in the expanded stack (⌘J). Pressed from the keyboard: a toast can sit over the stack for a
  // moment and take a mouse click.
  const press = async (testId: string) => {
    const el = page.getByTestId(testId).first();
    await el.focus();
    await page.keyboard.press("Enter");
  };
  await expect(page.getByTestId("runs-stack").locator('[data-status="landed"]')).toHaveCount(0, { timeout: 10_000 });
  await page.keyboard.press("ControlOrMeta+j");
  await press("runs-group-ended");
  await press("run-see-changes");
  await expect(sheet.locator('[data-testid="history-entry"][data-selected="true"]')).toContainText("make the empty title red");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // The History button opens it on the latest entry.
  await history.click();
  await expect(sheet.locator('[data-testid="history-entry"][data-selected="true"]')).toHaveAttribute("data-kind", "prompt");
  await page.keyboard.press("Escape");
});

test("the conversation: the turn and the direct edit by day; filters and search narrow it", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  await expect(sheet.getByTestId("history-here")).toHaveCount(1);
  // Under the newest entry the files are at (V3-10), here the landed turn.
  await expect(entries.first().getByTestId("history-here")).toHaveCount(1);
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
  await expect(sheet.getByTestId("history-empty")).toContainText("Nothing matches");
  await sheet.getByTestId("history-search").fill("");
  await expect(entries).toHaveCount(2);
});

test("keyboard only: ⇧H, arrows, ↵ opens a change, Esc back then closed, focus back on History", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("history-entry");
  await entries.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(entries.nth(1)).toHaveAttribute("data-selected", "true");
  await expect(entries.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(entries.first()).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("Enter");
  await expect(sheet.getByTestId("history-change-opened")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet.getByTestId("history-change-opened")).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("editor-steps")).toBeFocused();
});

test("selecting an earlier turn shows Viewing banner and cover read-only with Back to now; each turn has its avatar", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  // Every entry has its person's avatar (initials), before the name.
  await expect(entries.locator(".ed-turn-who .v-av")).toHaveCount(2);
  await expect(entries.first().locator(".ed-turn-who .v-av")).not.toHaveText("");

  // Selecting an earlier turn previews it while keeping History in the right slot.
  await entries.nth(1).click();
  await expect(sheet).toBeVisible();
  const banner = page.getByTestId("editor-banner");
  await expect(banner).toHaveAttribute("data-kind", "viewing");
  await expect(banner).toContainText("Viewing 1 turn ago");
  const cover = page.getByTestId("history-viewing-cover");
  await expect(cover).toHaveCount(1);
  await expect(cover).toHaveAttribute("data-view", /live|shot|none|missing/);
  await settle(page);
  await page.screenshot({ path: info.outputPath("viewing-banner.png") });

  await banner.getByTestId("history-back-to-now").click();
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  await expect(cover).toHaveCount(0);

  // From the keyboard: ↓ views the earlier turn; Esc ends viewing first, then Esc closes History back to History button.
  await entries.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("editor-banner")).toHaveAttribute("data-kind", "viewing");
  await expect(page.getByTestId("history-back-to-now")).toHaveAttribute("aria-keyshortcuts", "Escape");
  await expect(page.getByTestId("history-back-to-now")).toHaveAttribute("data-tip-key", "Esc");
  await page.getByTestId("history-back-to-now").hover();
  await expect(page.getByTestId("editor-tooltip")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: info.outputPath("viewing-back-to-now-tip.png") });
  await page.mouse.move(5, 400);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  await expect(cover).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("editor-steps")).toBeFocused();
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
  await expect(page.getByTestId("inspector-viewing")).toHaveCount(0);

  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  await entries.nth(1).click();
  await expect(page.getByTestId("editor-banner")).toHaveAttribute("data-kind", "viewing");
  const before = srcSnapshot();
  await settle(page);
  await page.screenshot({ path: info.outputPath("viewing-read-only.png") });

  // The canvas's direct-edit keys on the selection write nothing (Delete, ⌘D).
  await page.mouse.move(5, 400);
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+d");

  // The composer: it says why, keeps what you type, and ↵ doesn't send.
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveAttribute("placeholder", /Viewing .* · Back to now/);
  await input.click();
  await input.fill("make the pill rounder");
  await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("composer-hint")).toHaveText("Back to now to send");
  await settle(page);
  await page.screenshot({ path: info.outputPath("viewing-composer.png") });
  const edits: string[] = [];
  const onRequest = (r: { method(): string; url(): string }) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/edit") edits.push(r.url());
  };
  page.on("request", onRequest);
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("make the pill rounder");
  // A sent prompt adds its run line and posts /api/edit in the same task as the key (Composer's send, hostRuns' run).
  // A request from the page after the key, round-tripped, is behind anything that send would have started.
  await page.evaluate(() => fetch("/api/session").then((r) => r.text()));
  page.off("request", onRequest);
  expect(edits).toEqual([]);
  await expect(page.getByTestId("runs-stack").locator('[data-status="running"], [data-status="queued"]')).toHaveCount(0);
  expect(srcSnapshot()).toBe(before);

  // Back to now: the banner goes, the composer's writes come back, and the kept prompt can be sent.
  await page.getByTestId("history-back-to-now").click();
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  await expect(input).toHaveValue("make the pill rounder");
  await input.click();
  await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "false");
  await expect(page.getByTestId("composer-hint")).not.toHaveText("Back to now to send");
  await input.fill("");
  await expect(input).not.toHaveAttribute("placeholder", /Viewing/);
  await expect(entries).toHaveCount(2);
});

test("a turn's changes: open one for before and after, Revert this change adds one entry", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(2);
  await entries.first().click();
  await expect(entries.first().getByTestId("history-change")).toHaveCount(1);
  await expect(entries.first().getByTestId("history-file").first()).toContainText("StateMessage.tsx");
  await entries.first().getByTestId("history-open-change").click();
  const opened = sheet.getByTestId("history-change-opened");
  await expect(opened.getByTestId("history-before-after")).toBeVisible();
  await expect(opened.getByText("Before", { exact: true })).toBeVisible();
  await expect(opened.getByText("After", { exact: true })).toBeVisible();
  await settle(page);
  await page.screenshot({ path: info.outputPath("change-opened.png") });

  const changed = readFileSync(join(app, REL), "utf8");
  expect(changed).not.toBe(original);
  await opened.getByTestId("history-revert-change").click();
  await expect(entries).toHaveCount(3, { timeout: 20_000 });
  await expect(entries.first()).toHaveAttribute("data-kind", "revert");
  // The revert card names the turn it took back in the designer's words, never the daemon's step number (V3-10).
  await expect(entries.first()).toContainText(/Undid "/);
  await expect(entries.first()).not.toContainText(/Undid changes? \d/);
  await page.screenshot({ path: info.outputPath("revert-card.png") });
  await expect.poll(() => readFileSync(join(app, REL), "utf8"), { timeout: 10_000 }).toBe(original);
});

test("a follow-up from Ask about this change primes the composer and lands as the next entry", async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  const entries = sheet.getByTestId("history-entry");
  await expect(entries).toHaveCount(3);
  const turn = sheet.locator('[data-testid="history-entry"][data-kind="prompt"]').first();
  await turn.click();
  await turn.getByTestId("history-open-change").first().click();
  await sheet.getByTestId("history-ask").click();
  await expect(sheet).toHaveCount(0);

  const input = page.getByTestId("composer-input");
  await expect(input).toBeFocused();
  await expect(page.getByRole("region", { name: "Composer" })).toContainText("StateMessage");
  await input.fill("make the empty title bolder too\n- font-weight: 700");
  await settle(page);
  await page.screenshot({ path: info.outputPath("follow-up.png") });
  await input.press("Enter");

  // The run lands as the next entry, grouped as one turn.
  await expect(page.getByTestId("editor-steps")).toContainText("4", { timeout: 60_000 });
  await page.getByTestId("editor-steps").click();
  await expect(entries).toHaveCount(4, { timeout: 15_000 });
  const top = entries.first();
  await expect(top).toHaveAttribute("data-kind", "prompt");
  await expect(top).toContainText("make the empty title bolder too");
  await page.screenshot({ path: info.outputPath("follow-up-landed.png") });
});

test("a run is one turn with its changes count; hand off opens from the top rail", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  const entries = sheet.getByTestId("history-entry");
  // The follow-up's run is one entry: grouped by its run (#879), never one entry per step.
  await expect(entries).toHaveCount(4);
  const top = entries.first();
  await top.click();
  const steps = await top.getByTestId("history-change").count();
  expect(steps).toBeGreaterThanOrEqual(1);
  await expect(top.locator(".ed-turn-meta")).toContainText(steps === 1 ? "1 change" : `${steps} changes`);
  await page.keyboard.press("Escape");
  if ((await page.getByTestId("history").count()) > 0) await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.getByTestId("editor-handoff").click();
  await expect(page.getByTestId("sheet-send")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: info.outputPath("send-to-dev-footer.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sheet-send")).toHaveCount(0);
});

test("one change opened: Side by side, Code view, and interactive canvas compare slider", async ({ page }, info) => {
  test.setTimeout(60_000);
  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  // The follow-up's run (test 5): an agent turn on StateMessage, in a repo file.
  const turn = sheet.locator('[data-testid="history-entry"][data-kind="prompt"]').first();
  // Hovering an entry outlines the frames it changed (the Invoices screen); leaving it takes the outline away.
  const outlined = page.locator('[data-testid="editor-frame"][data-hist-hover]');
  await turn.hover();
  await expect(outlined).toHaveCount(1);
  await expect(outlined).toHaveAttribute("data-frame-name", "Invoices");
  await settle(page);
  await page.screenshot({ path: info.outputPath("entry-hover-outline.png") });
  await sheet.getByTestId("history-close").hover();
  await expect(outlined).toHaveCount(0);
  await turn.click();
  await turn.getByTestId("history-open-change").first().click();
  const opened = sheet.getByTestId("history-change-opened");
  const views = opened.getByTestId("history-views");
  await expect(views.getByRole("tab")).toHaveText(["Side by side", "Code"]);
  await expect(opened.getByTestId("history-view-side")).toHaveAttribute("aria-selected", "true");
  await expect(opened.getByTestId("history-before-after")).toBeVisible();
  await expect(page.getByTestId("compare-slider")).toBeVisible({ timeout: 10_000 });
  // Style (V3-10 One change: what changed in words, tokens by name, never raw CSS): the follow-up's
  // `font-weight: 700`, written as `fontWeight: "700"` in the style object, reads "Weight → 700".
  const style = opened.getByTestId("history-style");
  await expect(style).toBeVisible({ timeout: 10_000 });
  const weight = style.locator("li").filter({ hasText: /^Weight/ });
  await expect(weight).toHaveCount(1);
  await expect(weight.locator(".ed-hist-tok")).toHaveText(["700"]);
  await expect(weight.locator(".ed-hist-vh")).toHaveText("Weight to 700");
  expect(await style.innerText()).not.toMatch(/var\(|font-weight|fontWeight|style=|#[0-9a-f]{6}/i);
  await settle(page);
  await page.screenshot({ path: info.outputPath("change-slider.png") });

  // Code: what this one step changed (`/api/session/diff?step=n`), editor 1's diff viewer (#880): the file named with
  // its counts, old and new line numbers, added lines marked; Inline by default, Split puts old left and new right.
  await opened.getByTestId("history-view-code").click();
  const code = opened.getByTestId("history-code");
  await expect(code).toBeVisible({ timeout: 10_000 });
  await expect(code).toHaveAttribute("data-layout", "inline");
  const file = code.getByTestId("history-code-file").first();
  await expect(file).toHaveAttribute("data-file", /src\/components\/StateMessage/);
  await expect(file.locator(".ed-cd-stat")).toHaveText(/^\+[1-9]\d* −\d+$/);
  const added = file.locator('tr[data-kind="add"]').first();
  await expect(added).toBeVisible();
  // Inline: old number, new number, then the line with its + sign.
  await expect(added.locator("td")).toHaveCount(3);
  await expect(added.locator("td").nth(0)).toHaveText("");
  await expect(added.locator("td").nth(1)).toHaveText(/^\d+$/);
  await expect(added.locator(".ed-cd-sign")).toHaveText("+");
  await expect(code.getByTestId("history-code-inline")).toHaveAttribute("aria-pressed", "true");
  await settle(page);
  await page.screenshot({ path: info.outputPath("change-code.png") });
  // Split, from the keyboard: four cells a row, old on the left, new on the right; a changed row's right side is added.
  await code.getByTestId("history-code-split").focus();
  await page.keyboard.press("Enter");
  await expect(code).toHaveAttribute("data-layout", "split");
  await expect(code.getByTestId("history-code-split")).toHaveAttribute("aria-pressed", "true");
  const pair = file.locator('tr[data-kind="change"]').first();
  await expect(pair.locator("td")).toHaveCount(4);
  await expect(pair.locator("td.ed-cd-add")).toHaveCount(1);
  await expect(pair.locator("td").nth(3)).toHaveClass(/ed-cd-add/);
  await settle(page);
  await page.screenshot({ path: info.outputPath("change-code-split.png") });
  await code.getByTestId("history-code-inline").click();
  await expect(code).toHaveAttribute("data-layout", "inline");

  // Esc goes back one level, to the turn's changes; the sheet stays.
  await page.keyboard.press("Escape");
  await expect(opened).toHaveCount(0);
  await expect(page.getByTestId("compare-slider")).toHaveCount(0);
  await expect(sheet).toBeVisible();
});

// The step's check findings in Code (editor 1's DiffViewer #117, RN-11): the e2e daemon runs without the check pass
// (INSPA_CHECK_PASS), so each prompt step on StateMessage is given a check here (`GET /api/session`, protocol's StepCheck)
// whose findings point at that step's own first added line, at a line it didn't add, and at no file at all.
test("one change opened › Code: the check's findings sit under the added line they flag; the rest above the file", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const get = async (path: string) => {
    const res = await request.get(new URL(path, baseUrl).toString());
    expect(res.status(), path).toBe(200);
    return res;
  };
  const { session } = (await (await get("/api/session")).json()) as { session: { steps: Array<{ n: number; kind: string; files?: string[] }> } };
  const checks = new Map<number, unknown>();
  for (const step of session.steps.filter((x) => x.kind === "prompt" && (x.files ?? []).some((f) => f.endsWith("StateMessage.tsx")))) {
    const { diffs } = (await (await get(`/api/session/diff?step=${step.n}`)).json()) as { diffs: Array<{ file: string; diff?: string }> };
    // The new-file numbers of this step's added lines in StateMessage.tsx, read off its hunks (`GET /api/session/diff`).
    const added: number[] = [];
    let at = 0;
    for (const raw of (diffs.find((d) => d.file === REL)?.diff ?? "").split("\n")) {
      if (raw.startsWith("@@")) at = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0);
      else if (raw.startsWith("+") && !raw.startsWith("+++")) added.push(at++);
      else if (raw.startsWith(" ")) at++;
    }
    if (!added.length) continue;
    const other = Array.from({ length: 400 }, (_, i) => i + 1).find((l) => !added.includes(l))!;
    const findings = [
      {
        kind: "off-token",
        message: "#d92d20 is not a token; use --color-danger",
        file: REL,
        line: added[0],
        value: "#d92d20",
        suggestion: "--color-danger",
        blocking: true,
      },
      { kind: "critic", message: "Says “click here”", file: `./${REL}`, line: added[0], by: "copy", blocking: false },
      { kind: "off-token", message: "13px is not a token; use --text-sm", file: REL, line: other, value: "13px", blocking: false },
      { kind: "contrast", message: "Grey on white is 3.1:1", frame: "Invoices", blocking: false },
    ];
    const score = { tokens: 0, components: 0, raw: 1, share: 0 };
    checks.set(step.n, { retried: false, marked: true, result: { attempt: 1, passed: false, findings, rendered: false, score, durationMs: 12 } });
  }
  expect(checks.size, "a prompt step that added lines to StateMessage.tsx").toBeGreaterThan(0);
  await page.route(/\/api\/session$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { session?: { steps?: Array<{ n: number; check?: unknown }> } };
    for (const step of body.session?.steps ?? []) if (checks.has(step.n)) step.check = checks.get(step.n);
    await route.fulfill({ response: res, json: body });
  });

  await open(page);
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  const turn = sheet.locator('[data-testid="history-entry"][data-kind="prompt"]').first();
  await turn.click();
  await turn.getByTestId("history-open-change").first().click();
  const opened = sheet.getByTestId("history-change-opened");
  await opened.getByTestId("history-view-code").click();
  const code = opened.getByTestId("history-code");
  const file = code.locator(`[data-testid="history-code-file"][data-file="${REL}"]`);
  await expect(file).toBeVisible({ timeout: 10_000 });

  // Inline: one row of findings, right under the added line it flags (its new number), both findings in it, lined up
  // with the code (the two line-number cells stay empty).
  const row = file.getByTestId("history-code-findings");
  await expect(row).toHaveCount(1);
  await expect(row.locator("> td")).toHaveCount(2);
  await expect(row.locator("> td").first()).toHaveAttribute("colspan", "2");
  const notes = row.getByTestId("history-code-finding");
  await expect(notes).toHaveText(["#d92d20 is not a token; use --color-danger", "Says “click here” · copy"]);
  await expect(notes.first()).toHaveClass(/ed-cd-fi--block/);
  await expect(notes.nth(1)).not.toHaveClass(/ed-cd-fi--block/);
  // A long code line widens the table past its box; each finding still ends inside the box, wrapped, not cut off.
  const box = (await file.locator(".ed-cd-scroll").boundingBox())!;
  for (const n of await notes.all()) {
    const r = (await n.boundingBox())!;
    expect(r.x + r.width, "the finding ends inside the code box").toBeLessThanOrEqual(box.x + box.width + 0.5);
  }
  const line = await notes.first().getAttribute("data-line");
  const above = row.locator("xpath=preceding-sibling::tr[1]");
  await expect(above).toHaveAttribute("data-kind", "add");
  await expect(above.locator("td").nth(1)).toHaveText(line!);
  // The file's finding on a line the step didn't add sits above its lines, with the line named; one with no file isn't here.
  const unplaced = file.getByTestId("history-code-unplaced").getByTestId("history-code-finding");
  await expect(unplaced).toHaveCount(1);
  await expect(unplaced).toHaveText(/^Line \d+: 13px is not a token; use --text-sm$/);
  await expect(code).not.toContainText("Grey on white");
  await page.waitForTimeout(250);
  await page.screenshot({ path: info.outputPath("change-code-findings.png") });
  await opened.screenshot({ path: info.outputPath("change-code-findings-opened.png") });

  // Split: the row sits under the new (right) side, where the added line is; the old side's two cells stay empty.
  await code.getByTestId("history-code-split").click();
  await expect(code).toHaveAttribute("data-layout", "split");
  const splitRow = code.locator(`[data-testid="history-code-file"][data-file="${REL}"]`).getByTestId("history-code-findings");
  await expect(splitRow).toHaveCount(1);
  await expect(splitRow.locator("> td")).toHaveCount(2);
  await expect(splitRow.locator("> td").first()).toHaveAttribute("colspan", "2");
  await expect(splitRow.locator("> td").first()).toHaveText("");
  await expect(splitRow.locator("xpath=preceding-sibling::tr[1]").locator("td").nth(2)).toHaveText(line!);
  await page.waitForTimeout(250);
  await opened.screenshot({ path: info.outputPath("change-code-findings-split.png") });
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
  const sheet = page.getByTestId("history");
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
  await settle(page);
  await page.screenshot({ path: info.outputPath("change-element-shots.png") });
  // Canvas compare slider compares the same pair on the changed frame.
  await expect(page.getByTestId("compare-slider")).toBeVisible();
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
  const sheet = page.getByTestId("history");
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
  await expect(page.getByTestId("editor-make-real")).toHaveText("Make it real", { timeout: 15_000 });
  await page.keyboard.press("Shift+H");
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("history-entry");
  await expect(entries.first()).toBeVisible();
  const n = await entries.count();
  expect(n).toBeGreaterThan(1);
  // Every entry, its changes and each change opened: no files, no Code tab, no Compare with main.
  for (let i = 0; i < n; i++) {
    await entries.nth(i).click();
    await expect(sheet.getByTestId("history-file")).toHaveCount(0);
    expect(await sheet.innerText()).not.toMatch(FILE_PATH);
    expect(await sheet.innerText()).not.toMatch(GIT_WORDS);
    const opens = entries.nth(i).getByTestId("history-open-change");
    if ((await opens.count()) === 0) continue;
    await opens.first().click();
    const opened = sheet.getByTestId("history-change-opened");
    await expect(opened.getByTestId("history-views")).toHaveCount(0);
    await expect(opened.getByTestId("history-view-code")).toHaveCount(0);
    await expect(opened.getByTestId("history-file")).toHaveCount(0);
    // Style reads in words in a draft too, with no file names or CSS (when the change has a style to say).
    if (await opened.getByTestId("history-style").count()) expect(await opened.getByTestId("history-style").innerText()).not.toMatch(/var\(|[a-z]+-[a-z]+:/);
    expect(await sheet.innerText()).not.toMatch(FILE_PATH);
    expect(await sheet.innerText()).not.toMatch(GIT_WORDS);
    if (i === 0) {
      await settle(page);
      await page.screenshot({ path: info.outputPath("draft-change-opened.png") });
    }
    await opened.getByTestId("history-back").click();
  }
  await page.keyboard.press("Escape");
  if ((await page.getByTestId("history").count()) > 0) await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

type SheetFrame = { t: number; o: number; y: number; state: string | null; motion: string | null };

/**
 * Samples the History sheet's opacity and rise every frame from now until `until` holds ("settled": shown, opaque and
 * in place; "gone": unmounted), or 5 s. The sheet may not exist yet when it starts: a MutationObserver records its
 * first frame at mount (a microtask after commit, before paint), so a busy main thread cannot skip the enter pose, and
 * the rAF loop then follows it to rest.
 */
async function sampleSheet(page: Page, until: "settled" | "gone"): Promise<SheetFrame[]> {
  return page.evaluate(
    (until) =>
      new Promise<SheetFrame[]>((resolve) => {
        const out: SheetFrame[] = [];
        const t0 = performance.now();
        const selector = '[data-testid="editor-inspector"][data-slot="history"]';
        const read = (): SheetFrame | null => {
          const el = document.querySelector<HTMLElement>(selector);
          if (!el) return null;
          const cs = getComputedStyle(el);
          const m = cs.transform === "none" ? null : new DOMMatrixReadOnly(cs.transform);
          const x = m ? Math.abs(m.m41) + Math.abs(m.m42) + Math.abs(1 - m.m11) : 0;
          const f = {
            t: Math.round(performance.now() - t0),
            o: Number(cs.opacity),
            y: x,
            state: el.dataset.state ?? null,
            motion: el.dataset.motion ?? null,
          };
          out.push(f);
          return f;
        };
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve(out);
        };
        const tick = () => {
          if (done) return;
          const f = read();
          if (f ? until === "settled" && f.o === 1 && f.y === 0 && f.state === "open" : until === "gone" && out.length > 0) {
            finish();
            return;
          }
          if (performance.now() - t0 > 5000) {
            finish();
            return;
          }
          requestAnimationFrame(tick);
        };
        const obs = new MutationObserver(() => {
          if (!read()) return;
          obs.disconnect();
          requestAnimationFrame(tick);
        });
        obs.observe(document.body, { childList: true, subtree: true });
        // Already mounted (a reopen mid-exit, or a sheet closing): sample it now.
        if (read()) {
          obs.disconnect();
          requestAnimationFrame(tick);
        }
      }),
    until,
  );
}

test("motion: the sheet enters on liquid glide, leaves on the 120 ms fade, crossfades selection; reduced motion only fades", async ({ browser }, info) => {
  test.setTimeout(90_000);
  // Motion on (the config's contexts default to reduced motion), with a video for the polish evidence.
  const ctx = await browser.newContext({ reducedMotion: "no-preference", recordVideo: { dir: info.outputPath("video"), size: { width: 1440, height: 900 } } });
  const page = await ctx.newPage();
  await open(page);
  const sheet = page.locator('[data-testid="editor-inspector"][data-slot="history"]');

  // Open (V3-01 Motion, liquid.enter on glide): drawn first sliding in and not yet opaque, then settled open.
  const opening = sampleSheet(page, "settled");
  await page.keyboard.press("Shift+H");
  const inFrames = await opening;
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute("data-state", "open");
  expect(inFrames.some((f) => f.state === "opening")).toBe(true);
  for (const f of inFrames) expect(f.motion).toBe("glide");
  const first = inFrames[0]!;
  expect(first.o).toBeLessThan(1);
  expect(first.y).toBeGreaterThan(0);
  const last = inFrames[inFrames.length - 1]!;
  expect(last.o).toBe(1);
  expect(last.y).toBe(0);
  expect(inFrames.some((f) => f.o > 0 && f.o < 1)).toBe(true);

  // Close (liquid.exit): closing on the fade, then gone.
  const closing = sampleSheet(page, "gone");
  await page.keyboard.press("Escape");
  const outFrames = await closing;
  const leaving = outFrames.filter((f) => f.state === "closing" || f.state === "closed");
  expect(leaving.length).toBeGreaterThan(0);
  expect(leaving[0]!.motion).toBe("fade");
  await expect(sheet).toHaveCount(0);
  await ctx.close();

  // Reduced motion (V3-01 M8): no slide, only the 120 ms fade, and still open; gone after the fade.
  const still = await browser.newContext({ reducedMotion: "reduce" });
  const page2 = await still.newPage();
  await open(page2);
  const opening2 = sampleSheet(page2, "settled");
  await page2.keyboard.press("Shift+H");
  const frames2 = await opening2;
  const sheet2 = page2.locator('[data-testid="editor-inspector"][data-slot="history"]');
  await expect(sheet2).toBeVisible();
  expect(frames2.length).toBeGreaterThan(0);
  // Nothing slides: every frame sits in place, on the fade.
  for (const f of frames2) {
    expect(f.y).toBe(0);
    expect(f.motion).toBe("fade");
  }
  expect(frames2.at(-1)).toMatchObject({ o: 1, y: 0, state: "open" });
  await page2.keyboard.press("Escape");
  await expect(sheet2).toHaveCount(0, { timeout: 1000 });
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
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const turn = sheet.getByTestId("history-entry").filter({ hasText: prompt });
  await expect(turn).toHaveCount(1, { timeout: 10_000 });
  await expect(turn).toHaveAttribute("data-kind", "prompt");
  await expect(turn.getByTestId("history-skipped-pill")).toHaveText("1 skipped");
  await turn.click();
  await expect(turn).toHaveAttribute("data-selected", "true");
  const change = turn.getByTestId("history-skipped");
  await expect(change).toHaveCount(1);
  await expect(change).toContainText("Behaviour change · skipped");
  await expect(turn.getByTestId("history-change")).toHaveCount(0);
  // Nothing landed, so Restore to here is absent on this turn.
  await expect(turn.getByTestId("history-revert-turn")).toHaveCount(0);
  await settle(page);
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
