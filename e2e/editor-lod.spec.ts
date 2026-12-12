// Playwright project `editor-lod` (derived from this file, see e2e/projects.mjs): the new editor's level of detail
// (#407, master doc › E03 Canvas, SH-3) on examples/ledgerly, with the fake snapshot source (`?snapshots=fake`):
//   1. Below 15% every frame is a white block with its screen's name (the header is hidden), and nothing is live.
//   2. From 15 to 40% every frame is its snapshot tile, and nothing is live.
//   3. From 40% the frames in the camera plus one screen of margin are live iframes, never more than 8.
//   4. Snapshot to live is a 120 ms opacity crossfade over the snapshot, never a white flash. The guard is a watcher
//      in the page that checks every animation frame that no live frame shows its iframe below full opacity without a
//      snapshot under it. Screenshots of the frame while it changes are a second, weaker check (a fast load can fall
//      between two of them): no sample may be mostly #fff.
//   5. With reduced motion the crossfade stays (opacity only; master doc › E14, SY-2: "crossfades only"), still with
//      no white.
//   6. Without `?snapshots=fake` the host's default source is the daemon's shots (`/api/canvas/shot`): from 15% a frame
//      off the live budget shows its shot (plain white while none has loaded) under its header, which stays; only
//      below 15% does the name move into the block. Whether a real shot loads is not checked here.
// The zoom is read from the world layer's transform and reached by ⌘/Ctrl + wheel about the window's centre, so the
// spec does not depend on the zoom readout or the zoom steps.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const COLS = 6;
const ROWS = 4;
const ROUTES = ["/dashboard", "/invoices", "/customers"];
const NAMES = ["Dashboard", "Invoices", "Customers"];

// 24 screens of 640 × 400 in a 6 × 4 grid, 160 px apart: at 50% many more than 8 are in reach.
const WORKSPACE = {
  schemaVersion: 2,
  // The three routes run diagonally, so every column and row has each of them.
  screens: Array.from({ length: COLS * ROWS }, (_, i) => ({
    id: `s${i}`,
    route: ROUTES[((i % COLS) + Math.floor(i / COLS)) % ROUTES.length],
    label: `${NAMES[((i % COLS) + Math.floor(i / COLS)) % NAMES.length]} ${i + 1}`,
    viewport: "desktop",
    x: (i % COLS) * 800,
    y: Math.floor(i / COLS) * 560,
    w: 640,
    h: 400,
  })),
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-lod-");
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

async function open(page: Page, search = "?snapshots=fake") {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL(`/${search}`, baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(COLS * ROWS, { timeout: 30_000 });
}

/** The camera's zoom, from the world layer's transform (matrix(zoom, 0, 0, zoom, x, y)). */
async function zoomOf(page: Page): Promise<number> {
  return page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
}

/** Zooms about the window's centre with ⌘/Ctrl + wheel until the zoom is within [lo, hi]. */
async function zoomInto(page: Page, lo: number, hi: number) {
  const target = (lo + hi) / 2;
  await page.mouse.move(720, 450);
  for (let i = 0; i < 40; i++) {
    const z = await zoomOf(page);
    if (z >= lo && z <= hi) return z;
    // The canvas zooms by exp(-deltaY / 100) per event, and takes at most 50 a time.
    const dy = Math.max(-50, Math.min(50, Math.log(z / target) * 100));
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, dy);
    await page.keyboard.up("Control");
    await expect.poll(() => zoomOf(page)).not.toBe(z);
  }
  throw new Error(`could not reach a zoom in [${lo}, ${hi}]: at ${await zoomOf(page)}`);
}

const bodies = (page: Page) => page.getByTestId("editor-frame-body");
/**
 * The frames' live iframes. The Checks panel's background reader (#1225, panels/screenReader.ts) may hold one more,
 * hidden, transparent iframe (`data-inspa-reader`) on the body while it reads a snapshot screen: not a frame, so not live.
 */
const liveFrames = (page: Page) => bodies(page).locator("iframe");

async function details(page: Page): Promise<string[]> {
  return bodies(page).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.detail ?? ""));
}

