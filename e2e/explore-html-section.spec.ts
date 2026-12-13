// Make this ×3 on a shared HTML section (DX-14, #1601 AC1; master doc › C07-HtmlCss, PF-Explore, PM-Specs-DX). On a
// copy of the built-in html-css template with a third page (Story) added, with INSPA_AGENT=fake. The takes are made
// beside the <site-header> section through the explore-drafts route (the composer's ×3 sends the same ask):
//   1. Three takes A, B, C of components/site-header.html land as HTML (A.html), never TSX.
//   2. Pick B, Make it real: only the section's file changes, to B's HTML; all three pages' live frames show B's header.
//   3. ⌘Z restores the section byte-for-byte as one step.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const TEMPLATE = path.join(product, "templates", "html-css");
const SECTION = "components/site-header.html";
const PAGES = [
  { id: "s1", route: "/", label: "Home" },
  { id: "s2", route: "/pricing.html", label: "Pricing" },
  { id: "s3", route: "/story.html", label: "Story" },
];

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let original: Buffer;
let takeB = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-explore-html-section-", TEMPLATE);
  // A third page that includes the shared header, as C07's Juniper Tea has index, shop and story.
  const pricing = readFileSync(path.join(app, "pricing.html"), "utf8");
  writeFileSync(path.join(app, "story.html"), pricing.replace(/<h1([^>]*)>[^<]*<\/h1>/, "<h1$1>Story</h1>"));
  execFileSync("git", ["add", "story.html"], { cwd: app });
  execFileSync("git", ["commit", "-qm", "story page", "--no-gpg-sign"], {
    cwd: app,
  });
  original = readFileSync(path.join(app, SECTION));
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: PAGES.map((p, i) => ({
      ...p,
      viewport: "desktop",
      x: i * 1360,
      y: 0,
      w: 1280,
      h: 800,
    })),
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const headers = { origin: new URL(baseUrl).origin };
  const made = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
    headers,
    data: {
      prompt: "A bolder header",
      takes: 3,
      name: "header",
      parent: { route: "/", file: SECTION },
    },
    timeout: 150_000,
  });
  expect(made.status(), await made.text()).toBe(200);
  const explore = ((await made.json()) as { explore: Array<{ id: string; files?: string[] }> }).explore;
  expect(explore.map((e) => e.id)).toEqual(["header-a", "header-b", "header-c"]);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const api = (p: string) => new URL(p, baseUrl).toString();

test("×3 on <site-header> makes three HTML takes on the project's tokens", async ({ request }) => {
  const headers = { origin: new URL(baseUrl).origin };
  const takes: string[] = [];
  for (const id of ["header-a", "header-b", "header-c"]) {
    const got = await request.get(api(`/api/explore-drafts/${id}`), {
      headers,
    });
    expect(got.status(), await got.text()).toBe(200);
    const draft = (await got.json()) as {
      files?: Record<string, string>;
      draft?: { files?: Record<string, string> };
    };
    const files = draft.files ?? draft.draft?.files ?? {};
    expect(Object.keys(files).filter((f) => /^[A-Z]\.(tsx|html)$/.test(f))).toEqual(["A.html"]);
    const html = files["A.html"]!;
    // Still the section: plain HTML, its placeholder kept, no JSX.
    expect(html).toContain('class="site-header"');
    expect(html).toContain("{{brand}}");
    expect(html).not.toMatch(/style=\{\{/);
    // On the project's :root tokens (C07): the check pass snaps the take's colour onto one, no raw values left.
    expect(html).toMatch(/<header[^>]* style="[^"]*var\(--color-[\w-]+\)/);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    takes.push(html);
  }
  // Three different takes.
  expect(new Set(takes).size).toBe(3);
  takeB = takes[1]!;
  expect(takeB).toContain('data-inspa-edit="b"');
});

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(api("/"));
  await expect(page.getByTestId("editor-rail")).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Page `id`'s live frame: a frame is a live iframe only from 40% zoom and in the camera (E03, SH-3), so zoom to it (⇧2)
 * first, as editor-html-make-real.spec.ts does.
 */
async function live(page: Page, id: string) {
  const frame = page.locator(`[data-frame="${id}"]`);
  // Fit every frame (⇧1) so this one's header is on screen, out of any text field.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await frame.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+@");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", {
    timeout: 60_000,
  });
  return frame.locator("iframe").contentFrame();
}

test("pick B, Make it real: the section file is B, every page shows it, ⌘Z restores it", async ({ page }, info) => {
  test.setTimeout(180_000);
  const headers = { origin: new URL(baseUrl).origin };
  const before = git(app, "status", "--porcelain", "-uall");
  // The set on the canvas before the pick (polish evidence): three explore frames beside the pages, each a live preview
  // of the page it was asked from (Home) with its take in place of the section, nothing written to the project yet.
  await open(page);
  for (const id of ["header-a", "header-b", "header-c"])
    await expect(page.locator(`[data-frame="explore:${id}"]`)).toHaveCount(1, {
      timeout: 30_000,
    });
  for (const letter of ["a", "b", "c"]) {
    const doc = await live(page, `explore:header-${letter}`);
    await expect(doc.locator(`[data-inspa-take="site-header"] header.site-header[data-inspa-edit="${letter}"]`)).toHaveCount(1, { timeout: 30_000 });
    // The include's data-brand fills the take's {{brand}}; the rest of Home is the page as it is.
    await expect(doc.locator("header.site-header")).not.toContainText("{{brand}}");
    await expect(doc.locator("main")).toHaveCount(1);
  }
  expect(git(app, "status", "--porcelain", "-uall")).toBe(before);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  await page.screenshot({ path: info.outputPath("set.png") });
  const pick = await page.request.post(api("/api/explore-drafts/header-b/pick"), { headers, data: { losers: ["header-a", "header-c"] } });
  expect(pick.status(), await pick.text()).toBe(200);
  const real = await page.request.post(api("/api/explore-drafts/header-b/make-real"), { headers, data: { to: "route" } });
  expect(real.status(), await real.text()).toBe(200);
  const made = ((await real.json()) as { made: { files: string[] } }).made;
  expect(made.files).toEqual([SECTION]);

  // Only the section's file changed, to B's take.
  const after = git(app, "status", "--porcelain", "-uall");
  const added = after.split("\n").filter((l) => l && !before.split("\n").includes(l));
  expect(added.map((l) => l.trim().split(/\s+/).pop())).toEqual([SECTION]);
  expect(readFileSync(path.join(app, SECTION), "utf8")).toBe(takeB);

  // All three pages show B's header in their live frames.
  for (const p of PAGES) {
    const doc = await live(page, p.id);
    await expect(doc.locator('header.site-header[data-inspa-edit="b"]')).toHaveCount(1, { timeout: 30_000 });
    // Drawn from B's take as written: its style is the project's token.
    await expect(doc.locator("header.site-header")).toHaveAttribute("style", /var\(--color-/);
  }
  await page.screenshot({ path: info.outputPath("made-real.png") });

  // ⌘Z: one undo step puts the section back byte-for-byte.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() => readFileSync(path.join(app, SECTION)).equals(original), {
      timeout: 20_000,
    })
    .toBe(true);
  expect(git(app, "status", "--porcelain", "-uall")).toBe(before);
  for (const p of PAGES) {
    const doc = await live(page, p.id);
    await expect(doc.locator("header.site-header")).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(doc.locator('header.site-header[data-inspa-edit="b"]')).toHaveCount(0, { timeout: 30_000 });
  }
  await page.screenshot({ path: info.outputPath("undone.png") });
});
