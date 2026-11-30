// Playwright project `editor-decisions` (derived from this file, see e2e/projects.mjs): the new editor's Decisions
// panel (#687; master doc › E15 Trust › PN-10, SY-7 slice 5) on examples/ledgerly, over the real
// daemon's `GET /api/decisions`:
//   1. ⌘6 opens the Decisions panel; a pick made through the real pick route shows its chosen take and why, the
//      takes it beat with a Rejected chip, the criteria and the votes with their reasons.
//   2. Searching a word from the reason finds it (sent per key), a word that isn't there shows "No picks match".
//   3. No git words in the panel.
// Screenshots (light and dark) go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-decisions-");
  seedWorkspace(app, WORKSPACE);
  // A screen draft with three takes, as + New screen and ×3 leave it.
  const dir = path.join(app, "inspa", "drafts", "overdue");
  mkdirSync(dir, { recursive: true });
  for (const l of ["A", "B", "C"]) writeFileSync(path.join(dir, `${l}.tsx`), `export default function T() { return <main>${l}</main>; }\n`);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const res = await request.post(new URL("/api/prototypes/pick", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: {
      slug: "overdue",
      take: "B",
      why: "the tint reads from across the room",
      rejected: { A: "too quiet" },
      criteria: ["scannability"],
      votes: [
        { letter: "B", who: "Sam", reason: "scans fastest" },
        { letter: "A", who: "Priya" },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(200);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page, theme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  // A click in the middle of the window gives the page the keyboard. The editor is a fixed layer, so <body> has no box
  // of its own to click (the classic shell's stylesheet sized it): click the point itself.
  await page.mouse.click(720, 450);
  await page.keyboard.press("ControlOrMeta+7");
  const panel = page.getByTestId("editor-panel");
  await expect(panel).toHaveAttribute("data-panel", "decisions");
  return panel;
}

test("⌘7 shows the pick with its take, why, losers, criteria and votes; search finds it by its reason", async ({ page }, info) => {
  const panel = await open(page);
  const row = panel.getByTestId("decision-row");
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("decision-why")).toHaveText("the tint reads from across the room");
  await expect(row.getByTestId("decision-rejected").first()).toHaveText("Rejected");
  await expect(row.getByTestId("decision-loser-reason").first()).toHaveText("too quiet");
  await expect(row.getByTestId("decision-criteria")).toHaveText("Picked for: scannability");
  await expect(row.getByTestId("decision-votes")).toContainText('B · Sam: "scans fastest"');
  await page.waitForTimeout(300); // the panel's 220 ms entry has settled
  await page.screenshot({ path: info.outputPath("decisions-light.png") });

  const search = panel.getByTestId("decisions-search");
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/decisions")) sent.push(new URL(r.url()).search);
  });
  await search.pressSequentially("acros");
  await expect(row).toHaveCount(1);
  expect(sent).toContain("?q=acros");
  await search.fill("zebra");
  await expect(panel.getByTestId("decisions-empty")).toContainText("No picks match");
  await search.fill("");
  await expect(row).toHaveCount(1);
  // SY-6: under 50 ms per key once the index is warm. Each key's best of 3 round trips (#322): one sample read
  // 51 ms on a loaded CI runner (run 46311586820: 17, 20, 51, 23) and 10 to 17 ms on its retry, so a single
  // round trip measures the runner's scheduler. A slow search is slow on all three and still fails.
  const times: number[] = [];
  for (const q of ["t", "ti", "tin", "tint"]) {
    let fastest = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const r = await page.request.get(new URL(`/api/decisions?q=${q}`, baseUrl).toString());
      fastest = Math.min(fastest, performance.now() - t0);
      expect(r.status()).toBe(200);
    }
    times.push(fastest);
  }
  const shown = times.map((t) => t.toFixed(1)).join(", ");
  info.annotations.push({ type: "per-key ms", description: shown });
  console.log(`decisions per-key ms (best of 3): ${shown}`);
  expect(Math.max(...times)).toBeLessThan(50);
  expect(await panel.textContent()).not.toMatch(/\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i);
});

test("dark theme", async ({ page }, info) => {
  const panel = await open(page, "dark");
  await expect(panel.getByTestId("decision-row")).toHaveCount(1);
  await page.waitForTimeout(300); // the panel's 220 ms entry has settled
  await page.screenshot({ path: info.outputPath("decisions-dark.png") });
});
