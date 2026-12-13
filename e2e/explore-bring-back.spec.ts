// Playwright project `explore-bring-back` (derived from this file, see e2e/projects.mjs): change your mind about an
// explore pick (DX-9, #1537; master doc › Decisions › Losing options, PF-Explore Decide), on examples/ledgerly with
// INSPA_AGENT=fake:
//   1. An explore set of three beside Invoices; Pick A: B and C fold into the pile chip.
//   2. Unfold it; Bring back B: B is a candidate again ("Brought back B" in History), the pile holds C only.
//   3. Pick it instead on B: B wins as one step ("Picked B instead of A"), A becomes a Rejected take. History names
//      both steps; the Why view sits on the Picked-instead step.
//   4. ⌘Z twice: A is the pick again, B and C rejected. A reload keeps it.
//   5. The working tree, HEAD and every branch are as they were before the pick.
// Screenshots of each state go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page, type Request } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-bring-back-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const repoState = () => ({
  status: git(app, "status", "--porcelain", "--untracked-files=all"),
  head: git(app, "rev-parse", "HEAD"),
  branches: git(app, "for-each-ref", "refs/heads"),
});
const frame = (page: Page, id: string) => page.locator(`[data-frame="explore:${id}"]`);
const pile = (page: Page) => page.locator('[data-frame="s1"]').getByTestId("explore-pile");

/**
 * Wheels the canvas by (dx, dy) from mid-screen and waits on signals, never wall time: the camera trace (CS-1's test
 * hook, window.__inspaCameraTrace) records the wheel's move, and the world layer is painted at that move's camera
 * (the writer paints on the next frame). A loaded runner can take as long as it needs; an idle one doesn't wait.
 */
async function wheelPan(page: Page, dx: number, dy: number) {
  const lastMove = () =>
    page.evaluate(() => {
      const moves = (window as unknown as { __inspaCameraTrace?: () => { t: number }[] }).__inspaCameraTrace?.() ?? [];
      return moves.at(-1)?.t ?? -1;
    });
  const before = await lastMove();
  await page.mouse.move(720, 450);
  await page.mouse.wheel(dx, dy);
  await expect.poll(lastMove, { message: "the wheel's move lands in the camera trace" }).toBeGreaterThan(before);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          type Move = { to: { x: number; y: number; zoom: number } };
          const moves = (window as unknown as { __inspaCameraTrace?: () => Move[] }).__inspaCameraTrace?.() ?? [];
          const to = moves.at(-1)?.to;
          const world = document.querySelector<HTMLElement>('[data-testid="editor-world"]');
          // The writer sets `translate(xpx, ypx) scale(zoom)`; the browser may reformat the numbers, so compare them.
          const [x = Number.NaN, y = Number.NaN, zoom = Number.NaN] = (world?.style.transform.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
          return !!to && Math.abs(x - to.x) < 0.5 && Math.abs(y - to.y) < 0.5 && Math.abs(zoom - to.zoom) < 1e-4;
        }),
      { message: "the world layer is painted at the camera's latest move" },
    )
    .toBe(true);
}

/** Pans the canvas until `f`'s top is mid-screen. */
async function panTo(page: Page, f: ReturnType<Page["locator"]>) {
  for (let i = 0; i < 10; i++) {
    const b = (await f.boundingBox())!;
    const [dx, dy] = [b.x + Math.min(b.width / 2, 300) - 720, b.y - 250];
    if (Math.abs(dx) < 120 && Math.abs(dy) < 120) break;
    await wheelPan(page, Math.max(-600, Math.min(600, dx)), Math.max(-600, Math.min(600, dy)));
  }
}

/** Pans explore draft `id` to mid-screen and hovers it: header chips show on hover (V3-02 › Header chips). */
async function hoverFrame(page: Page, id: string) {
  const f = frame(page, id);
  await expect(f).toHaveCount(1, { timeout: 30_000 });
  for (let i = 0; i < 10; i++) {
    const b = (await f.boundingBox())!;
    const [dx, dy] = [b.x + b.width / 2 - 720, b.y - 250];
    if (Math.abs(dx) < 120 && Math.abs(dy) < 120) break;
    await wheelPan(page, Math.max(-600, Math.min(600, dx)), Math.max(-600, Math.min(600, dy)));
  }
  const bb = (await f.boundingBox())!;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + Math.min(bb.height / 2, 200));
}

/** Each explore draft's state as the daemon has it: "candidate", or "rejected (A won)". */
async function drafts(request: APIRequestContext): Promise<Record<string, string>> {
  const res = await request.get(new URL("/api/explore-drafts", baseUrl).toString());
  const { drafts: list } = (await res.json()) as { drafts: { id: string; rejected?: { won?: string } }[] };
  return Object.fromEntries(list.map((d) => [d.id, d.rejected ? `rejected (${d.rejected.won} won)` : "candidate"]));
}

/**
 * Counts the page's canvas tile shots (`GET /api/canvas/shot`) in flight and returns a wait for none (#1603). A tile
 * is an <img> the daemon holds open until its headless browser has shot it. On a worker's first test (a cold dev
 * server, no shot kept, 4x CPU throttle) seven were held for over 20 s at once, filling the browser's six connections
 * to the daemon, so the next click's POST (Bring back) sat in the browser's queue and never reached it (#1956). Each
 * step that posts to the daemon waits for the tiles to land first: the real signal that a connection is free.
 */
function trackShots(page: Page): () => Promise<void> {
  const inFlight = new Set<Request>();
  const done = (r: Request) => void inFlight.delete(r);
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/canvas/shot") inFlight.add(r);
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return () => expect.poll(() => inFlight.size, { message: "canvas tile shots still in flight", timeout: 90_000 }).toBe(0);
}

