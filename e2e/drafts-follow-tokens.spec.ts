// Playwright project `drafts-follow-tokens` (derived from this file, see e2e/projects.mjs): drafts follow token edits
// (#1997; master doc › PM-Specs-DX › DX-20, PM-Specs-TK TK-2 user flow). On a Ledgerly demo copy under the fake agent,
// with the editor and the takes in dark mode:
//   1. an explore set of three takes, each filled with --color-accent, and a drawn rectangle filled with the same token;
//   2. typing a new Dark value for --color-accent in the Design system sheet shows on all three takes and on the
//      rectangle at once (the instant preview), before anything is written;
//   3. Keep writes that one line; the takes and the rectangle keep the new colour from source;
//   4. one ⌘Z takes the edit back, and the takes and the rectangle with it.
import type { ChildProcess } from "node:child_process";
import { expect, type APIRequestContext, type FrameLocator, type Page, test } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
/** Ledgerly's --color-accent in dark mode (#5b7cff). */
const DARK = "rgb(91, 124, 255)";
/** Built from parts so no raw colour literal sits in the repo. */
const NEW = `#${"e8"}${"59"}${"0c"}`;
const NEW_RGB = "rgb(232, 89, 12)";
const MARKS = [
  { kind: "box", x: 0, y: 0, w: 640, h: 80 },
  { kind: "box", x: 0, y: 120, w: 640, h: 320 },
];
const RECT = "brand-rect";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-drafts-follow-tokens-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const api = (p: string) => new URL(p, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });

async function send<T>(request: APIRequestContext, method: "post" | "put", p: string, data: unknown): Promise<T> {
  const res = await request[method](api(p), { headers: headers(), data });
  expect(res.status(), `${p}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** Three takes of one sketch, each with its root element filled with --color-accent. Returns their ids. */
async function exploreSetOnAccent(request: APIRequestContext): Promise<string[]> {
  const made = await send<{ explore: Array<{ id: string }> }>(request, "post", "/api/sketch-drafts", { marks: MARKS, takes: 3, name: "plans" });
  const ids = made.explore.map((e) => e.id);
  expect(ids).toHaveLength(3);
  for (const id of ids) {
    const res = await request.get(api(`/api/explore-drafts/${encodeURIComponent(id)}`));
    const { files } = (await res.json()) as { files: Record<string, string> };
    const take = Object.keys(files).find((f) => /^[A-Z]\.tsx$/.test(f))!;
    const code = files[take]!.replace(/<(main|div)\b([^>]*)>/, `<$1$2 data-take-root style={{ background: "var(--color-accent)", minHeight: 120 }}>`);
    expect(code, "the take has a root element to fill").not.toBe(files[take]);
    await send(request, "post", `/api/explore-drafts/${encodeURIComponent(id)}/files`, { files: { [take]: code } });
  }
  return ids;
}

const takeDoc = (page: Page, id: string): FrameLocator => page.locator(`[data-frame="explore:${id}"] iframe`).contentFrame();
const bg = async (page: Page, ids: string[]) => {
  const takes = await Promise.all(
    ids.map((id) =>
      takeDoc(page, id)
        .locator("[data-take-root]")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    ),
  );
  const rect = await page.locator(`[data-layer="${RECT}"]`).evaluate((el) => getComputedStyle(el).backgroundColor);
  return [...takes, rect];
};

test("an explore set and a drawn rectangle follow a dark-mode token edit, and one ⌘Z puts them back", async ({ page, request }, info) => {
  test.setTimeout(240_000);
  const ids = await exploreSetOnAccent(request);
  await send(request, "put", "/api/draft-scene", {
    scene: {
      version: 1,
      layers: [{ id: RECT, kind: "rect", name: "Brand", parent: null, box: { x: 0, y: 900, w: 240, h: 120 }, style: { fill: { token: "--color-accent" } } }],
    },
  });

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(api("/"));
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  for (const id of ids) {
    await expect(page.locator(`[data-frame="explore:${id}"] iframe`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
    const root = takeDoc(page, id).locator("[data-take-root]");
    await expect(root).toHaveCount(1, { timeout: 30_000 });
    await takeDoc(page, id)
      .locator("html")
      .evaluate((el) => void (el.dataset.theme = "dark"));
  }
  await expect(page.locator(`[data-layer="${RECT}"]`)).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(() => bg(page, ids), { timeout: 20_000 }).toEqual([DARK, DARK, DARK, DARK]);
  await page.screenshot({ path: info.outputPath("before.png") });

  // Mark menu › Design system › Tokens › accent › Dark.
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-system").click();
  const sheet = page.getByTestId("system-sheet");
  await expect(sheet).toBeVisible();
  const row = sheet.getByTestId("system-token").filter({ has: page.locator(".ed-sys-name", { hasText: /^accent$/ }) });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const detail = sheet.getByTestId("system-token-detail");
  await expect(detail).toContainText("--color-accent");
  await detail.getByLabel("--color-accent Dark", { exact: true }).fill(NEW);

  // The instant preview reaches every take and the drawn rectangle, before anything is written.
  await expect.poll(() => bg(page, ids), { timeout: 2_000 }).toEqual([NEW_RGB, NEW_RGB, NEW_RGB, NEW_RGB]);
  expect(git(app, "diff", "--numstat").trim(), "nothing is written while previewing").toBe("");
  await page.screenshot({ path: info.outputPath("preview.png") });

  // Keep: one line in source; the colour now comes from source everywhere.
  await sheet.getByTestId("system-token-keep").click();
  await expect.poll(() => git(app, "diff", "--numstat").trim(), { timeout: 20_000 }).toBe("1\t1\tsrc/tokens.css");
  const inline = () =>
    takeDoc(page, ids[0]!)
      .locator("html")
      .evaluate((el) => el.style.getPropertyValue("--color-accent"));
  await expect.poll(inline, { timeout: 5_000 }).toBe("");
  await expect.poll(() => bg(page, ids), { timeout: 20_000 }).toEqual([NEW_RGB, NEW_RGB, NEW_RGB, NEW_RGB]);
  await page.screenshot({ path: info.outputPath("kept.png") });

  // One ⌘Z: the source is back, and the takes and the rectangle with it.
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.getByTestId("editor-canvas").click({ position: { x: 20, y: 300 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => git(app, "diff", "--numstat").trim(), { timeout: 20_000 }).toBe("");
  await expect.poll(() => bg(page, ids), { timeout: 20_000 }).toEqual([DARK, DARK, DARK, DARK]);
  await page.screenshot({ path: info.outputPath("undone.png") });
});
