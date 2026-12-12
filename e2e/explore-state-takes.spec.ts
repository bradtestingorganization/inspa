// Playwright project `explore-state-takes` (derived from this file, see e2e/projects.mjs): Make this ×3 on a screen
// pinned to a state explores that state, not the default (#1539; master doc › PM-Specs-DX › DX-11, E04 FR-3 states,
// PF-Explore), in the new editor over the real daemon on a Ledgerly demo copy, INSPA_AGENT=fake:
//   1. The Invoices screen pinned to Empty (its saved state): a box over it and Make this ×3 send the screen's page
//      with `state: "empty"`; three takes, each named for the state ("Invoices · empty · B") on the canvas, each
//      rendering the empty state, each edited inside what the page draws when empty.
//   2. Pick B, Make it real onto the screen: in InvoicesPage.tsx only the empty-state JSX changed.
//   3. The same on Error: the take's edit lands in the error card, and Make it real changes only that.
//   Until Make it real, `git status` and HEAD stay as they were (FR-19).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const PAGE_FILE = "src/billing/InvoicesPage.tsx";
const workspace = (state: string) => ({
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, dataState: state }],
  flows: [],
});

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-state-takes-");
  seedWorkspace(app, workspace("empty"));
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
}

async function api(page: Page, method: "GET" | "POST" | "PUT", p: string, data?: unknown) {
  const url = new URL(p, baseUrl).toString();
  const headers = { origin: new URL(baseUrl).origin };
  const res =
    method === "GET"
      ? await page.request.get(url)
      : method === "PUT"
        ? await page.request.put(url, { data, headers })
        : await page.request.post(url, { data, headers });
  return { status: res.status(), body: (await res.json()) as Record<string, unknown> };
}

/** The lines of `after` that differ from `before` (the two have as many lines: a branch is changed in place). */
function changedLines(before: string, after: string): Array<{ was: string; now: string }> {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b.length).toBe(a.length);
  return b.flatMap((now, i) => (now === a[i] ? [] : [{ was: a[i]!, now }]));
}

/** Make this ×3 over the Invoices screen in `state`; returns the three takes' ids, A to C. */
async function makeThisX3(page: Page, state: string, words: string): Promise<string[]> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1, { timeout: 30_000 });
  // The screen shows its pinned state before the drawing.
  const inside = page.locator('[data-frame="s1"]').frameLocator("iframe.ed-app");
  await expect(inside.getByText(words).first()).toBeVisible({ timeout: 30_000 });
  // The frame has stopped moving (the canvas's fit settles) before the drawing.
  let last = "";
  await expect
    .poll(
      async () => {
        const b = await page.locator('[data-frame="s1"]').boundingBox();
        const now = b ? [b.x, b.y, b.width, b.height].map(Math.round).join(",") : "";
        const same = now !== "" && now === last;
        last = now;
        return same;
      },
      { intervals: [250], timeout: 15_000 },
    )
    .toBe(true);
  const s1b = (await page.locator('[data-frame="s1"]').boundingBox())!;
  const [cx, cy] = [s1b.x + s1b.width / 2, s1b.y + s1b.height / 2];
  await page.keyboard.press("r");
  await drag(page, [cx - 80, cy - 40], [cx + 80, cy + 40]);
  const x3 = page.getByTestId("editor-selbar-make-this-x3");
  await expect(x3).toBeVisible();
  const replied = page.waitForResponse((r) => r.url().endsWith("/api/sketch-drafts") && r.request().method() === "POST", { timeout: 90_000 });
  await x3.click();
  const res = await replied;
  const sent = res.request().postDataJSON() as { takes: number; parent?: { route: string; file?: string; state?: string } };
  const reply = (await res.json()) as { ok: boolean; explore?: Array<{ id: string; parent?: { state?: string } }> };
  expect(res.status(), JSON.stringify(reply)).toBe(200);
  expect(sent.takes).toBe(3);
  // The canvas sends the page it found; in the empty or error state the screen draws only shared components from its
  // own page, so the daemon starts from the module named for the screen that draws the state.
  expect(sent.parent).toMatchObject({ route: "/invoices", state });
  expect(reply.explore?.map((r) => r.parent)).toEqual([0, 1, 2].map(() => ({ route: "/invoices", file: PAGE_FILE, state })));
  return reply.explore!.map((r) => r.id);
}