test.use({ actionTimeout: 20_000 });

test("DX-9: pick A, bring back B, pick B instead, ⌘Z twice puts A back; no working tree change", async ({ page, request }, info) => {
  test.setTimeout(200_000);
  const headers = { origin: new URL(baseUrl).origin };
  for (const [name, take, look] of [
    ["plans-a", "A", "Stat first"],
    ["plans-b", "B", "Big preview"],
    ["plans-c", "C", "Split layout"],
  ] as const) {
    const res = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
      headers,
      data: {
        name,
        parent: { route: "/invoices" },
        intent: { asked: `Invoices: ${look}` },
        files: { [`${take}.tsx`]: `export default function P() { return <main>${look}</main>; }\n` },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  const before = repoState();

  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const tilesLanded = trackShots(page);
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });

  // 1. Pick A: B and C fold into the pile.
  const pickA = frame(page, "plans-a").getByTestId("editor-frame-pick-explore");
  await hoverFrame(page, "plans-a");
  await expect(pickA).toHaveText("Pick", { timeout: 30_000 });
  await tilesLanded();
  await pickA.click();
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 15_000 });
  expect(await drafts(request)).toEqual({ "plans-a": "candidate", "plans-b": "rejected (A won)", "plans-c": "rejected (A won)" });

  // 2. Unfold the pile; Bring back B.
  await panTo(page, page.locator('[data-frame="s1"]'));
  await pile(page).click();
  await expect(frame(page, "plans-b")).toHaveCount(1, { timeout: 15_000 });
  await hoverFrame(page, "plans-b");
  await expect(frame(page, "plans-b").getByTestId("editor-frame-rejected")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("bring-back-offered.png") });
  await tilesLanded();
  await frame(page, "plans-b").getByTestId("editor-frame-bring-back").click();
  await expect(page.getByText("Brought back B")).toBeVisible({ timeout: 15_000 });
  await expect(pile(page)).toHaveText("1 explore draft", { timeout: 15_000 });
  const instead = frame(page, "plans-b").getByTestId("editor-frame-pick-explore");
  await hoverFrame(page, "plans-b");
  await expect(instead).toHaveText("Pick it instead", { timeout: 15_000 });
  await expect(frame(page, "plans-b").getByTestId("editor-frame-rejected")).toHaveCount(0);
  expect(await drafts(request)).toEqual({ "plans-a": "candidate", "plans-b": "candidate", "plans-c": "rejected (A won)" });
  await page.screenshot({ path: info.outputPath("brought-back.png") });

  // 3. Pick it instead: B wins, A is a Rejected take.
  await tilesLanded();
  await instead.click();
  await expect(page.getByText("Picked B instead of A")).toBeVisible({ timeout: 15_000 });
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 15_000 });
  await hoverFrame(page, "plans-a");
  await expect(frame(page, "plans-a").getByTestId("editor-frame-rejected")).toBeVisible({ timeout: 15_000 });
  expect(await drafts(request)).toEqual({ "plans-a": "rejected (B won)", "plans-b": "candidate", "plans-c": "rejected (B won)" });
  await page.screenshot({ path: info.outputPath("picked-instead.png") });

  // History has both steps.
  const session = (await (await request.get(new URL("/api/session", baseUrl).toString())).json()) as unknown;
  const prompts = JSON.stringify(session);
  expect(prompts).toContain("Brought back B · plans");
  expect(prompts).toContain("Picked B instead of A · plans");

  // History: both steps by name; the Why view is on "Picked B instead of A": B won, A lost with its reasons.
  await tilesLanded();
  await page.getByTestId("editor-steps").click();
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("history-entry").filter({ hasText: "Brought back B · plans" })).toHaveCount(1, { timeout: 15_000 });
  const insteadEntry = sheet.getByTestId("history-entry").filter({ hasText: "Picked B instead of A · plans" });
  const pickLine = insteadEntry.getByTestId("history-pick");
  await expect(pickLine).toBeVisible({ timeout: 15_000 });
  await pickLine.getByTestId("history-why-toggle").click();
  const why = pickLine.getByTestId("history-why");
  await expect(why.getByTestId("history-why-won-B")).toBeVisible();
  await expect(why.getByTestId("history-why-lost-A")).toBeVisible();
  await expect(why.getByTestId("history-why-lost-C")).toBeVisible();
  await page.screenshot({ path: info.outputPath("history-why.png") });
  await sheet.getByTestId("history-close").click();
  await expect(sheet).toBeHidden();

  // 4. ⌘Z twice: A is the pick again.
  await page.mouse.click(720, 880);
  await tilesLanded();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => drafts(request), { timeout: 15_000 }).toEqual({ "plans-a": "candidate", "plans-b": "candidate", "plans-c": "rejected (A won)" });
  await tilesLanded();
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() => drafts(request), { timeout: 15_000 })
    .toEqual({ "plans-a": "candidate", "plans-b": "rejected (A won)", "plans-c": "rejected (A won)" });
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 15_000 });
  await expect(frame(page, "plans-a").getByTestId("editor-frame-rejected")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("undone-twice.png") });

  // A reload keeps it.
  await page.reload();
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 30_000 });
  expect(await drafts(request)).toEqual({ "plans-a": "candidate", "plans-b": "rejected (A won)", "plans-c": "rejected (A won)" });

  // 5. Nothing reached the working tree, HEAD or a branch.
  expect(repoState()).toEqual(before);
});
