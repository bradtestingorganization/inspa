// Playwright project `explore-variant-instead` (derived from this file, see e2e/projects.mjs): change your mind about a
// composer ×3 pick ("Continue with this option"), DX-9 (#1597; master doc › PM-Specs-DX › DX-9, Decisions › Losing
// options), on examples/ledgerly with INSPA_AGENT=fake:
//   1. ×3 → pick B: A and C fold into the Invoices frame's explore pile; B's code is in the files.
//   2. Unfold the pile, Bring back A: A is a candidate with a "Pick it instead" chip (it has no peer on the canvas).
//   3. Pick it instead: ONE History step swaps B's code for A's ("Picked A instead of B"); B is kept as a Rejected
//      option (A won), C now lost to A, A's own draft goes (its code is the pick).
//   4. ⌘Z once: B's code and the decision are back, A is a candidate again. HEAD and the branches never move.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
const FRAME = `[data-frame="s1"] iframe.ed-app`;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-variant-instead-");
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

async function open(page: Page) {
  // The fake clock goes in before the page loads, so every timer the editor makes runs on it (time still flows
  // normally until the spec fast-forwards it).
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(FRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
}

/** Selects a StatusPill in the Invoices frame (as v3-composer.spec.ts does). */
async function selectPill(page: Page) {
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await page.locator(FRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(FRAME)
      .locator(".invoice-table .pill--overdue")
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 8, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("composer-target")).toHaveText("StatusPill", { timeout: 15_000 });
}

const pile = (page: Page) => page.locator('[data-frame="s1"]').getByTestId("explore-pile");
const frame = (page: Page, id: string) => page.locator(`[data-frame="explore:${id}"]`);
/** The working files as they are now: what's changed against HEAD, and HEAD and the branches. */
const files = () => git(app, "diff", "HEAD");
const repo = () => ({ head: git(app, "rev-parse", "HEAD"), branches: git(app, "for-each-ref", "refs/heads") });

/** Pans explore draft `id` to mid-screen and hovers it: header chips show on hover (V3-02 › Header chips). */
async function hoverFrame(page: Page, id: string) {
  const f = frame(page, id);
  await expect(f).toHaveCount(1, { timeout: 30_000 });
  for (let i = 0; i < 10; i++) {
    const b = (await f.boundingBox())!;
    const [dx, dy] = [b.x + b.width / 2 - 720, b.y - 250];
    if (Math.abs(dx) < 120 && Math.abs(dy) < 120) break;
    await page.mouse.move(720, 450);
    await page.mouse.wheel(Math.max(-600, Math.min(600, dx)), Math.max(-600, Math.min(600, dy)));
    await page.waitForTimeout(200);
  }
  const bb = (await f.boundingBox())!;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + Math.min(bb.height / 2, 200));
}

/** Each explore draft's state as the daemon has it: "candidate", or "rejected (A won)", by take letter. */
async function drafts(request: APIRequestContext): Promise<Record<string, string>> {
  const res = await request.get(new URL("/api/explore-drafts", baseUrl).toString());
  const { drafts: list } = (await res.json()) as { drafts: { id: string; rejected?: { won?: string } }[] };
  return Object.fromEntries(list.map((d) => [d.id.slice(-1).toUpperCase(), d.rejected ? `rejected (${d.rejected.won} won)` : "candidate"]));
}

test.use({ actionTimeout: 20_000 });

test("DX-9: Pick it instead on a ×3 pile option swaps the code as one step; ⌘Z puts the old pick back", async ({ page, request }, info) => {
  test.setTimeout(360_000);
  await open(page);
  const before = repo();

  // 1. ×3 → pick B.
  await selectPill(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Three takes on a denser table");
  await page.keyboard.press("ControlOrMeta+Enter");
  const strip = page.getByTestId("composer-decide");
  await expect(strip).toBeVisible({ timeout: 180_000 });
  await expect(page.locator('[data-frame^="option-"]')).toHaveCount(3, { timeout: 60_000 });
  await page.mouse.click(5, 450);
  await page.keyboard.press("2");
  const continued = page.waitForResponse((r) => r.url().endsWith("/api/variants/continue") && r.request().method() === "POST", { timeout: 180_000 });
  await page.keyboard.press("Enter");
  expect((await continued).ok()).toBe(true);
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 15_000 });
  expect(await drafts(request)).toEqual({ A: "rejected (B won)", C: "rejected (B won)" });
  const pickedB = files();
  expect(pickedB).not.toBe("");
  const list = (await (await request.get(new URL("/api/explore-drafts", baseUrl).toString())).json()) as { drafts: { id: string }[] };
  const idOf = (l: string) => list.drafts.find((d) => d.id.endsWith(`-${l}`))!.id;
  const a = idOf("a");
  const name = a.slice(0, -2);

  // 2. Unfold the pile; Bring back A: its chip says Pick it instead.
  await page.mouse.move(720, 880);
  await pile(page).click();
  await expect(frame(page, a)).toHaveCount(1, { timeout: 15_000 });
  await hoverFrame(page, a);
  await frame(page, a).getByTestId("editor-frame-bring-back").click();
  await expect(page.getByText("Brought back A")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => drafts(request), { timeout: 15_000 }).toEqual({ A: "candidate", C: "rejected (B won)" });
  const instead = frame(page, a).getByTestId("editor-frame-pick-explore");
  await hoverFrame(page, a);
  await expect(instead).toHaveText("Pick it instead", { timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("variant-brought-back.png") });

  // 3. Pick it instead: one step swaps the code; B is kept as a Rejected option, C lost to A.
  await hoverFrame(page, a);
  await instead.click();
  await expect(page.getByText("Picked A instead of B")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => drafts(request), { timeout: 15_000 }).toEqual({ B: "rejected (A won)", C: "rejected (A won)" });
  const pickedA = files();
  expect(pickedA).not.toBe(pickedB);
  expect(pickedA).not.toBe("");
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 15_000 });
  const session = JSON.stringify(await (await request.get(new URL("/api/session", baseUrl).toString())).json());
  expect(session).toContain(`Picked A instead of B · ${name}`);
  await page.screenshot({ path: info.outputPath("variant-picked-instead.png") });

  // 4. ⌘Z once: B's code and the decision are back; A is a candidate again.
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(files, { timeout: 15_000 }).toBe(pickedB);
  await expect.poll(() => drafts(request), { timeout: 15_000 }).toEqual({ A: "candidate", C: "rejected (B won)" });
  await page.screenshot({ path: info.outputPath("variant-instead-undone.png") });
  expect(repo()).toEqual(before);
});