/**
 * The share of near-white pixels in each PNG, decoded in the page once the sampling is over. The frame's own white is
 * #fff; the fake tile has no white and the demo app's page is grey (#f3f4f6 and darker), so only a flash counts.
 */
async function whiteShares(page: Page, pngs: Buffer[]): Promise<number[]> {
  return page.evaluate(
    async (all) => {
      const out: number[] = [];
      for (const b64 of all) {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let white = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i]! > 245 && data[i + 1]! > 245 && data[i + 2]! > 245) white++;
        out.push(white / (bitmap.width * bitmap.height));
      }
      return out;
    },
    pngs.map((p) => p.toString("base64")),
  );
}

/**
 * Watches the frames every animation frame until stopped: any frame whose iframe is not fully shown while no snapshot
 * is under it would show the frame's white, a white flash.
 */
async function watchForWhite(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __lod: { flashes: string[]; frames: number; live: number; stop: boolean } };
    w.__lod = { flashes: [], frames: 0, live: 0, stop: false };
    const tick = () => {
      if (w.__lod.stop) return;
      w.__lod.frames++;
      for (const body of Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame-body][data-detail=live]"))) {
        const iframe = body.querySelector("iframe");
        const snap = body.querySelector("img[data-testid=editor-snapshot]");
        w.__lod.live++;
        if (iframe && !snap && Number(getComputedStyle(iframe).opacity) < 1) w.__lod.flashes.push(body.closest<HTMLElement>("[data-frame]")!.dataset.frame!);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async () =>
    page.evaluate(() => {
      const w = window as unknown as { __lod: { flashes: string[]; frames: number; live: number; stop: boolean } };
      w.__lod.stop = true;
      return w.__lod;
    });
}

/** Snapshot → live on the frame at the window's centre: never white, by the DOM every frame and by its pixels. */
async function checkCrossfade(page: Page) {
  await zoomInto(page, 0.26, 0.34);
  await expect.poll(async () => new Set(await details(page)).size).toBe(1);
  expect((await details(page))[0]).toBe("snapshot");
  // The frame nearest the centre, s8 (row 1, col 2): its box on screen once live.
  const centre = page.locator('[data-frame="s8"]');
  const stop = await watchForWhite(page);
  await zoomInto(page, 0.46, 0.56);
  const box = (await centre.boundingBox())!;
  const clip = { x: box.x + 4, y: box.y + 4, width: box.width - 8, height: box.height - 8 };
  const pngs: Buffer[] = [];
  const t0 = Date.now();
  // Sample while the app loads and fades in, and until it has been shown a while.
  while (Date.now() - t0 < 4000) {
    pngs.push(await page.screenshot({ clip }));
    const loaded = await centre.locator("iframe[data-loaded]").count();
    if (loaded && Date.now() - t0 > 1500) break;
  }
  await expect(centre.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
  pngs.push(await page.screenshot({ clip }));
  const seen = await stop();
  const shares = await whiteShares(page, pngs);
  expect(seen.frames).toBeGreaterThan(10);
  expect(seen.live).toBeGreaterThan(0);
  expect(seen.flashes, "frames that showed white between snapshot and live").toEqual([]);
  // The fake tile and the app have next to no #fff: a white flash would be nearly all of the frame.
  expect(Math.max(...shares), `white share per sample: ${shares.map((s) => s.toFixed(2)).join(" ")}`).toBeLessThan(0.5);
  // The crossfade is opacity only, 120 ms linear.
  const style = await centre.locator("iframe").evaluate((el) => {
    const s = getComputedStyle(el);
    return { property: s.transitionProperty, duration: s.transitionDuration, timing: s.transitionTimingFunction };
  });
  expect(style).toEqual({ property: "opacity", duration: "0.12s", timing: "linear" });
}

test("below 15%: every frame is a white block with its screen's name, no header, nothing live", async ({ page }) => {
  await open(page);
  await zoomInto(page, 0.08, 0.13);
  await expect.poll(async () => (await details(page)).every((d) => d === "block")).toBe(true);
  await expect(liveFrames(page)).toHaveCount(0);
  await expect(page.getByTestId("editor-snapshot")).toHaveCount(0);
  const names = await page.getByTestId("editor-frame-block").allTextContents();
  expect(names).toEqual(WORKSPACE.screens.map((s) => s.label));
  // The name in the block replaces the header, which would be too small to read here.
  await expect(page.getByTestId("editor-frame-header").first()).toBeHidden();
  // White blocks: the frame's own white.
  const bg = await bodies(page)
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe("rgb(255, 255, 255)");
});

test("15 to 40%: every frame is its snapshot tile, nothing live", async ({ page }) => {
  await open(page);
  await zoomInto(page, 0.2, 0.3);
  await expect.poll(async () => (await details(page)).every((d) => d === "snapshot")).toBe(true);
  await expect(page.getByTestId("editor-snapshot")).toHaveCount(COLS * ROWS);
  await expect(liveFrames(page)).toHaveCount(0);
  await expect(page.getByTestId("editor-frame-header").first()).toBeVisible();
});

test("from 40%: the frames in reach are live iframes, never more than 8", async ({ page }) => {
  await open(page);
  await zoomInto(page, 0.45, 0.6);
  await expect.poll(() => liveFrames(page).count()).toBeGreaterThan(0);
  const live = await liveFrames(page).count();
  expect(live).toBeLessThanOrEqual(8);
  // Far more than 8 frames are in the camera plus a screen of margin here: the budget is what holds it.
  const inView = await bodies(page).evaluateAll(
    (els) =>
      els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.right > -r.width && r.left < innerWidth + r.width && r.bottom > -r.height && r.top < innerHeight + r.height;
      }).length,
  );
  expect(inView).toBeGreaterThan(8);
  expect(live).toBe(8);
  // A live frame is the app at its route: a live Invoices screen shows the Invoices page.
  const invoices = page
    .locator('[role=listitem][aria-label^="Invoices"]')
    .filter({ has: page.locator("iframe") })
    .first();
  await expect(invoices.frameLocator("iframe").getByRole("heading", { name: "Invoices" }).first()).toBeVisible({ timeout: 30_000 });
  // A pan keeps the budget (the frames that left are kept only in what the new ones leave of it).
  await page.mouse.wheel(600, 300);
  await page.waitForTimeout(200);
  expect(await liveFrames(page).count()).toBeLessThanOrEqual(8);
});

