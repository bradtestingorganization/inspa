// FR-8 (master doc › E04 Frames, "Loading: nothing for 300 ms, then a skeleton in the frame's last colours. Never a
// white flash"), #560: while a frame's app is still loading, its body is the editor's paper, not the app's white, so a
// dark editor shows no white block at 100 ms. And engine's `frameUpdates.message` (`GET /api/config`, #851) shows once
// over the frames, only when the daemon sends it.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-loading-");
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

const body = (page: Page, id: string) => page.locator(`[data-frame="${id}"] [data-testid="editor-frame-body"]`);
const bg = (page: Page, id: string) => body(page, id).evaluate((el) => getComputedStyle(el).backgroundColor);
const WHITE = "rgb(255, 255, 255)";

for (const scheme of ["dark", "light"] as const) {
  test(`${scheme}: a frame still loading is paper, not white, at 100 ms and under the skeleton; white once the app is in`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    // Hold every frame's page (a document request from an iframe) until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.context().route("**/*", async (route: Route) => {
      const req = route.request();
      if (req.resourceType() === "document" && req.frame() !== page.mainFrame()) await held;
      await route.fallback();
    });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.keyboard.press("Shift+!");
    await expect(body(page, "s1")).toHaveAttribute("data-detail", "live", { timeout: 10_000 });
    await page.waitForTimeout(100);
    const paper = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--paper)";
      document.body.append(probe);
      const c = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return c;
    });
    const shape = await body(page, "s1").evaluate((el) =>
      Array.from(el.children)
        .map((c) => `${c.tagName}.${c.className}${c.hasAttribute("data-loaded") ? "[loaded]" : ""}`)
        .join(" "),
    );
    expect(await bg(page, "s1"), shape).toBe(paper);
    if (scheme === "dark") expect(await bg(page, "s1")).not.toBe(WHITE);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `frame-loading-100ms-${scheme}.png`) });
    // Still loading at 400 ms: still paper. With no snapshot tile the skeleton shows from 300 ms, on the same ground.
    await page.waitForTimeout(300);
    expect(await bg(page, "s1")).toBe(paper);
    const skel = body(page, "s1").getByTestId("editor-frame-skeleton");
    if (await body(page, "s1").locator(".ed-snap").count()) await expect(skel).toHaveCount(0);
    else expect(await skel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(paper);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `frame-loading-skeleton-${scheme}.png`) });
    release();
    await expect(body(page, "s1").locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
    await expect.poll(() => bg(page, "s1"), { timeout: 5_000 }).toBe(WHITE);
    await page.context().unrouteAll({ behavior: "ignoreErrors" });
  });
}

test("frameUpdates.message from /api/config shows once over the frames; without it nothing shows", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  // A normal dev server: the field is absent, so nothing is said.
  await page.waitForTimeout(500);
  await expect(page.getByTestId("editor-frame-updates")).toHaveCount(0);

  const message = "Your edits show in the frames after the preview is deployed again.";
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...json, frameUpdates: { via: "redeploy", preview: "https://preview.invalid", message } } });
  });
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  const note = page.getByTestId("editor-frame-updates");
  await expect(note).toHaveCount(1);
  await expect(note).toHaveText(message);
  await expect(note).toHaveAttribute("role", "status");
  // Said once for the project, not in each frame.
  await expect(page.locator('[data-frame] [data-testid="editor-frame-updates"]')).toHaveCount(0);
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-updates.png") });
});
