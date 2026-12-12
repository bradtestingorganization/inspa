// Playwright project `explore-throw-away` (derived from this file, see e2e/projects.mjs): explore drafts are free to
// throw away (#1257; master doc › PF-Explore FR-19 "free to throw away", PM-Specs-DX › DX-6), in the new editor over
// the real daemon's explore-draft routes on a demo copy, INSPA_AGENT=fake:
//   1. Make this ×3 (plans-a, plans-b, plans-c) → the frame menu's Throw away on C: the frame leaves the canvas, the
//      explore ref's tree no longer holds C, and `git status`, HEAD and every branch are as they were.
//   2. The toast's Undo (it stays 10 s) brings C back with the same id and content. The 10 s are page time on
//      Playwright's fake clock: Undo still works 8.5 s on, and the set's toast in 3 is gone 10 s on, without the wait.
//   3. Pick B with reasons, then Throw away the set from B's frame menu: every take goes in one change, and Decisions
//      still finds the pick with its reasons, the losers marked thrown away.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const take = (letter: string) => ({
  name: `plans-${letter}`,
  parent: { route: "/invoices" },
  intent: { asked: `Plan picker (take ${letter.toUpperCase()})` },
  files: { "A.tsx": `export default function Plans() { return <main data-take="${letter}">Plans ${letter}</main>; }\n` },
});