test("snapshot to live is a 120 ms crossfade over the snapshot, never a white flash", async ({ page }) => {
  await open(page);
  await checkCrossfade(page);
});

test("reduced motion keeps the crossfade (opacity only), still with no white", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await checkCrossfade(page);
});

test("with the daemon's shots (the default source): from 15% a frame off the budget is its shot under its header", async ({ page }) => {
  await open(page, "");
  await zoomInto(page, 0.2, 0.3);
  await expect.poll(async () => (await details(page)).every((d) => d === "snapshot")).toBe(true);
  // Every frame asks the daemon for its shot (the tile itself may or may not have loaded yet).
  const srcs = await page.getByTestId("editor-snapshot").evaluateAll((els) => els.map((el) => new URL((el as HTMLImageElement).src).pathname));
  expect(srcs).toEqual(Array(COLS * ROWS).fill("/api/canvas/shot"));
  await expect(page.getByTestId("editor-frame-header").first()).toBeVisible();
  await expect(page.getByTestId("editor-frame-block")).toHaveCount(0);
  await zoomInto(page, 0.45, 0.6);
  await expect.poll(() => liveFrames(page).count()).toBe(8);
  // The frames off the budget keep their headers too.
  const hidden = await page.getByTestId("editor-frame-header").evaluateAll((els) => els.filter((el) => getComputedStyle(el).visibility !== "visible").length);
  expect(hidden).toBe(0);
  // Below 15% the name moves into the block.
  await zoomInto(page, 0.08, 0.13);
  await expect(page.getByTestId("editor-frame-block").first()).toBeVisible();
  await expect(page.getByTestId("editor-frame-header").first()).toBeHidden();
});

