// Playwright project `explore-badge-filter` (derived from this file, see e2e/projects.mjs): explore drafts read as
// drafts (#1935; master doc › PF-Features FR-19, audit #1782), in the new editor over the real daemon on a Ledgerly
// demo copy, INSPA_AGENT=fake:
//   1. Make this ×3 on Invoices: three explore frames, each header badged "Explore · Invoices · A/B/C".
//   2. The drafts mode's filter (`setDraftFilter`, here through its window event `inspa:draft-filter`): `screens`
//      takes the three off the canvas and the camera does not move (CS-1); `drafts` dims the real screen; `all`
//      brings everything back.
//   3. A reload keeps the badges (they come from the drafts on disk, not from the window).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const workspace = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-badge-filter-");
  seedWorkspace(app, workspace);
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

/** The frame's box once it has stopped moving (the canvas's fit settles), rounded. */
async function settled(page: Page, id: string): Promise<string> {
  let last = "";
  await expect
    .poll(
      async () => {
        const b = await page.locator(`[data-frame="${id}"]`).boundingBox();
        const now = b ? [b.x, b.y, b.width, b.height].map(Math.round).join(",") : "";
        const same = now !== "" && now === last;
        last = now;
        return same;
      },
      { intervals: [250], timeout: 15_000 },
    )
    .toBe(true);
  return last;
}

const setFilter = (page: Page, filter: string) => page.evaluate((f) => window.dispatchEvent(new CustomEvent("inspa:draft-filter", { detail: f })), filter);
const badges = (page: Page) => page.getByTestId("editor-frame-explore-set");

test("×3 on Invoices: three frames badged Invoices · A/B/C; screens hides them with no camera move; reload keeps the badges", async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const statusBefore = git(app, "status", "--porcelain");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('[data-frame="s1"]').frameLocator("iframe.ed-app").getByText("Invoices").first()).toBeVisible({ timeout: 30_000 });
  await settled(page, "s1");
  const s1b = (await page.locator('[data-frame="s1"]').boundingBox())!;
  const [cx, cy] = [s1b.x + s1b.width / 2, s1b.y + s1b.height / 2];
  await page.keyboard.press("r");
  await drag(page, [cx - 80, cy - 40], [cx + 80, cy + 40]);
  const x3 = page.getByTestId("editor-selbar-make-this-x3");
  await expect(x3).toBeVisible();
  const replied = page.waitForResponse((r) => r.url().endsWith("/api/sketch-drafts") && r.request().method() === "POST", { timeout: 90_000 });
  await x3.click();
  const res = await replied;
  const reply = (await res.json()) as { ok: boolean; explore?: Array<{ id: string }> };
  expect(res.status(), JSON.stringify(reply)).toBe(200);
  const ids = reply.explore!.map((r) => r.id);
  expect(ids).toHaveLength(3);

  // 1. Each take's header: the Explore badge with the set and its letter.
  for (const [i, letter] of ["A", "B", "C"].entries()) {
    const frame = page.locator(`[data-frame="explore:${ids[i]}"]`);
    await expect(frame.getByTestId("editor-frame-explore")).toHaveText(`Explore · Invoices · ${letter}`, { timeout: 30_000 });
  }
  await expect(badges(page)).toHaveCount(3);
  // The real screen carries no Explore badge.
  await expect(page.locator('[data-frame="s1"]').getByTestId("editor-frame-explore")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("badges.png") });

  // 2. screens: the explore frames leave; the screen (and so the camera) stays exactly where it was.
  const before = await settled(page, "s1");
  await setFilter(page, "screens");
  await expect(page.locator('[data-frame^="explore:"]')).toHaveCount(0, { timeout: 15_000 });
  expect(await settled(page, "s1")).toBe(before);
  await page.screenshot({ path: info.outputPath("screens-only.png") });

  // drafts: everything back, and the real screen dimmed; the drafts are not.
  await setFilter(page, "drafts");
  await expect(page.locator('[data-frame^="explore:"]')).toHaveCount(3, { timeout: 15_000 });
  await expect(page.locator('[data-frame="s1"] .ed-frame--dimmed')).toHaveCount(1);
  await expect(page.locator('[data-frame^="explore:"] .ed-frame--dimmed')).toHaveCount(0);
  expect(await settled(page, "s1")).toBe(before);
  await page.screenshot({ path: info.outputPath("drafts-only.png") });

  // all: nothing dimmed.
  await setFilter(page, "all");
  await expect(page.locator(".ed-frame--dimmed")).toHaveCount(0);

  // 3. A reload keeps the badges.
  await page.reload();
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1, { timeout: 30_000 });
  for (const [i, letter] of ["A", "B", "C"].entries())
    await expect(page.locator(`[data-frame="explore:${ids[i]}"]`).getByTestId("editor-frame-explore")).toHaveText(`Explore · Invoices · ${letter}`, {
      timeout: 30_000,
    });
  // Explore drafts stay outside the user's files (FR-19).
  expect(git(app, "status", "--porcelain")).toBe(statusBefore);
});
