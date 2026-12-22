// Playwright project `editor-make-it-real` (derived from this file, see e2e/projects.mjs): the same canvas as a draft and
// as a repo file (#722).
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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

// The primary button follows the file's facts, never a switch: a draft is made real, a repo file gets a pull request.
for (const at of [
  { name: "draft", repoLinked: false, primary: "Make it real", testId: "editor-make-real" },
  { name: "repo", repoLinked: true, primary: "Create PR", testId: "editor-handoff" },
] as const) {
  test(`the button follows the file: ${at.name}`, async ({ page }) => {
    await page.route("**/api/drafts/file", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: at.repoLinked }) }),
    );
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.locator('[data-frame="bd:d1"]')).toHaveCount(1, { timeout: 30_000 });
    // The count of changes ready follows the word in a repo file.
    await expect(page.getByTestId(at.testId)).toHaveText(new RegExp(`^${at.primary}\\d*$`), { timeout: 15_000 });
    await expect(page.locator('[data-testid="editor-make-real"], [data-testid="editor-handoff"]')).toHaveCount(1);
  });
}