test("Make this ×3 on Invoices pinned to Empty explores the empty state; Make it real changes only the empty-state JSX", async ({ page }, info) => {
  test.setTimeout(240_000);
  const statusBefore = git(app, "status", "--porcelain");
  const headBefore = git(app, "rev-parse", "HEAD");
  const before = readFileSync(path.join(app, PAGE_FILE), "utf8");

  const ids = await makeThisX3(page, "empty", "No invoices yet");
  // Each take is named for the screen and the state on the canvas.
  for (const letter of ["A", "B", "C"]) await expect(page.getByText(`Invoices · empty · ${letter}`).first()).toBeVisible({ timeout: 30_000 });
  // Each take renders the empty state (its page prop and its data), and its edit is inside what the page draws when empty.
  const b = ids[1]!;
  const render = await api(page, "GET", `/api/explore-drafts/${b}/render`);
  const q = new URL((render.body.pages as Record<string, string>).A!, "http://x").searchParams;
  expect(JSON.parse(q.get("props") ?? "null"), JSON.stringify(render.body)).toEqual({ state: "empty" });
  expect(q.get("__inspa_state")).toBe("empty");
  const takeB = ((await api(page, "GET", `/api/explore-drafts/${b}`)).body.files as Record<string, string>)["A.tsx"]!;
  expect(takeB).toMatch(/<StateMessage data-inspa-edit="b"[^\n]*\n\s*title="No invoices yet"/);
  const takeFrame = page.locator(`[data-frame="explore:${b}"]`).frameLocator("iframe");
  await expect(takeFrame.getByText("No invoices yet").first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("empty-takes.png") });
  expect(git(app, "status", "--porcelain")).toBe(statusBefore);
  expect(git(app, "rev-parse", "HEAD")).toBe(headBefore);

  // Pick B, then Make it real onto the screen.
  const picked = await api(page, "POST", `/api/explore-drafts/${b}/pick`, { losers: [ids[0], ids[2]] });
  expect(picked.status, JSON.stringify(picked.body)).toBe(200);
  const made = await api(page, "POST", `/api/explore-drafts/${b}/make-real`, { to: "route" });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const after = readFileSync(path.join(app, PAGE_FILE), "utf8");
  const changed = changedLines(before, after);
  // Only the empty state's StateMessage, the element the take changed.
  expect(changed).toHaveLength(1);
  expect(changed[0]!.was.trim()).toBe("<StateMessage");
  expect(changed[0]!.now).toMatch(/<StateMessage data-inspa-edit="b"/);
  const emptyAt = before.split("\n").findIndex((l) => l.includes('state === "empty"'));
  const lineOf = after.split("\n").findIndex((l, i) => l !== before.split("\n")[i]);
  expect(lineOf).toBe(emptyAt + 1);
});

test("the same on Error: the take's edit lands in the error card, and Make it real changes only that", async ({ page }) => {
  test.setTimeout(240_000);
  const ws = await api(page, "GET", "/api/workspace");
  const next = { ...(ws.body.workspace as object), screens: workspace("error").screens };
  expect((await api(page, "PUT", "/api/workspace", next)).status).toBe(200);
  const before = readFileSync(path.join(app, PAGE_FILE), "utf8");
  const ids = await makeThisX3(page, "error", "We couldn't load your invoices");
  await expect(page.getByText("Invoices · error · A").first()).toBeVisible({ timeout: 30_000 });
  const made = await api(page, "POST", `/api/explore-drafts/${ids[0]}/make-real`, { to: "route" });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const changed = changedLines(before, readFileSync(path.join(app, PAGE_FILE), "utf8"));
  expect(changed).toHaveLength(1);
  expect(changed[0]!.now).toMatch(/<StateMessage data-inspa-edit="a"/);
  const errorAt = before.split("\n").findIndex((l) => l.includes('state === "error" ? ('));
  expect(before.split("\n")[errorAt + 1]).toBe(changed[0]!.was);
});
