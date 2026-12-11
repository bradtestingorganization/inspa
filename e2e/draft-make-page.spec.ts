// Playwright project `draft-make-page` (derived from this file, see e2e/projects.mjs): Screens are routes, SR-6 (#1142;
// master doc › PM-Specs-SR, Terms › Make it real). On the react-router fixture, with the fake agent:
// - Make it real on a new screen named Pricing (`POST /api/drafts/make-page`) writes src/pages/Pricing.tsx and adds
//   the /pricing route to App.tsx; discovery reads it back with its page, its frame loads /pricing live, and a prompt
//   on that screen changes only src/pages/Pricing.tsx;
// - one Undo takes back the page and the route together, App.tsx byte for byte;
// - an app with no router config refuses, in plain words, and writes nothing.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/pages/Pricing.tsx";
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draft-make-page-", fixture);
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/projects", label: "Projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      // Where the new screen sits on the canvas: its frame loads /pricing once the page and route exist.
      { id: "s2", route: "/pricing", label: "Pricing", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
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

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();
const url = (path: string) => new URL(path, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });

test("Make it real on Pricing makes a routed page that loads live and takes prompts", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const appBefore = readFileSync(join(app, "src/App.tsx"), "utf8");
  const res = await request.post(url("/api/drafts/make-page"), { headers: headers(), data: { name: "Pricing" } });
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
  expect(made).toMatchObject({ ok: true, route: "/pricing", file: PAGE, component: "Pricing", routerFile: "src/App.tsx" });
  expect(made.files.sort()).toEqual([PAGE, "src/App.tsx"].sort());
  expect(made.message).not.toMatch(GIT_WORDS);
  expect(typeof made.step).toBe("number");
  expect(existsSync(join(app, PAGE))).toBe(true);
  const appAfter = readFileSync(join(app, "src/App.tsx"), "utf8");
  expect(appAfter).toContain('<Route path="pricing" element={<Pricing />} />');
  expect(appAfter).toContain("import Pricing from");

  // Discovery reads the new route back with its page (SR-1).
  const routes = (await (await request.get(url("/api/routes"), { headers: headers() })).json()) as { routes: Array<{ path: string; page?: { file: string } }> };
  expect(routes.routes.find((r) => r.path === "/pricing")?.page?.file).toBe(PAGE);

  // The Pricing frame loads /pricing live: the new page, inside the layout's shared Sidebar.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Pricing");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText("Pricing");
  const frame = page.locator('[data-frame="s2"]');
  await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const doc = frame.locator("iframe").contentFrame();
  await expect(doc.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible({ timeout: 30_000 });
  await expect(doc.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("pricing-live.png") });

  // A prompt on the Pricing screen targets its page and nothing else (SR-2's server scope).
  const edit = await request.post(url("/api/edit"), {
    headers: headers(),
    data: { prompt: "Make the heading louder", screen: { route: "/pricing" } },
    timeout: 90_000,
  });
  expect(edit.status(), await edit.text()).toBe(200);
  expect(((await edit.json()) as { files: string[] }).files).toEqual([PAGE]);
  const prompted = readFileSync(join(app, PAGE), "utf8");
  expect(readFileSync(join(app, "src/App.tsx"), "utf8")).toBe(appAfter);

  // Undo the prompt, then one more Undo takes back the page and the route as one step.
  const undo = () => request.post(url("/api/session/undo"), { headers: headers(), data: {} });
  expect((await undo()).status()).toBe(200);
  expect(readFileSync(join(app, PAGE), "utf8")).not.toBe(prompted);
  expect(existsSync(join(app, PAGE))).toBe(true);
  const back = await undo();
  expect(back.status(), await back.text()).toBe(200);
  expect(existsSync(join(app, PAGE))).toBe(false);
  expect(readFileSync(join(app, "src/App.tsx"), "utf8")).toBe(appBefore);
  expect(git("status", "--porcelain", "--", "src")).toBe("");
});

test("a route that is taken is refused in plain words, and nothing is written", async ({ request }) => {
  const before = readFileSync(join(app, "src/App.tsx"), "utf8");
  const res = await request.post(url("/api/drafts/make-page"), { headers: headers(), data: { name: "Projects", route: "/projects" } });
  expect(res.status()).toBe(409);
  const body = (await res.json()) as { ok: boolean; reason: string; error: string };
  expect(body).toMatchObject({ ok: false, reason: "duplicate" });
  expect(body.error).not.toMatch(GIT_WORDS);
  expect(readFileSync(join(app, "src/App.tsx"), "utf8")).toBe(before);
  expect(existsSync(join(app, "src/pages"))).toBe(false);
});
