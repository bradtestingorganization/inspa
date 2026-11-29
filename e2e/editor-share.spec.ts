// The new editor's Share link (#586, master doc › E15 FR-17, E07 SH-16, Decisions › Sharing) on examples/ledgerly,
// behind `?editor=2`:
//   1. Share shows Live, Snapshot (GitHub Pages · free) and Private (Cloud) links, with no git words.
//   2. Snapshot on a selected frame asks the one-time "public by URL" notice, then calls the snapshot route and shows
//      the link; Copy puts it on the clipboard. A second snapshot of the same project doesn't ask again.
//   3. The composer's connect button ("Manage agents" when an agent is connected) opens Settings on Connections.
// The snapshot route is answered here with page.route, so nothing builds, pushes or calls GitHub. Screenshots of the
// popover in both themes go to the test's output folder (the polish pass); INSPA_E2E_VIDEO=1 records a video.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2"] }],
};
const NOTICE = "A GitHub Pages site is public to anyone with the link, even from a private project.";
const LINK = "https://acme.github.io/ledgerly/s/k3f9/";
const GIT = /\b(PRs?|MRs?|branch(es)?|commits?|push(ed)?|pull|merge|rebase|diff)\b/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-share-");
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

/** A fake /api/share/snapshot: the notice is remembered once accepted, as the daemon's .inspa/share.json does. */
async function fakeSnapshotRoute(page: Page) {
  const state = { acknowledged: false, posts: [] as Array<Record<string, unknown>> };
  await page.route("**/api/share/snapshot", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      await route.fulfill({
        json: {
          support: { ok: true, siteUrl: "https://acme.github.io/ledgerly/" },
          publicAcknowledged: state.acknowledged,
          publicNotice: NOTICE,
          repo: { owner: "acme", repo: "ledgerly" },
          githubSignedIn: true,
        },
      });
      return;
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    state.posts.push(body);
    if (body.publicAcknowledged) state.acknowledged = true;
    if (!state.acknowledged) {
      await route.fulfill({ json: { ok: false, reason: "public-unacknowledged", message: NOTICE } });
      return;
    }
    await route.fulfill({
      json: {
        ok: true,
        id: "k3f9",
        url: LINK,
        files: 12,
        bytes: 40_000,
        ms: 900,
        commit: "c0ffee",
        branch: "inspa-pages",
        pruned: [],
        siteBytes: 40_000,
        fixturesLeftOut: 0,
      },
    });
  });
  return state;
}

async function open(page: Page, theme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
}

test("Share › Snapshot on a frame asks the public notice once, calls the snapshot route and shows the link", async ({ page, context }, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const state = await fakeSnapshotRoute(page);
  await open(page);
  // Select the Invoices frame (a click on its header), then Share.
  await page.getByRole("group", { name: /^Invoices, / }).click();
  await expect(page.locator('[data-testid="editor-frame"][data-selected]')).toHaveCount(1);
  await page.getByTestId("editor-share").click();
  const pop = page.getByTestId("editor-share-pop");
  await expect(pop).toBeVisible();
  await expect(page.getByTestId("editor-share-live")).toContainText("Live link");
  await expect(page.getByTestId("editor-share-snapshot")).toContainText("GitHub Pages · free");
  await expect(page.getByTestId("editor-share-private")).toContainText("Cloud");
  expect((await pop.textContent()) ?? "").not.toMatch(GIT);

  await page.getByTestId("editor-share-snapshot").click();
  await expect(page.getByTestId("editor-share-notice")).toContainText("public to anyone with the link");
  expect(state.posts).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("share-notice-light.png") });
  await page.getByTestId("editor-share-notice-ok").click();
  await expect(page.getByTestId("editor-share-link")).toHaveValue(LINK);
  expect(state.posts).toHaveLength(1);
  expect(state.posts[0]).toMatchObject({
    title: "Invoices",
    publicAcknowledged: true,
    frames: [{ name: "Invoices", route: "/invoices", width: 1280, height: 800 }],
  });
  await page.getByTestId("editor-share-link-copy").click();
  await expect(page.getByTestId("editor-share-link-copy")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINK);
  expect((await pop.textContent()) ?? "").not.toMatch(GIT);
  await page.screenshot({ path: info.outputPath("share-link-light.png") });

  // A second snapshot of the same project: no notice.
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await page.getByTestId("editor-share").click();
  await page.getByTestId("editor-share-snapshot").click();
  await expect(page.getByTestId("editor-share-link")).toHaveValue(LINK);
  await expect(page.getByTestId("editor-share-notice")).toHaveCount(0);
  expect(state.posts).toHaveLength(2);
  expect(state.posts[1]?.publicAcknowledged).toBeUndefined();
});

test("Share popover in dark, with the notice", async ({ page }, info) => {
  await fakeSnapshotRoute(page);
  await open(page, "dark");
  await page.getByTestId("editor-share").click();
  await expect(page.getByTestId("editor-share-pop")).toBeVisible();
  await page.screenshot({ path: info.outputPath("share-pop-dark.png") });
  await page.getByTestId("editor-share-snapshot").click();
  await expect(page.getByTestId("editor-share-notice")).toBeVisible();
  await page.screenshot({ path: info.outputPath("share-notice-dark.png") });
  await page.getByTestId("editor-share-notice-cancel").click();
  await expect(page.getByTestId("editor-share-notice")).toHaveCount(0);
});

test("the composer's agent chip › Connect another agent opens Settings on Connections", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("composer-agent").click();
  await page.getByTestId("composer-agent-connect").click();
  await expect(page.getByTestId("editor-settings-connections")).toBeVisible();
  await expect(page.getByTestId("editor-settings-tab-connections")).toHaveAttribute("aria-current", "page");
});
