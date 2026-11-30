// Playwright project `editor-draft-share` (derived from this file, see e2e/projects.mjs): Share in a draft file (#315;
// master doc › E14 SY-3 "Trust and explore (E15)", draft column: "Share a link (live or snapshot, no Pages or branch
// words)"; E15 FR-17; Decisions › Sharing and No git words). examples/ledgerly with the real daemon and the FakeAgent.
// The project is shown as a draft file by answering `/api/components` with no components (depth follows the file).
// The snapshot route is answered by the test, with the host's real wording (GitHub Pages notice, no-remote reason).
//   1. Draft file: the popover lists Live and Snapshot only, says "free" with no GitHub or Pages, keeps the public
//      warning in plain words, publishes, and shows the link.
//   2. Draft file with nowhere to publish: the reason is a plain sentence that points to Live only.
//   3. Repo file: unchanged, "GitHub Pages · free" and the Private link.
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};
// What a draft file never says (SY-3; Terms › Words the app doesn't use).
const HOSTING = /\b(GitHub|GitLab|Pages|repos?|repositor(y|ies)|remotes?)\b/i;
const GIT_WORDS = /\b(PRs?|MR|branch(es)?|commits?|pull|push|merge|rebase|diffs?)\b/i;
// The host's own notice (core PAGES_PUBLIC_NOTICE), as the daemon sends it.
const HOST_NOTICE =
  "A snapshot on GitHub Pages is public to anyone with the link, even from a private repo. It shows the frames you pick with sample data, never your data, session or keys.";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-draft-share-");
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

type Support = { ok: true; siteUrl: string } | { ok: false; reason: string; message: string };

/** Answers the snapshot route like the daemon would; returns the publishes it saw. */
async function snapshotRoute(page: Page, support: Support): Promise<Array<Record<string, unknown>>> {
  let acknowledged = false;
  const posts: Array<Record<string, unknown>> = [];
  await page.route("**/api/share/snapshot", async (route) => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: { support, publicAcknowledged: acknowledged, publicNotice: HOST_NOTICE } });
    const body = req.postDataJSON() as Record<string, unknown>;
    posts.push(body);
    if (body.publicAcknowledged) acknowledged = true;
    return route.fulfill({ json: { ok: true, url: `https://example.test/s/${posts.length}/` } });
  });
  return posts;
}

async function open(page: Page, draft: boolean): Promise<void> {
  if (draft) {
    await page.route("**/api/components", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ components: [] }) }));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
}

/** Everything the popover says, titles included (a tooltip is read too). */
async function allWords(page: Page): Promise<string> {
  const links = page.getByTestId("editor-share-links");
  const text = await links.innerText();
  const titles = await links.locator("[title]").evaluateAll((els) => els.map((e) => e.getAttribute("title") ?? "").join(" \n "));
  return `${text}\n${titles}`;
}

test("1. a draft file shares Live and Snapshot links with no GitHub, Pages or git words, and keeps the public warning", async ({ page }, info) => {
  test.setTimeout(90_000);
  const posts = await snapshotRoute(page, { ok: true, siteUrl: "https://example.test/" });
  await open(page, true);
  // The draft file's island says Make it real, not Send to dev (SY-3 Islands row): the depth really is draft.
  await expect(page.getByTestId("editor-handoff")).toHaveText(/Make it real/);
  await page.locator('[data-frame="s1"]').getByTestId("editor-frame-header").click();
  await page.getByTestId("editor-share").click();
  await expect(page.getByTestId("editor-share-links")).toBeVisible();
  await expect(page.getByTestId("editor-share-live")).toBeVisible();
  await expect(page.getByTestId("editor-share-snapshot")).toContainText("free");
  await expect(page.getByTestId("editor-share-private")).toHaveCount(0);
  let words = await allWords(page);
  expect(words).not.toMatch(HOSTING);
  expect(words).not.toMatch(GIT_WORDS);
  await page.screenshot({ path: info.outputPath("draft-share-popover.png") });

  await page.getByTestId("editor-share-snapshot").click();
  const notice = page.getByTestId("editor-share-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("anyone with the link can open it");
  await expect(notice).toContainText("public");
  expect(posts).toHaveLength(0);
  words = await allWords(page);
  expect(words).not.toMatch(HOSTING);
  expect(words).not.toMatch(GIT_WORDS);
  await page.screenshot({ path: info.outputPath("draft-share-notice.png") });

  await page.getByTestId("editor-share-notice-ok").click();
  await expect(page.getByTestId("editor-share-link")).toHaveValue("https://example.test/s/1/");
  expect(posts[0]).toMatchObject({ publicAcknowledged: true });
  expect(JSON.stringify(posts[0]?.frames)).toContain("/invoices");
  words = await allWords(page);
  expect(words).not.toMatch(HOSTING);
  await page.screenshot({ path: info.outputPath("draft-share-link.png") });
});

test("2. a draft file with nowhere to publish says so plainly and points to Live only", async ({ page }) => {
  test.setTimeout(90_000);
  await snapshotRoute(page, { ok: false, reason: "no-remote", message: "Snapshot links are served by GitHub Pages, and this project has no GitHub remote." });
  await open(page, true);
  await page.getByTestId("editor-share").click();
  await page.getByTestId("editor-share-snapshot").click();
  const error = page.getByTestId("editor-share-error");
  await expect(error).toHaveText("Snapshot links can't be published for this file yet. Live links still work.");
  const words = await allWords(page);
  expect(words).not.toMatch(HOSTING);
  expect(words).not.toMatch(/Private/);
});

test("3. a repo file is unchanged: GitHub Pages · free and the Private link", async ({ page }) => {
  test.setTimeout(90_000);
  await snapshotRoute(page, { ok: true, siteUrl: "https://example.test/" });
  await open(page, false);
  await expect(page.getByTestId("editor-handoff")).toHaveText(/Send to dev/);
  await page.getByTestId("editor-share").click();
  await expect(page.getByTestId("editor-share-snapshot")).toContainText("GitHub Pages · free");
  await expect(page.getByTestId("editor-share-private")).toBeVisible();
  await page.getByTestId("editor-share-snapshot").click();
  await expect(page.getByTestId("editor-share-notice")).toContainText("GitHub Pages");
});
