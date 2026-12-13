// Playwright project `drawn-draft-make-real` (derived from this file, see e2e/projects.mjs): Make it real on a drawn
// draft frame in a repo project (#1932 part 2; master doc › PF-Explore › P0-7, PM-Roadmap › DX-19, Decisions › "Drafts
// are drawn"). On the react-router fixture with INSPA_AGENT=fake, driven from the UI:
//   1. A drawn top-level draft frame holding the repo's own component has Make it real in the canvas menu. It writes
//      the frame's code as a page with its route (one step, no new port), on the repo's components and tokens (0 off-
//      token values), and a live screen for the route takes the frame's place.
//   2. One ⌘Z takes it all back: the drawn frame returns, the page file is gone and the router file is as it was.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/pages/Draft.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-drawn-draft-make-real-", fixture);
  // The repo's spacing tokens, so the frame's padding snaps to them.
  writeFileSync(join(app, "src", "tokens.css"), ":root { --space-2: 8px; --space-4: 16px; }\n");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/projects", label: "Projects", viewport: "phone", x: 0, y: 0, w: 390, h: 844 }],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

interface SavedLayer {
  id: string;
  kind: string;
  parent: string | null;
}

test("Make it real on a drawn draft frame makes it a routed page on the repo's components; one ⌘Z takes it all back", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const appBefore = readFileSync(join(app, "src/App.tsx"), "utf8");
  const origin = { origin: new URL(baseUrl).origin };
  // A drawn draft beside the screen with the repo's Sidebar in it (as a Library drop leaves it, #1932 part 1).
  const put = await request.put(new URL("/api/draft-scene", baseUrl).toString(), {
    headers: origin,
    data: {
      scene: {
        version: 1,
        layers: [
          { id: "d1", kind: "frame", name: "Draft", parent: null, box: { x: 470, y: 0, w: 1280, h: 800 } },
          {
            id: "c1",
            kind: "component",
            name: "Sidebar",
            component: "Sidebar",
            from: "src/layout/Sidebar.tsx",
            parent: "d1",
            box: { x: 0, y: 0, w: 240, h: 800 },
          },
        ],
      },
    },
  });
  expect(put.ok(), await put.text()).toBe(true);

  const launcher: string[] = [];
  page.on("request", (r) => new URL(r.url()).pathname === "/api/launcher" && launcher.push(r.method()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  const drawn = page.locator('[data-layer][data-kind="frame"]');
  await expect(drawn).toHaveCount(1, { timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");

  // Right-click on the drawn frame: the canvas menu leads with Make it real.
  const box = await drawn.first().boundingBox();
  if (!box) throw new Error("the drawn frame is not on screen");
  const at = { x: box.x + Math.min(60, box.width / 4), y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(page.getByTestId("editor-context-menu")).toBeVisible();
  const row = page.getByTestId("editor-ctx-makeReal");
  await expect(row).toHaveText(/Make it real/);
  await info.attach("menu.png", {
    body: await page.screenshot({ path: join("test-results", "drawn-draft-make-real-shots", "menu.png") }),
    contentType: "image/png",
  });
  const reply = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/drafts/make-page");
  await row.click();
  const made = (await (await reply).json()) as { ok: boolean; route: string; file: string; offToken?: unknown[]; step?: number };
  expect(made).toMatchObject({ ok: true, route: "/draft", file: PAGE, offToken: [] });

  // The page imports the repo's own component; the route is wired; the drawn frame gave way to a live screen.
  await expect.poll(() => existsSync(join(app, PAGE))).toBe(true);
  const code = readFileSync(join(app, PAGE), "utf8");
  expect(code).toContain('import { Sidebar } from "../layout/Sidebar";');
  expect(code).toContain("export default function Draft()");
  expect(readFileSync(join(app, "src/App.tsx"), "utf8")).toContain('path="draft"');
  await expect(drawn).toHaveCount(0);
  await expect(page.locator('[data-testid="editor-frame"]').filter({ hasText: "Draft" })).toHaveCount(1, { timeout: 30_000 });
  expect(launcher).toEqual([]);
  const shot = join("test-results", "drawn-draft-make-real-shots", "made-real.png");
  await info.attach("made-real.png", { body: await page.screenshot({ path: shot }), contentType: "image/png" });

  // One ⌘Z: the drawn frame comes back, and the page and its route are taken back with it.
  await page.getByTestId("editor-canvas").click({ position: { x: 20, y: 300 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(drawn).toHaveCount(1);
  await expect.poll(() => existsSync(join(app, PAGE)), { timeout: 30_000 }).toBe(false);
  await expect.poll(() => readFileSync(join(app, "src/App.tsx"), "utf8"), { timeout: 30_000 }).toBe(appBefore);
  await expect(page.locator('[data-testid="editor-frame"]').filter({ hasText: "Draft" })).toHaveCount(0, { timeout: 30_000 });
  const layers = async () =>
    ((await (await request.get(new URL("/api/draft-scene", baseUrl).toString())).json()) as { scene?: { layers?: SavedLayer[] } }).scene?.layers ?? [];
  await expect.poll(async () => (await layers()).map((l) => l.id).sort()).toEqual(["c1", "d1"]);
  const back = join("test-results", "drawn-draft-make-real-shots", "undone.png");
  await info.attach("undone.png", { body: await page.screenshot({ path: back }), contentType: "image/png" });
});
