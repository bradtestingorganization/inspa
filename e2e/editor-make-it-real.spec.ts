// Playwright project `editor-make-it-real` (derived from this file, see e2e/projects.mjs): depth follows the file (#722,
// FR-19; master doc > Decisions > Words, "Files, not modes"): the same canvas as a draft, a repo file and a repo file with
// "I ship code". (The blank draft's Make it real chip and its repo picker are gone with the old blank draft, E16.)
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-make-real-");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    flows: [],
    blankDrafts: [{ id: "d1", draft: "welcome", x: 1400, y: 0, w: 640, h: 480, items: [] }],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

// Acceptance 1, 3 and 4 (#722): one canvas at the three depths, driven by file facts (Decisions › "Files, not
// modes"), never by a switch. Layers show at every depth. A draft has Make it real and no terminal; a repo file
// has Send to dev and still no terminal; "I ship code" (Settings › General, per person) adds Open pull request and
// the terminal.
for (const at of [
  { name: "draft", repoLinked: false, ship: false, primary: "Make it real", terminal: false },
  { name: "repo", repoLinked: true, ship: false, primary: "Send to dev", terminal: false },
  { name: "repo-ship-code", repoLinked: true, ship: true, primary: "Open pull request", terminal: true },
] as const) {
  test(`depth follows the file: ${at.name}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.route("**/api/drafts/file", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: at.repoLinked }) }),
    );
    if (at.ship) await page.addInitScript(() => localStorage.setItem("inspa.editor.shipCode", "1"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-frame="bd:d1"]')).toHaveCount(1, { timeout: 30_000 });
    // V3-05: a repo file's primary is Send to dev (editor-handoff); a draft file's is Make it real (editor-make-real).
    const primaryId = at.repoLinked ? "editor-handoff" : "editor-make-real";
    const primary = page.getByTestId(primaryId);
    // The count of changes ready follows the word in a repo file.
    await expect(primary).toHaveText(new RegExp(`^${at.primary}\\d*$`), { timeout: 15_000 });
    await expect(page.getByRole("button", { name: /^Depth|^Simple$|^Pro$/ })).toHaveCount(0);
    // Layers show in every file, a draft too (Decisions › "Files, not modes"; MODE-Drafts).
    await expect(page.getByTestId("rail-layers")).toBeVisible();
    if (!at.ship) {
      for (const island of [primaryId, "editor-rail"]) expect(await page.getByTestId(island).innerText()).not.toMatch(GIT_WORDS);
    }
    await info.attach(`depth-${at.name}.png`, { body: await page.screenshot(), contentType: "image/png" });

    // V3-05 state 10: a draft file has no app, so no app status chip (and no terminal behind it).
    if (!at.repoLinked) {
      await expect(page.getByTestId("editor-app-state")).toHaveCount(0);
      return;
    }
    await page.getByTestId("editor-app-state").click();
    const pop = page.getByTestId("editor-status-pop");
    await expect(pop).toBeVisible();
    await expect(pop.getByRole("button", { name: "Open in terminal" })).toHaveCount(at.terminal ? 1 : 0);
    await info.attach(`depth-${at.name}-app-status.png`, { body: await page.screenshot(), contentType: "image/png" });
  });
}
