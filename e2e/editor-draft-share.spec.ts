// Playwright project `editor-draft-share` (derived from this file, see e2e/projects.mjs): Share in a draft file (#315;
// master doc › E14 SY-3 "Trust and explore (E15)", draft column: "Share a link (live or snapshot, no Pages or branch
// words)"; E15 FR-17; Decisions › Sharing and No git words). examples/ledgerly with the real daemon and the FakeAgent.
// Depth follows the file (#722): the demo copy is a git repo, so a draft file is shown by answering `/api/drafts/file`
// with no repo linked, and a repo file by answering it linked (deterministic whatever the copy sits in).
// The snapshot route is answered by the test, with the host's real wording (GitHub Pages notice, no-remote reason).
//   1. Draft file: the popover lists Live and Snapshot only, says "free" with no GitHub or Pages, keeps the public
//      warning in plain words, publishes, and shows the link.
//   2. Draft file with nowhere to publish: the reason is a plain sentence that points to Live only.
//   3. Polish: light and dark, 1x and 2x, reduced motion, a video, no long task over 50 ms, rows at least 24 px.
//   4. Repo file: unchanged, "GitHub Pages · free", the Private link and Session rules.
// A draft file's popover has no Session rules row either (test 1): guest approval is the Cloud extension's.
// Screenshots go to test-results/editor-draft-share-shots and the video to editor-draft-share-video.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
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
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: !draft }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the editor shows it.
  await expect(page.getByTestId(draft ? "editor-make-real" : "editor-handoff")).toHaveText(draft ? /Make it real/ : /Send to dev/, { timeout: 15_000 });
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
  await expect(page.getByTestId("editor-make-real")).toHaveText(/Make it real/);
  await page.locator('[data-frame="s1"]').getByTestId("editor-frame-header").click();
  await page.getByTestId("editor-share").click();
  await expect(page.getByTestId("editor-share-links")).toBeVisible();
  await expect(page.getByTestId("editor-share-live")).toBeVisible();
  await expect(page.getByTestId("editor-share-snapshot")).toContainText("free");
  await expect(page.getByTestId("editor-share-private")).toHaveCount(0);
  // No Session rules (approve guest runs) in a draft file: Share is a link only (SY-3; Decisions › Cloud code).
  await expect(page.getByTestId("editor-share-rules")).toHaveCount(0);
  await expect(page.getByTestId("editor-share-pop")).not.toContainText("Session rules");
  await expect(page.getByTestId("editor-share-copy")).toBeVisible();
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

test("3. polish: the draft file's Share popover in light and dark, at 1x and 2x, with reduced motion and no long tasks", async ({ browser }) => {
  test.setTimeout(120_000);
  const out = join("test-results", "editor-draft-share-shots");
  const runs = [
    { name: "light-1x", theme: "light", scale: 1, motion: "no-preference", video: true },
    { name: "dark-2x", theme: "dark", scale: 2, motion: "no-preference", video: false },
    { name: "light-reduced", theme: "light", scale: 1, motion: "reduce", video: false },
  ] as const;
  for (const r of runs) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: r.scale,
      reducedMotion: r.motion,
      ...(r.video ? { recordVideo: { dir: join("test-results", "editor-draft-share-video"), size: { width: 1440, height: 900 } } } : {}),
    });
    const page = await context.newPage();
    await snapshotRoute(page, { ok: true, siteUrl: "https://example.test/" });
    await open(page, true);
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), r.theme);
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[] };
      w.__long = [];
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(e.duration))).observe({ type: "longtask", buffered: false });
    });
    // Let the app's frame finish loading first: its start-up is not the popover's cost.
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, `before-${r.name}.png`) });
    // Long tasks are counted from each click until its result shows (and the 300 ms after), never during a screenshot.
    const long: number[] = [];
    const measure = async (act: () => Promise<void>) => {
      await page.evaluate(() => {
        (window as unknown as { __long: number[] }).__long = [];
      });
      await act();
      await page.waitForTimeout(300);
      long.push(...(await page.evaluate(() => (window as unknown as { __long: number[] }).__long)));
    };
    await measure(async () => {
      await page.getByTestId("editor-share").hover();
      await page.getByTestId("editor-share").click();
      await expect(page.getByTestId("editor-share-links")).toBeVisible();
    });
    await page.screenshot({ path: join(out, `popover-${r.name}.png`) });
    await measure(async () => {
      await page.getByTestId("editor-share-snapshot").hover();
      await page.getByTestId("editor-share-snapshot").click();
      await expect(page.getByTestId("editor-share-notice")).toBeVisible();
    });
    await page.screenshot({ path: join(out, `notice-${r.name}.png`) });
    await measure(async () => {
      await page.getByTestId("editor-share-notice-ok").click();
      await expect(page.getByTestId("editor-share-link")).toBeVisible();
    });
    await page.screenshot({ path: join(out, `link-${r.name}.png`) });
    // Timing is noise on CI's loaded runners (INSPA_E2E_SKIP_PERF, as the perf spec): recorded there, asserted locally.
    test.info().annotations.push({ type: "long tasks", description: `${r.name}: ${JSON.stringify(long.map(Math.round))}` });
    if (!process.env.INSPA_E2E_SKIP_PERF)
      expect(
        long.filter((d) => d > 50),
        `long tasks while sharing (${r.name})`,
      ).toEqual([]);
    // Hit targets: every row is at least 24 px tall (docs/polish.md).
    for (const id of ["editor-share-live", "editor-share-snapshot"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(24);
    }
    await context.close();
  }
});

test("4. a repo file is unchanged: GitHub Pages · free and the Private link", async ({ page }) => {
  test.setTimeout(90_000);
  await snapshotRoute(page, { ok: true, siteUrl: "https://example.test/" });
  await open(page, false);
  await expect(page.getByTestId("editor-handoff")).toHaveText(/Send to dev/);
  await page.getByTestId("editor-share").click();
  await expect(page.getByTestId("editor-share-snapshot")).toContainText("GitHub Pages · free");
  await expect(page.getByTestId("editor-share-private")).toBeVisible();
  await expect(page.getByTestId("editor-share-rules")).toHaveText(/Session rules/);
  await page.getByTestId("editor-share-snapshot").click();
  await expect(page.getByTestId("editor-share-notice")).toContainText("GitHub Pages");
});