const api = (request: APIRequestContext, method: "get" | "post", p: string, data?: unknown) =>
  request[method](new URL(p, baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin }, ...(data ? { data } : {}) });

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-throw-away-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  for (const l of ["a", "b", "c"]) {
    const res = await api(request, "post", "/api/explore-drafts", take(l));
    expect(res.status(), await res.text()).toBe(200);
  }
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="explore:${id}"]`);
const menu = (page: Page) => page.getByTestId("editor-frame-menu");
const toast = (page: Page) => page.getByTestId("editor-toast");
const exploreRef = () => git(app, "for-each-ref", "--format=%(refname)", "refs/inspa/explore");
const exploreTree = () => git(app, "ls-tree", "--name-only", exploreRef()).split("\n");
const untouched = () => ({ status: git(app, "status", "--porcelain"), head: git(app, "rev-parse", "HEAD"), branches: git(app, "for-each-ref", "refs/heads") });

/** One MessageChannel round trip (not a timer, so the fake clock doesn't hold it): React renders what a timer did. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
      }),
  );

/**
 * When (page clock, which the toast timer counts in) a toast with `text` mounts. Call it before the action that makes
 * the toast and await it after: a MutationObserver sees the mount at once, where polling a locator can see it a second
 * late on a loaded runner, and that second would come out of the toast's 10 s.
 */
const toastShownAt = (page: Page, text: string) =>
  page.evaluate(
    (text) =>
      new Promise<number>((resolve) => {
        const there = () => Array.from(document.querySelectorAll('[data-testid="editor-toast"]')).some((el) => el.textContent?.includes(text));
        const mo = new MutationObserver(() => {
          if (!there()) return;
          mo.disconnect();
          resolve(Date.now());
        });
        mo.observe(document.body, { childList: true, subtree: true, characterData: true });
      }),
    text,
  );

/**
 * Moves the pointer off the toasts (hovering them pauses their timer), jumps the page clock to `ms` after `since` (a
 * `toastShownAt`), firing every timer due on the way without waiting it out, and holds it there until `page.clock.resume()`.
 * Counting from `since` keeps the real time the spec spent meanwhile (a screenshot, git calls) inside the budget, and
 * holding keeps the real time Playwright spends acting next (finding and clicking Undo) out of it.
 */
async function jumpTo(page: Page, since: number, ms: number) {
  await page.mouse.move(5, 450);
  await page.clock.pauseAt(since + ms);
  await settle(page);
}

async function open(page: Page, id: string) {
  // The fake clock goes in before the page loads, so the toast's timer runs on it (time flows normally until jumpTo).
  await page.clock.install();
  // No welcome toast: on the fast-forwarded clock it would be leaving just as the spec reaches for Undo.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, id)).toHaveCount(1, { timeout: 30_000 });
}

/** Select the frame and zoom to it (⇧2) so its header is wide enough to take the menu, then right-click it. */
async function openMenu(page: Page, id: string) {
  // The canvas opens on the first screen, so the takes below it can be off screen: fit everything (⇧1) first.
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await frame(page, id)
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await frame(page, id).getByTestId("editor-frame-header").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test("Throw away takes option C off the canvas and out of the explore drafts; Undo brings the same C back", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  await open(page, "plans-c");
  const before = untouched();
  const c = await (await api(request, "get", "/api/explore-drafts/plans-c")).json();
  expect(exploreTree()).toContain("plans-c");

  await openMenu(page, "plans-c");
  const rows = menu(page).locator("[data-item]");
  await expect(menu(page).locator('[data-item="remove"]')).toHaveText(/Throw away/);
  await expect(menu(page).locator('[data-item="throwAwaySet"]')).toHaveText(/Throw away the set \(3\)/);
  await expect(rows).not.toContainText([/\b(delete|ref|branch)\b/i]);
  await page.screenshot({ path: info.outputPath("throw-away-menu.png") });
  const shownAt = toastShownAt(page, "Threw away plans-c");
  await menu(page).locator('[data-item="remove"]').click();

  await expect(frame(page, "plans-c")).toHaveCount(0, { timeout: 15_000 });
  const t = toast(page).filter({ hasText: "Threw away plans-c" });
  await expect(t).toBeVisible();
  const shown = await shownAt;
  await page.screenshot({ path: info.outputPath("throw-away-toast.png") });
  // AC1: the explore ref no longer reaches C; nothing in the project moved.
  expect(exploreTree()).not.toContain("plans-c");
  expect(untouched()).toEqual(before);

  // AC2: Undo within 10 s brings the same C back. Past the default 8 s the toast is still there.
  await jumpTo(page, shown, 8_500);
  await expect(t).toBeVisible({ timeout: 1000 });
  await t.getByRole("button", { name: "Undo" }).click();
  await page.clock.resume();
  await expect(frame(page, "plans-c")).toHaveCount(1, { timeout: 15_000 });
  await expect(toast(page).filter({ hasText: "Brought back plans-c" })).toBeVisible();
  expect(await (await api(request, "get", "/api/explore-drafts/plans-c")).json()).toEqual(c);
  expect(untouched()).toEqual(before);
});

test("Throw away the set after a pick: every take goes in one change, and Decisions still finds the pick", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const picked = await api(request, "post", "/api/explore-drafts/plans-b/pick", {
    losers: ["plans-a", "plans-c"],
    why: "clearest plan cards",
    criteria: ["scannable"],
    reasons: { "plans-a": ["too busy"], "plans-c": ["button too far down"] },
  });
  expect(picked.status(), await picked.text()).toBe(200);
  const before = untouched();
  const tip = git(app, "rev-parse", exploreRef());

  await open(page, "plans-b");
  await openMenu(page, "plans-b");
  const shownAt = toastShownAt(page, "Threw away plans: 3 drafts");
  await menu(page).locator('[data-item="throwAwaySet"]').click();
  await expect(frame(page, "plans-b")).toHaveCount(0, { timeout: 15_000 });
  const t = toast(page).filter({ hasText: "Threw away plans: 3 drafts" });
  await expect(t).toBeVisible();
  const shown = await shownAt;
  await page.screenshot({ path: info.outputPath("throw-away-set-toast.png") });
  // Its Undo stays 10 s (THROW_AWAY_UNDO_MS, the same toast as C's above, which was still there 8.5 s on), then goes.
  await jumpTo(page, shown, 10_000);
  await expect(t).toHaveCount(0, { timeout: 1000 });
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await page.clock.resume();

  // One change to the explore ref, holding none of the takes; the project is as it was.
  expect(git(app, "rev-list", "--count", `${tip}..${exploreRef()}`)).toBe("1");
  expect(exploreTree().filter((f) => f.startsWith("plans-"))).toEqual([]);
  expect(untouched()).toEqual(before);

  // AC3: the decision stays: its reasons, criteria and why, each loser marked thrown away.
  const found = (await (await api(request, "get", "/api/decisions?q=too%20busy")).json()) as {
    decisions: Array<{
      chosen: { letter: string; why?: string };
      criteria: string[];
      losers: Array<{ letter: string; reasons: string[]; lives: { kind: string } }>;
    }>;
  };
  expect(found.decisions).toHaveLength(1);
  expect(found.decisions[0]!.chosen).toMatchObject({ letter: "B", why: "clearest plan cards" });
  expect(found.decisions[0]!.criteria).toEqual(["scannable"]);
  expect(found.decisions[0]!.losers.map((l) => [l.letter, l.reasons, l.lives.kind])).toEqual([
    ["A", ["too busy"], "thrown-away"],
    ["C", ["button too far down"], "thrown-away"],
  ]);
});
