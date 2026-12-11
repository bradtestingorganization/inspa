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
//   5. An explore set of three (DX-3, #1197; master doc › PF-Explore 03 Crit): Share › Snapshot sends the three as
//      drafts at their harness pages; each is shot through the real daemon's shot endpoint and the snapshot's viewer
//      (core's, as published) opens with three lo-fi options side by side. No git or host words on the way.
// A draft file's popover has no Session rules row either (test 1): guest approval is the Cloud extension's.
// Screenshots go to test-results/editor-draft-share-shots and the video to editor-draft-share-video.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assembleSnapshot } from "@inspa/core";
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

const SET = ["a", "b", "c"] as const;

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-draft-share-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  // An explore set of three beside Invoices (what Make this ×3 lands), each with a button the crit talks about.
  for (const t of SET) {
    const res = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
      headers: { origin: new URL(baseUrl).origin },
      data: {
        name: `crit-${t}`,
        parent: { route: "/invoices" },
        intent: { asked: `Option ${t.toUpperCase()}` },
        files: {
          "A.tsx": `export default function Crit${t.toUpperCase()}() { return <main data-draft="crit-${t}"><h1>Invoices ${t.toUpperCase()}</h1><button data-inspa-id="pay">Pay now</button></main>; }\n`,
        },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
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
  // The explore set (test 5) is on this canvas too, and lands after the screen: wait on the screen itself.
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1, { timeout: 30_000 });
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

test("5. an explore set of three: Share › Snapshot sends three drafts and the link opens with three lo-fi options", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const posts = await snapshotRoute(page, { ok: true, siteUrl: "https://example.test/" });
  await open(page, true);
  const frames = SET.map((t) => page.locator(`[data-frame="explore:crit-${t}"]`));
  for (const f of frames) await expect(f).toHaveCount(1, { timeout: 30_000 });
  // Each explore frame shows its harness page before it can be shared.
  for (const f of frames) await expect(f.locator("iframe.ed-app")).toHaveCount(1, { timeout: 30_000 });
  // Fit all (⇧1), then move the canvas down so the set sits above the composer, and pick the three.
  await page.keyboard.press("Shift+Digit1");
  await page.waitForTimeout(400);
  const box = (await frames[0]!.boundingBox())!;
  const composer = (await page.getByTestId("composer-wrap").boundingBox())!;
  if (box.y + box.height > composer.y - 20) {
    await page.mouse.move(720, 450);
    await page.mouse.wheel(0, box.y + box.height - composer.y + 80);
    await page.waitForTimeout(300);
  }
  await frames[0]!.getByTestId("editor-frame-header").click({ position: { x: 30, y: 8 } });
  for (const f of frames.slice(1)) await f.getByTestId("editor-frame-header").click({ position: { x: 30, y: 8 }, modifiers: ["Shift"] });
  await page.getByTestId("editor-share").click();
  await expect(page.getByTestId("editor-share-snapshot")).toHaveAttribute("title", /3 drafts/);
  let words = await allWords(page);
  expect(words).not.toMatch(HOSTING);
  expect(words).not.toMatch(GIT_WORDS);
  await page.screenshot({ path: info.outputPath("explore-set-share-popover.png") });
  await page.getByTestId("editor-share-snapshot").click();
  await page.getByTestId("editor-share-notice-ok").click();
  await expect(page.getByTestId("editor-share-link")).toBeVisible();
  words = await allWords(page);
  expect(words).not.toMatch(HOSTING);
  expect(words).not.toMatch(GIT_WORDS);
  const post = posts.at(-1)! as { frames: unknown[]; drafts: Array<{ id: string; name: string; route: string; width: number; height: number }> };
  expect(post.frames).toEqual([]);
  expect(post.drafts.map((d) => d.id)).toEqual(SET.map((t) => `explore-crit-${t}`));
  for (const d of post.drafts) expect(d.route).toMatch(/^\/__inspa\/component\?/);

  // What the host does with them (cli share-snapshot-api): a picture of each harness page from the shot endpoint, then
  // core's snapshot files. The pictures come from the real daemon here; only the push to the Pages site is left out.
  const shots = [];
  for (const d of post.drafts) {
    const q = new URLSearchParams({ route: d.route, w: String(d.width), h: String(d.height) });
    const res = await page.request.get(new URL(`/api/canvas/shot?${q}`, baseUrl).toString(), { timeout: 90_000 });
    expect(res.status(), `shot of ${d.id}`).toBe(200);
    shots.push({ id: d.id, name: d.name, png: Buffer.from(await res.body()), width: d.width, height: d.height });
  }
  const files = assembleSnapshot({
    record: { id: "crit0000", title: "Crit", createdAt: new Date().toISOString(), frames: [] },
    app: [{ path: "index.html", data: "<!doctype html><html><head></head><body></body></html>" }],
    drafts: shots,
  });
  const site = mkdtempSync(join(tmpdir(), "inspa-crit-site-"));
  for (const f of files) {
    mkdirSync(join(site, f.path, ".."), { recursive: true });
    writeFileSync(join(site, f.path), f.data);
  }
  const guest = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await guest.goto(pathToFileURL(join(site, "index.html")).toString());
  const options = guest.locator("figure.lofi");
  await expect(options).toHaveCount(3);
  await expect(options.locator("figcaption")).toHaveText(SET.map((t) => new RegExp(`Option ${t.toUpperCase()}`)));
  for (let i = 0; i < 3; i++) await expect(options.nth(i).locator("img")).toHaveJSProperty("complete", true);
  expect(
    await options
      .nth(0)
      .locator("img")
      .evaluate((img) => getComputedStyle(img).filter),
  ).toContain("grayscale");
  // Side by side: the three share one row at this width.
  const tops = await options.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  expect(await guest.locator("body").innerText()).not.toMatch(HOSTING);
  await guest.screenshot({ path: info.outputPath("explore-set-snapshot.png"), fullPage: true });
  await guest.close();
});

