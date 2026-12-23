// Playwright project `editor-frame-status-plugin` (#1763; master doc › E04 Frames › FR-8 "Build broken", E12 Surfaces ›
// SF-6): frame status for an app with `@inspa/vite-plugin` in its config (examples/ledgerly as it ships), which inspa
// opens directly, not through its proxy, INSPA_AGENT=fake, behind ?editor=2:
//   1. a syntax error in src/billing/InvoicesPage.tsx makes `GET /api/frames/status` say `build.ok: false` with the
//      file and line within 5 s, the editor shows its one Build broken banner, and fixing it says `ok: true` again;
//   2. while the build is broken, no frame draws Vite's own error overlay (`vite-error-overlay` is hidden);
//   3. without the editor (the app opened on its own), Vite's overlay still shows;
//   4. (fixme, #1763 part 3) a runtime throw written into InvoicesPage's body while the editor is open gives that
//      frame the Crashed card.
// The same build-broken banner through the proxy is e2e/editor-frame-status.spec.ts › through the proxy.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Frame, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};
const FILE = "src/billing/InvoicesPage.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let appUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-status-plugin-");
  seedWorkspace(app, WORKSPACE);
  expect(readFileSync(join(designDir(app), "vite.config.ts"), "utf8")).toContain("@inspa/vite-plugin");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  expect(started.log(), "the app should be opened directly, not through inspa's proxy").not.toMatch(/through the Inspa proxy/);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Status = { frames: unknown[]; build: { ok: boolean; message?: string; source?: { file: string; line: number } } };
const status = async (page: Page): Promise<Status> => (await (await page.request.get(new URL("/api/frames/status", baseUrl).toString())).json()) as Status;

// Wide enough for both pages to fit at 40% or more: under that a page is its picture, not the running app (lod.ts).
const open = async (page: Page) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  appUrl = ((await (await page.request.get(new URL("/api/config", baseUrl).toString())).json()) as { appUrl: string }).appUrl;
};

/** The frames' pages (the app's origin, not the editor's). */
const appFrames = (page: Page): Frame[] => page.frames().filter((f) => f !== page.mainFrame() && f.url().startsWith(new URL(appUrl).origin));

/** Whether any of `frames` draws Vite's error overlay: one is on the page and not display: none. */
const overlayShown = (frames: Frame[]) =>
  Promise.all(
    frames.map((f) =>
      f.evaluate(() => Array.from(document.querySelectorAll("vite-error-overlay")).some((el) => getComputedStyle(el).display !== "none")).catch(() => false),
    ),
  ).then((all) => all.some(Boolean));

const overlayPresent = (frames: Frame[]) =>
  Promise.all(frames.map((f) => f.evaluate(() => document.querySelectorAll("vite-error-overlay").length).catch(() => 0))).then((n) =>
    n.reduce((a, b) => a + b, 0),
  );

test("a syntax error in InvoicesPage.tsx says build broken with its file and line within 5 s, with no Vite overlay in the frames; fixing it says ok", async ({
  page,
}) => {
  await open(page);
  const banner = page.locator('[data-testid="editor-banner"][data-kind="build"]');
  const pill = page.getByTestId("editor-app-state").locator(".ed-status-l");
  // The top bar says nothing while the app simply runs.
  await expect(pill).toHaveCount(0, { timeout: 30_000 });
  await expect(banner).toHaveCount(0);
  expect((await status(page)).build.ok).toBe(true);
  await expect.poll(() => appFrames(page).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

  const file = join(app, FILE);
  const good = readFileSync(file, "utf8");
  const brokenLine = good.split("\n").length + 1;
  try {
    writeFileSync(file, `${good}\nexport const = ;\n`);
    const t0 = Date.now();
    await expect.poll(async () => (await status(page)).build.ok, { timeout: 5_000, intervals: [100] }).toBe(false);
    const took = Date.now() - t0;
    const build = (await status(page)).build;
    expect(build.source?.file).toBe(FILE);
    expect(build.source?.line).toBe(brokenLine);
    test.info().annotations.push({ type: "build broken after", description: `${took} ms` });

    await expect(banner).toHaveCount(1, { timeout: 10_000 });
    await expect(banner).toContainText(/^Build broken · .* in InvoicesPage\.tsx:\d+/);
    await expect(pill).toHaveText("Build broken");
    // Vite drew its overlay into the frames (the error went to every page), and none of them shows it.
    await expect.poll(() => overlayPresent(appFrames(page)), { timeout: 10_000 }).toBeGreaterThan(0);
    expect(await overlayShown(appFrames(page))).toBe(false);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-build-broken-plugin.png") });
  } finally {
    writeFileSync(file, good);
  }
  await expect.poll(async () => (await status(page)).build.ok, { timeout: 10_000 }).toBe(true);
  await expect(banner).toHaveCount(0, { timeout: 10_000 });
  await expect(pill).toHaveCount(0);
});

test("outside the editor, the app opened on its own still shows Vite's overlay for a broken build", async ({ page }) => {
  await open(page);
  const file = join(app, FILE);
  const good = readFileSync(file, "utf8");
  const solo = await page.context().newPage();
  try {
    await solo.goto(new URL("/invoices", appUrl).toString());
    writeFileSync(file, `${good}\nexport const = ;\n`);
    await expect.poll(async () => (await status(page)).build.ok, { timeout: 5_000 }).toBe(false);
    await expect.poll(() => overlayShown([solo.mainFrame()]), { timeout: 10_000 }).toBe(true);
  } finally {
    writeFileSync(file, good);
    await solo.close();
  }
  await expect.poll(async () => (await status(page)).build.ok, { timeout: 10_000 }).toBe(true);
});

// #1763 part 3, not fixed yet: this is the audit's repro and fails about one run in three (the frame stays blank, no
// card): the page threw, but no `crashed` report reached the daemon, or it was cleared before the editor drew it.
// Passing runs show the overlay's POST /api/frames/status with the throw; see the ticket for what is known.
test.fixme("a runtime throw in a component body gives that frame the Crashed card, not a blank frame", async ({ page }) => {
  await open(page);
  const card = page.locator('[data-frame="s2"]').getByTestId("editor-frame-status-card");
  await expect(page.getByTestId("editor-app-state").locator(".ed-status-l")).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => appFrames(page).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await expect(card).toHaveCount(0);
  const file = join(app, FILE);
  const good = readFileSync(file, "utf8");
  const lines = good.split("\n");
  const at = lines.findIndex((l) => l.startsWith("export function InvoicesPage("));
  expect(at).toBeGreaterThanOrEqual(0);
  lines.splice(at + 1, 0, "  const b: any = undefined;", "  b.boom();");
  try {
    writeFileSync(file, lines.join("\n"));
    await expect(card).toHaveAttribute("data-status", "crashed", { timeout: 15_000 });
    await expect(card.locator("b")).toHaveText("This screen crashed");
    await expect(card.getByTestId("editor-frame-status-detail")).toContainText(`InvoicesPage.tsx:${at + 3}`);
    // The neighbour does not render InvoicesPage: it stays live.
    await expect(page.locator('[data-frame="s1"]').getByTestId("editor-frame-status-card")).toHaveCount(0);
    expect((await status(page)).build.ok).toBe(true);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-crashed-plugin.png") });
  } finally {
    writeFileSync(file, good);
  }
  // Not asserted yet (#1763, left for its next part): that the card clears once the file is fixed. On this path the
  // daemon clears a crash on the file's change (frame-status.ts filesChanged), which races the page's last post.
});
