// Playwright project `editor-rejected-options` (derived from this file, see e2e/projects.mjs): options that lost a pick
// on the new editor's canvas (#315; master doc › E04 FR-9, E11 RN-8, Decisions › Losing options), on examples/ledgerly
// over the real daemon's explore-draft routes:
//   1. Three explore drafts, B picked over A and C through `POST /api/explore-drafts/<id>/pick` with the vote's reasons.
//   2. The canvas shows B and none of the losers: rejected options are hidden while Screens › Drafts is off.
//   3. Screens › Drafts on: A and C join the canvas, each with a Rejected chip whose tooltip carries its reason, the
//      frame drawn at 60% and its header at full strength. The filter is kept while the panel closes.
//   4. Back to All: the losers leave the canvas again.
//   5. No git words on the Rejected chips.
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff|refs?)\b/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-rejected-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const headers = { origin: new URL(baseUrl).origin };
  const api = (p: string) => new URL(p, baseUrl).toString();
  for (const [name, look] of [
    ["plans-a", "Stat first"],
    ["plans-b", "Big preview"],
    ["plans-c", "Split layout"],
  ]) {
    const res = await request.post(api("/api/explore-drafts"), {
      headers,
      data: { name, intent: { asked: `Plans page: ${look}` }, files: { "A.tsx": `export default function P() { return <main>${look}</main>; }\n` } },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  const pick = await request.post(api("/api/explore-drafts/plans-b/pick"), {
    headers,
    data: { losers: ["plans-a", "plans-c"], why: "3 votes to 1", reasons: { "plans-a": ["too busy"], "plans-c": ["weak on phone"] } },
  });
  expect(pick.status(), await pick.text()).toBe(200);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("rejected options are off the canvas until Screens › Drafts is on, then at 60% with their Rejected chip", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  const frame = (id: string) => page.locator(`[data-frame="explore:${id}"]`);

  // 2. The winner is on the canvas; the losers are not.
  await expect(frame("plans-b")).toHaveCount(1, { timeout: 30_000 });
  await expect(frame("plans-a")).toHaveCount(0);
  await expect(frame("plans-c")).toHaveCount(0);
  await expect(page.getByTestId("editor-frame-rejected")).toHaveCount(0);

  // 3. Screens › Drafts brings them in, marked Rejected and drawn at 60%.
  await page.mouse.click(720, 450);
  await page.keyboard.press("ControlOrMeta+1");
  const panel = page.getByTestId("editor-panel");
  await expect(panel).toHaveAttribute("data-panel", "screens");
  await panel.getByTestId("screens-filter-drafts").click();
  await expect(panel.getByTestId("screens-filter-drafts")).toHaveAttribute("aria-pressed", "true");
  await expect(frame("plans-a")).toHaveCount(1, { timeout: 15_000 });
  await expect(frame("plans-c")).toHaveCount(1);
  const losers: [string, string][] = [
    ["plans-a", "too busy"],
    ["plans-c", "weak on phone"],
  ];
  for (const [id, why] of losers) {
    const chip = frame(id).getByTestId("editor-frame-rejected");
    await expect(chip).toHaveText("Rejected");
    const title = (await chip.getAttribute("title")) ?? "";
    expect(title).toContain(why);
    expect(title).not.toMatch(GIT_WORDS);
    const body = frame(id).getByTestId("editor-frame-body");
    await expect(body).toHaveClass(/ed-frame--rejected/);
    await expect.poll(() => body.evaluate((el) => getComputedStyle(el).opacity)).toBe("0.6");
  }
  // The winner is not faded and has no Rejected chip.
  await expect(frame("plans-b").getByTestId("editor-frame-rejected")).toHaveCount(0);
  await expect(frame("plans-b").getByTestId("editor-frame-body")).not.toHaveClass(/ed-frame--rejected/);
  // Drafts lists what it shows: the three options, losers included. A row's click flies to the frame.
  await expect(panel.getByRole("option", { name: /Plans page/ })).toHaveCount(3);
  await panel.getByRole("option", { name: /Stat first/ }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: info.outputPath("rejected-options-drafts-on.png") });

  // The filter outlives the panel: closing Screens keeps the losers on the canvas.
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  await expect(frame("plans-a")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("screens-filter-drafts")).toHaveAttribute("aria-pressed", "true");

  // 4. All: the losers leave again.
  await page.getByTestId("screens-filter-all").click();
  await expect(frame("plans-a")).toHaveCount(0, { timeout: 15_000 });
  await expect(frame("plans-c")).toHaveCount(0);
  await expect(frame("plans-b")).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("rejected-options-drafts-off.png") });
});
