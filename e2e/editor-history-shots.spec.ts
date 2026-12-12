// Playwright project `editor-history-shots` (derived from this file, see e2e/projects.mjs): History reads one shots list
// (#1477; master doc › V3-10 History, E14 SY-6). Every change card on a turn shows its before and after, and each used to
// fetch and parse the whole `GET /api/session/shots` list for its own step, so opening a long History made one request
// per change (quadratic parse work, long main-thread tasks, T-MO-08). On its own demo copy and daemon, filled to
// HISTORY_TURNS turns through the edit API (as perf.spec.ts's long History is):
//   1. Opening a 170-turn History, and waiting for every turn to mount, issues exactly one /api/session/shots request.
//   2. Opening it again with no new step issues at most one (none while the list is fresh, one after that).
//   3. A new step: the next open asks again, once.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const HISTORY_TURNS = 170;
const FILE = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-history-shots-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const api = (path: string) => new URL(path, baseUrl).toString();

/** One fake-agent turn on the Customer header (each edit rewrites the tag's attributes, so find it by its text). */
async function edit(page: Page, i: number) {
  const line =
    readFileSync(join(app, FILE), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => /<th\b[^>]*>Customer<\/th>/.test(l)) + 1;
  expect(line, `the Customer header in ${FILE}`).toBeGreaterThan(0);
  const res = await page.request.post(api("/api/edit"), {
    headers: { origin: new URL(baseUrl).origin },
    data: { selection: { src: `${FILE}:${line}:11`, component: "InvoiceTable" }, prompt: `- gap: ${i + 1}px` },
  });
  expect(res.status(), await res.text()).toBe(200);
}

type Lists = { n: number; pending: number };

/** Requests for the shots list itself: not `/api/session/shots/warm` and not the pictures under `/api/session/shots/<id>/`.
 * `n` counts them; `pending` is how many are still in flight. */
function countShotsLists(page: Page): Lists {
  const seen = { n: 0, pending: 0 };
  const isList = (r: { url(): string }) => new URL(r.url()).pathname === "/api/session/shots";
  page.on("request", (r) => {
    if (!isList(r)) return;
    seen.n++;
    seen.pending++;
  });
  const done = (r: { url(): string }) => {
    if (isList(r)) seen.pending--;
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return seen;
}

/** Let any late card ask before counting, waiting on the requests themselves, not a fixed sleep (e2e/clock.ts: a
 * request lands in real time, so the page clock cannot stand in): no shots list in flight, and none new asked across
 * two animation frames (a card that asks from an effect after it mounts has asked by then). */
async function listsSettled(page: Page, lists: Lists) {
  await expect
    .poll(
      async () => {
        const before = lists.n;
        await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
        return lists.pending === 0 && lists.n === before;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
}

/** Shift+H, then wait for every turn to be mounted (they land over a few frames, #1178) and its cards to have asked. */
async function openHistory(page: Page, turns: number, read = turns) {
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-turns-count")).toContainText(`${turns} turns`, { timeout: 15_000 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="history-entry"]').length >= n, turns, { timeout: 15_000 });
  // Each turn's change card has drawn its before and after slot, and read its own step from the one list: with no
  // screenshot browser (the e2e default) each says why it has no pictures (`read` of them: a step that just landed may
  // not have its record yet, as an edit doesn't wait for its screenshots).
  await expect(page.locator('[data-testid^="history-shots-"]:not([data-testid="history-shots-why"])')).toHaveCount(turns, { timeout: 15_000 });
  await expect.poll(() => page.getByTestId("history-shots-why").count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(read);
}

async function closeHistory(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("history-turns-count")).toHaveCount(0);
}

test("a 170-turn History asks for the shots list once per open, and again only after a new step", async ({ page }) => {
  test.setTimeout(600_000);
  const stepsNow = async () =>
    ((await (await page.request.get(api("/api/session"))).json()) as { session: { steps: unknown[] } | null }).session?.steps.length ?? 0;
  // Step 0 is the session's start, not a turn.
  for (let have = Math.max(0, (await stepsNow()) - 1), i = 0; have < HISTORY_TURNS; have++, i++) await edit(page, i);

  await page.setViewportSize({ width: 1440, height: 900 });
  const lists = countShotsLists(page);
  await page.goto(api("/"));
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
  // Keys go to the canvas, not a field: one click on bare canvas left of the frame, below the rail.
  await page.mouse.click(150, 820);
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
  // Only History's own requests: the page's load (the Changed chip's shots) is not what this counts.
  await page.waitForLoadState("networkidle");
  lists.n = 0;

  await openHistory(page, HISTORY_TURNS);
  await listsSettled(page, lists);
  expect(lists.n, "one shots list for the whole History").toBe(1);

  // Closed and opened again with no new step: at most one more request (none while the open's list is under 5 s old,
  // SHOTS_FRESH_MS; one after that, for shots that landed late), never one per card.
  await closeHistory(page);
  lists.n = 0;
  await openHistory(page, HISTORY_TURNS);
  await listsSettled(page, lists);
  expect(lists.n, "opened again: at most the one list").toBeLessThanOrEqual(1);
  await closeHistory(page);

  // A new step: the next open asks again, once.
  await edit(page, HISTORY_TURNS);
  // The editor has read the new step (its key for the list changes with it) before History opens.
  await expect(page.getByTestId("editor-steps")).toHaveAttribute("aria-label", new RegExp(`\\b${HISTORY_TURNS + 1} steps`), { timeout: 15_000 });
  lists.n = 0;
  await openHistory(page, HISTORY_TURNS + 1, HISTORY_TURNS);
  await listsSettled(page, lists);
  expect(lists.n, "a new step asks again, once").toBe(1);
});
