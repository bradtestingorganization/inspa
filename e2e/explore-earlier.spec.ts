// Playwright project `explore-earlier` (derived from this file, see e2e/projects.mjs): explore drafts outlive the
// session (#1598; master doc › PF-Explore "It remembers", FR-19; PM-Specs-DX › DX-12), in the new editor over the real
// daemon's explore-draft routes on a demo copy, INSPA_AGENT=fake:
//   1. Explore ×3 (plans-a, plans-b, plans-c), then start a new session (what Send to dev does) and reopen: the set is
//      off the canvas and listed under Screens › Drafts › Earlier explorations (V3-06 has no Explore filter, #1256).
//   2. Bring back puts the three takes back on the canvas; a reload keeps them there.
//   3. Make it real on B from its frame menu lands it in inspa/drafts/plans-b from the earlier session's own ref; no
//      step before it touched the working tree, the index or a branch.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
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
  app = makeDemoCopy(".e2e-explore-earlier-");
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
const panel = (page: Page) => page.getByTestId("editor-panel");
const untouched = () => ({ status: git(app, "status", "--porcelain"), head: git(app, "rev-parse", "HEAD"), branches: git(app, "for-each-ref", "refs/heads") });

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
}

async function exploreFilter(page: Page) {
  if ((await page.getByTestId("rail-screens").getAttribute("aria-expanded")) !== "true") await page.getByTestId("rail-screens").click();
  await expect(panel(page)).toHaveAttribute("data-panel", "screens");
  await panel(page).getByTestId("screens-filter-drafts").click();
  await expect(panel(page).getByTestId("screens-filter-drafts")).toHaveAttribute("aria-pressed", "true");
}

test.describe.configure({ mode: "serial" });

test("an earlier session's set is listed, brought back and made real", async ({ page, request }, info) => {
  test.setTimeout(150_000);
  await open(page);
  await expect(frame(page, "plans-b")).toHaveCount(1, { timeout: 30_000 });
  const refsBefore = git(app, "for-each-ref", "--format=%(refname)", "refs/inspa/explore").split("\n").filter(Boolean);
  expect(refsBefore).toHaveLength(1);

  // A new session starts (Send to dev does this): the earlier set leaves the canvas.
  const fresh = await api(request, "post", "/api/session/new", {});
  expect(fresh.status(), await fresh.text()).toBe(200);
  const before = untouched();
  await open(page);
  await exploreFilter(page);
  const earlier = panel(page).getByTestId("screens-earlier");
  await expect(earlier).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, "plans-b")).toHaveCount(0);
  const row = earlier.getByTestId("screens-earlier-row").filter({ hasText: "plans" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("3 drafts");
  await expect(earlier).not.toContainText(/session|branch|commit/i);
  await page.screenshot({ path: info.outputPath("earlier-explorations.png") });

  // Bring back: the three takes are on the canvas again, and the row goes.
  await row.getByTestId("screens-earlier-bring-back").click();
  for (const l of ["a", "b", "c"]) await expect(frame(page, `plans-${l}`)).toHaveCount(1, { timeout: 30_000 });
  await expect(earlier).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("brought-back.png") });
  expect(untouched()).toEqual(before);

  // A reload keeps them on the canvas.
  await open(page);
  await expect(frame(page, "plans-b")).toHaveCount(1, { timeout: 30_000 });

  // Make it real on B, from its frame menu: it lands in the project's drafts, taken off the earlier session's ref.
  // Screens › Explore's row flies to B and selects it; ⇧2 zooms to it so its header clears the composer.
  await exploreFilter(page);
  await panel(page).locator('[data-testid="screens-row"][data-frame-id="explore:plans-b"]').click();
  await page.getByTestId("rail-screens").click();
  await expect(panel(page)).toHaveCount(0);
  const b = frame(page, "plans-b");
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await b.getByTestId("editor-frame-header").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await menu(page).locator('[data-item="makeReal"]').click();
  const made = join(app, "inspa", "drafts", "plans-b");
  await expect.poll(() => (existsSync(made) ? readdirSync(made) : []), { timeout: 30_000 }).toContain("A.tsx");
  await expect(b).toHaveCount(0, { timeout: 30_000 });
  const all = (await (await api(request, "get", "/api/explore-drafts?sessions=all")).json()) as { drafts: Array<{ id: string }> };
  expect(all.drafts.map((d) => d.id).sort()).toEqual(["plans-a", "plans-c"]);
});
