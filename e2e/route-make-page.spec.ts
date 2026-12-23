// Playwright project `route-make-page` (derived from this file, see e2e/projects.mjs): Make it a page (#1462; master
// doc › PM-Specs-SR, SR-3's "no page of its own" state and SR-6). On the react-router fixture, with a placeholder
// route added to the copy (`/settings` draws an inline <p>, so it has no page of its own), and the fake agent:
// - `POST /api/drafts/make-page { name, route, existing: true }` writes src/pages/Settings.tsx and points the declared
//   /settings route at it (no second route); discovery reads it back with its page, and its frame draws it live;
// - one Undo takes back the page and the repointed route together, App.tsx byte for byte;
// - a route with a page of its own, or one the app doesn't declare, is refused in plain words and nothing is written.
// The run card's Make it a page button that calls this is editor #1386's.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/pages/Settings.tsx";
const PLACEHOLDER = '<Route path="settings" element={<p>Settings are on their way</p>} />';
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-route-make-page-", fixture);
  // The placeholder screen: a declared route that draws no page of its own. Part of the copy's baseline.
  const appFile = join(app, "src/App.tsx");
  const anchor = '          <Route path="projects" element={<ProjectsPage />} />\n';
  const source = readFileSync(appFile, "utf8");
  if (!source.includes(anchor)) throw new Error("the react-router fixture's App.tsx changed: update this spec's placeholder");
  writeFileSync(appFile, source.replace(anchor, `${anchor}          ${PLACEHOLDER}\n`));
  git("commit", "-q", "-am", "placeholder settings route", "--no-gpg-sign");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/projects", label: "Projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const url = (path: string) => new URL(path, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });

test("Make it a page on a placeholder screen writes its page, repoints its route, draws it live, and undoes as one step", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const appBefore = readFileSync(join(designDir(app), "src/App.tsx"), "utf8");
  type Routes = { routes: Array<{ path: string; page?: { file: string } }> };
  const routes = async () => (await (await request.get(url("/api/routes"), { headers: headers() })).json()) as Routes;
  const settings = (await routes()).routes.find((r) => r.path === "/settings");
  expect(settings, "the placeholder route is discovered").toBeTruthy();
  expect(settings?.page).toBeUndefined();

  // The placeholder draws live first: no heading of its own.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  const frame = page.locator('[data-frame="s2"]');
  await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });
  await expect(frame.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const doc = frame.locator("iframe.ed-app").contentFrame();
  await expect(doc.getByText("Settings are on their way")).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("settings-placeholder.png") });

  const res = await request.post(url("/api/drafts/make-page"), { headers: headers(), data: { name: "Settings", route: "/settings", existing: true } });
  expect(res.status(), await res.text()).toBe(200);
  const made = (await res.json()) as {
    ok: boolean;
    route: string;
    file: string;
    component: string;
    routerFile?: string;
    files: string[];
    message: string;
    step?: number;
  };
  expect(made).toMatchObject({ ok: true, route: "/settings", file: PAGE, component: "Settings", routerFile: "src/App.tsx" });
  expect(made.files.sort()).toEqual([PAGE, "src/App.tsx"].sort());
  expect(made.message).not.toMatch(GIT_WORDS);
  expect(typeof made.step).toBe("number");
  const appAfter = readFileSync(join(designDir(app), "src/App.tsx"), "utf8");
  expect(appAfter).toContain('<Route path="settings" element={<Settings />} />');
  expect(appAfter).not.toContain(PLACEHOLDER);
  expect(appAfter.match(/path="settings"/g)).toHaveLength(1);
  expect(appAfter).toContain("import Settings from");
  expect((await routes()).routes.find((r) => r.path === "/settings")?.page?.file).toBe(PAGE);

  // The screen draws its new page live (the layout's Sidebar around it).
  await expect(doc.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 30_000 });
  await expect(doc.getByText("Settings are on their way")).toHaveCount(0);
  await expect(doc.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("settings-page-live.png") });

  // One Undo takes back the page and the repointed route, App.tsx byte for byte.
  const back = await request.post(url("/api/session/undo"), { headers: headers(), data: {} });
  expect(back.status(), await back.text()).toBe(200);
  expect(existsSync(join(designDir(app), PAGE))).toBe(false);
  expect(readFileSync(join(designDir(app), "src/App.tsx"), "utf8")).toBe(appBefore);
  expect(git("status", "--porcelain", "--", "src")).toBe("");
  await expect(doc.getByText("Settings are on their way")).toBeVisible({ timeout: 30_000 });
});

test("a route with a page of its own, or one the app doesn't declare, is refused in plain words, and nothing is written", async ({ request }) => {
  const before = readFileSync(join(designDir(app), "src/App.tsx"), "utf8");
  const post = (data: object) => request.post(url("/api/drafts/make-page"), { headers: headers(), data });
  for (const [data, status, reason] of [
    [{ name: "Projects", route: "/projects", existing: true }, 409, "has-page"],
    [{ name: "Billing", route: "/billing", existing: true }, 404, "not-found"],
    [{ name: "Settings", existing: true }, 400, "invalid"],
  ] as const) {
    const res = await post(data);
    expect(res.status(), JSON.stringify(data)).toBe(status);
    const body = (await res.json()) as { ok: boolean; reason: string; error: string };
    expect(body).toMatchObject({ ok: false, reason });
    expect(body.error).not.toMatch(GIT_WORDS);
  }
  expect(readFileSync(join(designDir(app), "src/App.tsx"), "utf8")).toBe(before);
  expect(existsSync(join(designDir(app), "src/pages"))).toBe(false);
});
