// Make it real onto the screen it explored (SR-8, #1346; master doc › PM-Specs-SR, PF-Explore step 05), on the
// react-router fixture (SR-7) with INSPA_AGENT=fake. Projects stands in for the ticket's Invoices (the fixture's page
// screen); the explore takes are made beside it through the explore-drafts route (the composer's ×3 is /api/variants).
//   1. Three takes beside Projects, B picked: the frame menu leads with Replace Projects; it writes only the Projects
//      page file (git status shows nothing else) and the Projects frame shows B.
//   2. ⌘Z restores the page byte-for-byte and B is back on the canvas.
//   3. A draft beside a screen with no page of its own: Replace is disabled with its reason; Make it a new screen shows.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = path.join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/screens/ProjectsPage.tsx";
const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/projects", label: "Projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let ids: string[] = [];

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-explore-replace-", fixture);
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const headers = { origin: new URL(baseUrl).origin };
  // Beside Projects, naming only its route: the daemon finds the page that draws it (SR-1).
  const made = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
    headers,
    data: { prompt: "Louder project cards", takes: 3, name: "louder", parent: { route: "/projects" } },
    timeout: 120_000,
  });
  expect(made.status(), await made.text()).toBe(200);
  const explore = ((await made.json()) as { explore: Array<{ id: string; parent: { route: string; file?: string } }> }).explore;
  ids = explore.map((e) => e.id);
  expect(ids).toEqual(["louder-a", "louder-b", "louder-c"]);
  expect(explore[1]!.parent).toEqual({ route: "/projects", file: PAGE });
  const pick = await request.post(new URL("/api/explore-drafts/louder-b/pick", baseUrl).toString(), {
    headers,
    data: { losers: ["louder-a", "louder-c"] },
  });
  expect(pick.status(), await pick.text()).toBe(200);
  // A draft beside a screen with no page of its own (a links-only route): Replace can't go anywhere.
  const lone = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
    headers,
    data: {
      name: "ledger",
      parent: { route: "/ledger" },
      intent: { asked: "ledger page" },
      files: { "A.tsx": `export default function Draft() { return <main>ledger</main>; }\n` },
    },
  });
  expect(lone.status(), await lone.text()).toBe(200);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `fixture copy ${app} should be removed`).toBeFalsy();
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id.includes(":") ? id : `explore:${id}`}"]`);
const menu = (page: Page) => page.getByTestId("editor-frame-menu");

async function open(page: Page, id: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, id)).toHaveCount(1, { timeout: 30_000 });
}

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

/**
 * A header under 260 px on screen hides its chips, the frame menu too (FR-2): zoom to the frame (⇧2) first when it is
 * that narrow or under the composer (as editor-explore-actions.spec.ts), then open its menu.
 */
async function openMenu(page: Page, id: string) {
  await frame(page, id).scrollIntoViewIfNeeded();
  const fbox = await frame(page, id).boundingBox();
  const hbox = await frame(page, id).getByTestId("editor-frame-header").boundingBox();
  const cbox = await page.getByTestId("composer-wrap").boundingBox();
  const covered = !!(hbox && cbox && hbox.y + hbox.height > cbox.y - 8 && hbox.x + hbox.width > cbox.x && hbox.x < cbox.x + cbox.width);
  if ((fbox?.width ?? 0) < 280 || covered) {
    if (covered) {
      await wheelPan(page, 0, 160);
    }
    await frame(page, id)
      .getByTestId("editor-frame-header")
      .click({ position: { x: 24, y: 10 } });
    await page.keyboard.press("Shift+@");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await frame(page, id).scrollIntoViewIfNeeded();
  }
  await frame(page, id).getByTestId("editor-frame-header").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test("beside a screen with no page of its own, Replace is disabled with its reason; a new screen is offered", async ({ page }, info) => {
  test.setTimeout(90_000);
  await open(page, "ledger");
  await openMenu(page, "ledger");
  const replace = menu(page).locator('[data-item="makeRealOnto"]');
  await expect(replace).toHaveText(/Replace Ledger/);
  await expect(replace).toHaveAttribute("aria-disabled", "true");
  await expect(replace).toHaveAttribute("title", "Ledger has no page of its own to replace, so this can only be a new screen");
  await expect(menu(page).locator('[data-item="makeRealPage"]')).toHaveText(/Make it a new screen/);
  await expect(menu(page)).not.toContainText(/\b(PR|branch|commit|push|merge)\b/);
  await page.screenshot({ path: info.outputPath("replace-disabled.png") });
  await page.keyboard.press("Escape");
});

test("Replace Projects writes only the Projects page, and ⌘Z restores it byte-for-byte with B back", async ({ page }, info) => {
  test.setTimeout(120_000);
  const original = readFileSync(path.join(app, PAGE));
  const before = git(app, "status", "--porcelain", "-uall");
  await open(page, "louder-b");
  await openMenu(page, "louder-b");
  const rows = await menu(page).locator('[data-item^="makeReal"]').allTextContents();
  expect(rows.map((r) => r.trim())).toEqual(["Replace Projects", "Make it real in Drafts", "Make it a new screen"]);
  await page.screenshot({ path: info.outputPath("replace-menu.png") });
  await menu(page).locator('[data-item="makeRealOnto"]').click();
  await expect(page.getByTestId("editor-toast").filter({ hasText: "Made louder-b real at /projects" })).toBeVisible({ timeout: 20_000 });
  // Only the page file changed.
  const after = git(app, "status", "--porcelain", "-uall");
  const added = after.split("\n").filter((l) => l && !before.split("\n").includes(l));
  expect(added.map((l) => l.trim().split(/\s+/).pop())).toEqual([PAGE]);
  const written = readFileSync(path.join(app, PAGE), "utf8");
  expect(written).not.toBe(original.toString("utf8"));
  expect(written).not.toContain("inspa: this screen's page in its explore draft");
  // B is no longer an explore frame; the Projects frame is the screen it replaced.
  await expect(frame(page, "louder-b")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("replaced.png") });

  // ⌘Z: one undo step puts the page back byte-for-byte; B comes back as an explore draft.
  // Out of the composer (a text field keeps its own ⌘Z), so ⌘Z is the session's Undo (SY-1).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => readFileSync(path.join(app, PAGE)).equals(original), { timeout: 20_000 }).toBe(true);
  expect(git(app, "status", "--porcelain", "-uall")).toBe(before);
  // B is back on the explore ref (the daemon reconciles it with History) and on the canvas once it reads the drafts again.
  const listed = await page.request.get(new URL("/api/explore-drafts", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
  const drafts = ((await listed.json()) as { drafts: Array<{ id: string; rejected?: unknown }> }).drafts;
  expect(drafts.filter((d) => d.id.startsWith("louder-")).map((d) => [d.id, !!d.rejected])).toEqual([
    ["louder-a", true],
    ["louder-b", false],
    ["louder-c", true],
  ]);
  await page.reload();
  await expect(frame(page, "louder-b")).toHaveCount(1, { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("undone.png") });
});