// #1419 (E03 SH-3, SH-6): on a cold first open the daemon is still rendering the shots: while the frames boot it
// answers a kept-only ask with a 404, then the real shot takes seconds. A frame waiting on its first tile shows nothing
// for 300 ms, then the kit's skeleton, never a bare white box for seconds; when the tile loads it crossfades in over
// the skeleton, which then goes. The shots are held here (kept-only asks get the 404 a cold daemon gives), so the
// timing does not depend on how fast the daemon's browser is.
test("a tile still being rendered: nothing for 300 ms, then a skeleton, then the tile crossfades in over it", async ({ page }) => {
  test.setTimeout(90_000);
  // 8 × 8 flat blue PNG, built at run time.
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(8, 8);
    const g = c.getContext("2d")!;
    g.fillStyle = "#2a5bd7";
    g.fillRect(0, 0, 8, 8);
    const blob = await c.convertToBlob({ type: "image/png" });
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  let release = false;
  const held: import("@playwright/test").Route[] = [];
  await page.route("**/api/canvas/shot**", (route) => {
    if (new URL(route.request().url()).searchParams.get("cache") === "only") return route.fulfill({ status: 404, body: "" });
    if (release) return route.fulfill({ contentType: "image/png", body: Buffer.from(png) });
    held.push(route);
  });
  // When the first snapshot <img> and the first skeleton enter the page.
  await page.addInitScript(() => {
    const w = window as unknown as { __snapAt?: number; __skelAt?: number };
    new MutationObserver(() => {
      if (w.__snapAt === undefined && document.querySelector('[data-testid="editor-snapshot"]')) w.__snapAt = performance.now();
      if (w.__skelAt === undefined && document.querySelector('[data-testid="editor-frame-skeleton"]')) w.__skelAt = performance.now();
    }).observe(document, { childList: true, subtree: true });
  });
  await open(page, "");
  await zoomInto(page, 0.2, 0.3);
  await expect.poll(async () => (await details(page)).every((d) => d === "snapshot")).toBe(true);
  // Every frame body holds a skeleton while its tile is on its way, and the tile waits under it.
  await expect(page.getByTestId("editor-frame-skeleton")).toHaveCount(COLS * ROWS);
  const bodies = await page.getByTestId("editor-frame-body").evaluateAll((els) =>
    els.map((el) => ({
      skel: !!el.querySelector(".ed-skel .k-skel"),
      bg: getComputedStyle(el).backgroundColor,
      img: !!el.querySelector('img[data-testid="editor-snapshot"][data-pending]'),
    })),
  );
  expect(bodies.every((b) => b.skel && b.img)).toBe(true);
  expect(bodies.every((b) => b.bg !== "rgb(255, 255, 255)")).toBe(true);
  // Not before 300 ms: a quick tile shows no skeleton.
  const { snapAt, skelAt } = await page.evaluate(() => {
    const w = window as unknown as { __snapAt?: number; __skelAt?: number };
    return { snapAt: w.__snapAt ?? NaN, skelAt: w.__skelAt ?? NaN };
  });
  expect(skelAt - snapAt).toBeGreaterThanOrEqual(280);
  // The shots arrive: each tile loads and crossfades in (120 ms, opacity), and the skeletons go.
  release = true;
  for (const r of held.splice(0)) await r.fulfill({ contentType: "image/png", body: Buffer.from(png) });
  await expect(page.getByTestId("editor-frame-skeleton")).toHaveCount(0);
  // Polled: on a loaded machine the 120 ms fade can still be finishing when the skeletons go.
  const tiles = () =>
    page.getByTestId("editor-snapshot").evaluateAll((els) =>
      els.map((el) => ({
        w: (el as HTMLImageElement).naturalWidth,
        o: getComputedStyle(el).opacity,
        d: getComputedStyle(el).display,
        transition: getComputedStyle(el).transitionDuration,
      })),
    );
  await expect.poll(async () => (await tiles()).length).toBe(COLS * ROWS);
  await expect.poll(async () => (await tiles()).every((t) => t.w > 0 && t.o === "1" && t.d !== "none" && t.transition === "0.12s")).toBe(true);
});
