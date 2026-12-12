// A first open logs no error the designer didn't cause (#1733; master doc › V3-11, E14 SY-6): a fresh
// examples/ledgerly copy has no kept canvas shots, so while its frames boot the canvas asks for every screen's shot
// `cache=only` and the daemon has none yet. That miss is expected: it is a 204 with no body (the tile's <img> fails to
// load and hides itself), never a 404 that the browser logs as "Failed to load resource" once per screen.
//   1. No response from inspa's own routes is 4xx or 5xx, and the console has no error from them.
//   2. The cache-only misses really were asked for (so 1 is not vacuous), and their tiles are hidden, not broken images.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-first-open-404-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("a first open of ledgerly has zero failed requests to inspa's own routes and no console errors from them", async ({ page }) => {
  test.setTimeout(120_000);
  const origin = new URL(baseUrl).origin;
  const ours = (url: string) => url.startsWith(origin);
  const failed: string[] = [];
  const consoleErrors: string[] = [];
  const cacheOnly: number[] = [];
  let fullShots = 0;
  page.on("response", (r) => {
    const url = r.url();
    if (!ours(url)) return;
    if (r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${url}`);
    if (url.includes("/api/canvas/shot")) {
      if (url.includes("cache=only")) cacheOnly.push(r.status());
      else fullShots++;
    }
  });
  // A request the browser itself gave up on is a failure too, except ERR_ABORTED: an <img> whose src moved on (a hot
  // reload bumps the shot's cache key) cancels its old load, which nobody sees and the console doesn't log.
  page.on("requestfailed", (r) => {
    const why = r.failure()?.errorText ?? "";
    if (ours(r.url()) && !why.includes("ERR_ABORTED")) failed.push(`${why} ${r.method()} ${r.url()}`);
  });
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const where = m.location().url ?? "";
    if (!where || ours(where)) consoleErrors.push(`${m.text()} @ ${where}`);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  // The first open lays ledgerly's routes out as screens and fits them.
  await expect.poll(() => page.getByTestId("editor-frame").count(), { timeout: 30_000 }).toBeGreaterThan(1);
  // Past the canvas's boot (BOOT_MS, 5 s): it stops asking cache-only and a real shot has been answered.
  await expect.poll(() => fullShots, { timeout: 60_000 }).toBeGreaterThan(0);

  // The canvas did ask for shots it didn't have yet: the misses are the case this guards.
  expect(cacheOnly.length, "the canvas should ask for kept shots while it boots").toBeGreaterThan(0);
  expect(cacheOnly.filter((s) => s === 204).length, "a fresh copy has no kept shots: the misses are 204s").toBeGreaterThan(0);
  expect(failed, "no 4xx/5xx or failed request to inspa's own routes on a first open").toEqual([]);
  expect(consoleErrors, "no console error from inspa's own routes on a first open").toEqual([]);

  // A tile whose shot missed hides itself rather than drawing a broken image.
  const broken = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLImageElement>('img[src*="/api/canvas/shot"]'))
      .filter((img) => img.complete && img.naturalWidth === 0 && getComputedStyle(img).display !== "none")
      .map((img) => img.src),
  );
  expect(broken, "no broken shot image on the canvas").toEqual([]);
});