test("6. a note on option B's button comes back on B's frame, and Include my notes shows it read-only on the snapshot", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const posts = await snapshotRoute(page, { ok: true, siteUrl: "https://example.test/" });
  await open(page, true);
  const frames = SET.map((t) => page.locator(`[data-frame="explore:crit-${t}"]`));
  for (const f of frames) await expect(f.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const b = frames[1]!;
  const bApp = b.locator("iframe.ed-app");
  await expect(page.frameLocator('[data-frame="explore:crit-b"] iframe.ed-app').locator("button")).toBeVisible({ timeout: 30_000 });
  // The overlay runs in an explore draft's page (overlay=1): hover B's button, select it, and pin a note from the
  // selection bar's Comment, the way the designer does.
  const bBtn = page.frameLocator('[data-frame="explore:crit-b"] iframe.ed-app').locator("button").first();
  const btnAt = async () => {
    const f = await bApp.evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await bBtn.evaluate((el) => {
      const x = el.getBoundingClientRect();
      return { x: x.left, y: x.top, w: x.width, h: x.height };
    });
    return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, w: r.w * f.k, h: r.h * f.k };
  };
  let c = await btnAt();
  await expect
    .poll(async () => {
      await page.waitForTimeout(120);
      const d = await btnAt();
      const moved = Math.hypot(d.x - c.x, d.y - c.y);
      c = d;
      return moved;
    })
    .toBeLessThan(0.5);
  await page.keyboard.down("Control");
  await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2);
  await expect(page.getByTestId("editor-hover")).toBeVisible({ timeout: 15_000 });
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await page.getByTestId("editor-selbar-comment").click();
  const box = page.getByTestId("comment-inline");
  await expect(box).toBeVisible();
  await box.getByRole("textbox").fill("Pay now reads as a link: make it the primary button");
  await page.keyboard.press("Enter");
  await expect(box).toHaveCount(0, { timeout: 20_000 });
  const bSrc = new URL((await bApp.getAttribute("src"))!);
  const route = `${bSrc.pathname}${bSrc.search}`;
  await page.reload();
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("editor-make-real")).toHaveText(/Make it real/, { timeout: 15_000 });
  await page.keyboard.press("Shift+Digit1");
  await page.waitForTimeout(600);
  // The pin sits on B's button, inside B's frame, not on A's or on the Invoices screen.
  const pin = page.getByTestId("comment-pin");
  await expect(pin).toHaveCount(1);
  await expect(pin).toBeVisible();
  const at = (await pin.boundingBox())!;
  const bBox = (await b.boundingBox())!;
  const aBox = (await frames[0]!.boundingBox())!;
  const centreX = at.x + at.width / 2;
  expect(centreX).toBeGreaterThanOrEqual(bBox.x - 4);
  expect(centreX).toBeLessThanOrEqual(bBox.x + bBox.width);
  expect(centreX).toBeGreaterThan(aBox.x + aBox.width);
  expect(at.y + at.height).toBeGreaterThanOrEqual(bBox.y - 4);
  expect(at.y).toBeLessThanOrEqual(bBox.y + bBox.height);
  // On the button itself, not at the frame's corner.
  const btn = await btnAt();
  expect(Math.abs(at.x + at.width / 2 - btn.x)).toBeLessThan(40);
  expect(Math.abs(at.y + at.height / 2 - btn.y)).toBeLessThan(40);
  // It was saved against B's own page, so it comes back onto B after a reload too.
  const notes = (await (await page.request.get(new URL("/api/session/notes", baseUrl).toString())).json()) as {
    notes: Array<{ route?: string; src: string }>;
  };
  expect(notes.notes.at(-1)!.route).toBe(route);
  await page.screenshot({ path: info.outputPath("draft-note-on-b.png") });

  // Share › Include my notes › Snapshot: B goes with its note, read-only.
  await page.getByTestId("editor-share").click();
  const toggle = page.getByTestId("editor-share-notes-toggle");
  await expect(toggle).toBeVisible();
  const words = await allWords(page);
  expect(words).toContain("Include my notes");
  expect(words).not.toMatch(HOSTING);
  expect(words).not.toMatch(GIT_WORDS);
  await toggle.check();
  await page.screenshot({ path: info.outputPath("share-include-notes.png") });
  await page.getByTestId("editor-share-snapshot").click();
  await page.getByTestId("editor-share-notice-ok").click();
  await expect(page.getByTestId("editor-share-link")).toBeVisible();
  const post = posts.at(-1)! as {
    drafts: Array<{ id: string; name: string; route: string; width: number; height: number; notes?: Array<{ n: number; text: string; x: number; y: number }> }>;
  };
  const sent = post.drafts.find((d) => d.id === "explore-crit-b")!;
  expect(sent.notes).toHaveLength(1);
  expect(sent.notes![0]!.text).toMatch(/Pay now reads as a link/);
  for (const d of post.drafts.filter((d) => d.id !== "explore-crit-b")) expect(d.notes).toBeUndefined();

  // The host's part, as in test 5: real shots, core's files, opened as a guest.
  const shots = [];
  for (const d of post.drafts) {
    const q = new URLSearchParams({ route: d.route, w: String(d.width), h: String(d.height) });
    const res = await page.request.get(new URL(`/api/canvas/shot?${q}`, baseUrl).toString(), { timeout: 90_000 });
    expect(res.status(), `shot of ${d.id}`).toBe(200);
    shots.push({ id: d.id, name: d.name, png: Buffer.from(await res.body()), width: d.width, height: d.height, ...(d.notes ? { notes: d.notes } : {}) });
  }
  const files = assembleSnapshot({
    record: { id: "crit0001", title: "Crit", createdAt: new Date().toISOString(), frames: [] },
    app: [{ path: "index.html", data: "<!doctype html><html><head></head><body></body></html>" }],
    drafts: shots,
  });
  const site = mkdtempSync(join(tmpdir(), "inspa-crit-notes-"));
  for (const f of files) {
    mkdirSync(join(site, f.path, ".."), { recursive: true });
    writeFileSync(join(site, f.path), f.data);
  }
  const guest = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await guest.goto(pathToFileURL(join(site, "index.html")).toString());
  const optB = guest.locator('figure.lofi[data-draft="explore-crit-b"]');
  await expect(optB.locator(".pin")).toHaveText("1");
  await expect(optB.locator(".notes li")).toHaveText(/Pay now reads as a link/);
  await expect(guest.locator(".pin")).toHaveCount(1);
  // The pin sits on B's picture (at its corner while the editor has no element boxes for an explore draft).
  const img = (await optB.locator("img").boundingBox())!;
  const gp = (await optB.locator(".pin").boundingBox())!;
  expect(gp.x).toBeGreaterThan(img.x - 10);
  expect(gp.x).toBeLessThan(img.x + img.width);
  expect(gp.y + gp.height).toBeGreaterThanOrEqual(img.y - 1);
  expect(gp.y).toBeLessThan(img.y + img.height);
  // Read-only: nothing on the page takes a comment.
  await expect(guest.locator("form, textarea, input, button")).toHaveCount(0);
  await guest.screenshot({ path: info.outputPath("explore-set-snapshot-notes.png"), fullPage: true });
  await guest.close();
});
