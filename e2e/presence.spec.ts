// E2E for teammate cursors in the app frame (#739, #63 canvas kit): the editor posts `inspa:peer-cursors` to the
// frame → each peer is the kit's `.k-cursor` (svg arrow + name) in a colour of the fixed person set, never blue →
// an update travels on the cursor spring over many frames (docs/polish.md: eased between updates, never teleport)
// and lands exactly → reduced motion jumps. Real Chromium, so the kit's adopted sheet and tokens are what colour it.
//
// A teammate's selection (`inspa:peer-selections`) is the kit's .k-sel in their colour, no handles, with a
// "Name · Component" chip (the master doc's C08).
//
// The cursors are posted from the editor page into the frame, as usePresenceFrames does (no Cloud room in tests).
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-presence-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Peer = { id: string; name: string; color: string; x: number; y: number };

/** Post the peer list into the app frame from the editor, as the presence hook does. */
async function sendPeers(page: Page, cursors: Peer[]) {
  await page.evaluate(({ sel, msg }) => (document.querySelector(sel) as HTMLIFrameElement).contentWindow!.postMessage(msg, "*"), {
    sel: APP_FRAME,
    msg: { type: "inspa:peer-cursors", version: PROTOCOL_VERSION, cursors },
  });
}

const cursorPos = (page: Page, id: string) =>
  page
    .frameLocator(APP_FRAME)
    .locator(`[data-inspa-overlay="peer-cursor"][data-peer-id="${id}"]`)
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top) };
    });

async function open(page: Page) {
  await page.goto(inspaUrl);
  const frame = page.frameLocator(APP_FRAME);
  await expectInApp(page, () => expect(frame.locator("h1").first()).toBeVisible({ timeout: 30_000 }));
  return frame;
}

/**
 * The cursor's left edge on every frame for `ms`: sampling starts in the frame first (and has drawn one frame), then
 * `during` runs, so the frames right after an update are in it.
 */
async function sampleWhile(page: Page, id: string, ms: number, during: () => Promise<void>): Promise<number[]> {
  const cursor = page.frameLocator(APP_FRAME).locator(`[data-inspa-overlay="peer-cursor"][data-peer-id="${id}"]`);
  await cursor.evaluate(
    (el) =>
      new Promise<void>((started) => {
        const w = window as unknown as { __cursorXs: number[] };
        w.__cursorXs = [];
        const tick = () => {
          w.__cursorXs.push(Math.round(el.getBoundingClientRect().left));
          if (w.__cursorXs.length === 1) started();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  await during();
  await page.waitForTimeout(ms);
  return cursor.evaluate(() => (window as unknown as { __cursorXs: number[] }).__cursorXs.slice());
}

test.describe("with motion", () => {
  // The config runs specs with reduced motion (#744); the spring is what this checks.
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("teammate cursors: the kit's arrow and name in a person colour, eased between updates", async ({ page }) => {
    test.setTimeout(120_000);
    const frame = await open(page);
    const maya = frame.locator('[data-inspa-overlay="peer-cursor"][data-peer-id="maya"]');
    const dev = frame.locator('[data-inspa-overlay="peer-cursor"][data-peer-id="dev"]');

    await test.step("drawn as .k-cursor in the person colours (the legacy Cloud blue is not used)", async () => {
      await sendPeers(page, [
        { id: "maya", name: "Maya", color: "#0e9f6e", x: 200, y: 150 },
        { id: "dev", name: "Dev", color: "#2B59FF", x: 420, y: 260 },
      ]);
      await expect(maya).toBeVisible();
      await expect(maya).toHaveClass("k-cursor");
      await expect(maya.locator("span")).toHaveText("Maya");
      await expect(maya.locator("svg path")).toHaveCSS("fill", "rgb(14, 159, 110)");
      await expect(maya.locator("span")).toHaveCSS("background-color", "rgb(14, 159, 110)");
      // The name takes --on-person-1, ink on the green (#219, #637): white there is 3.4:1, under the 4.5:1 a name needs.
      await expect(maya.locator("span")).toHaveCSS("color", "rgb(28, 27, 24)");
      await expect(maya).toHaveCSS("pointer-events", "none");
      const people = ["rgb(14, 159, 110)", "rgb(14, 116, 144)", "rgb(180, 83, 9)", "rgb(109, 40, 217)"];
      expect(people).toContain(await dev.locator("svg path").evaluate((p) => getComputedStyle(p).fill));
      expect(people).toContain(await dev.locator("span").evaluate((s) => getComputedStyle(s).backgroundColor));
      // The arrow's tip (2, 1 in its 16 px box) is on the point.
      expect(await cursorPos(page, "maya")).toEqual({ x: 198, y: 149 });
    });

    await test.step("an update travels on the spring over many frames and rests exactly on the point", async () => {
      const xs = await sampleWhile(page, "maya", 1200, () =>
        sendPeers(page, [
          { id: "maya", name: "Maya", color: "#0e9f6e", x: 600, y: 150 },
          { id: "dev", name: "Dev", color: "#2B59FF", x: 420, y: 260 },
        ]),
      );
      const between = xs.filter((x) => x > 198 && x < 598);
      // Never a teleport: several drawn frames between the two points; it ends exactly on the new one.
      expect(between.length, `left per frame: ${xs.join(",")}`).toBeGreaterThanOrEqual(5);
      expect(xs.at(-1)).toBe(598);
      // Damping 40 is just under critical: an overshoot of a few px at most.
      expect(Math.max(...xs)).toBeLessThanOrEqual(598 + 12);
      expect(await cursorPos(page, "maya")).toEqual({ x: 598, y: 149 });
    });

    await test.step("an empty list removes them", async () => {
      await sendPeers(page, []);
      await expect(frame.locator('[data-inspa-overlay="peer-cursor"]')).toHaveCount(0);
    });
  });
});

test("a teammate's selection: .k-sel in their colour, no handles, a 'Name · Component' chip above it (#63, C08)", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = await open(page);
  const target = frame.locator("h1[data-inspa-src]").first();
  const src = await target.getAttribute("data-inspa-src");
  expect(src).toBeTruthy();
  const post = (selections: unknown[]) =>
    page.evaluate(({ sel, msg }) => (document.querySelector(sel) as HTMLIFrameElement).contentWindow!.postMessage(msg, "*"), {
      sel: APP_FRAME,
      msg: { type: "inspa:peer-selections", version: PROTOCOL_VERSION, selections },
    });
  const box = frame.locator('[data-inspa-overlay="peer-select"][data-peer-id="maya"]');
  const chip = frame.locator('[data-inspa-overlay="peer-selchip"][data-peer-id="maya"]');
  // Re-sent until drawn, as the editor re-sends on the frame's ready: the overlay may still be installing.
  await expect(async () => {
    await post([{ id: "maya", name: "Maya", color: "#0e9f6e", src, label: "<StatCard>" }]);
    await expect(box).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(box).toHaveClass("k-sel");
  await expect(box.locator("i")).toHaveCount(0);
  await expect(box).toHaveCSS("border-top-color", "rgb(14, 159, 110)");
  await expect(box).toHaveCSS("border-top-style", "solid");
  await expect(box).toHaveCSS("pointer-events", "none");
  await expect(chip).toHaveText("Maya · StatCard");
  await expect(chip).toHaveCSS("background-color", "rgb(14, 159, 110)");
  await expect(chip).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(chip).toHaveCSS("height", "20px");
  const [t, b, c] = await Promise.all(
    [target, box, chip].map((l) => l.evaluate((el) => (({ left, top, width, height }) => ({ left, top, width, height }))(el.getBoundingClientRect()))),
  );
  expect(b).toEqual(t);
  expect(c!.left).toBe(t!.left);
  // 24 px above the box (20 px chip, 4 px clear), or just inside its top when there is no room above.
  expect(c!.top).toBe(t!.top >= 24 ? t!.top - 24 : Math.max(0, t!.top) + 2);

  // A colour outside the person set (the legacy Cloud blue) is never drawn blue.
  await post([{ id: "dev", name: "Dev", color: "#2B59FF", src }]);
  const dev = frame.locator('[data-inspa-overlay="peer-select"][data-peer-id="dev"]');
  await expect(dev).toBeVisible();
  await expect(box).toHaveCount(0);
  expect(["rgb(14, 159, 110)", "rgb(14, 116, 144)", "rgb(180, 83, 9)", "rgb(109, 40, 217)"]).toContain(
    await dev.evaluate((el) => getComputedStyle(el).borderTopColor),
  );
  await post([]);
  await expect(frame.locator('[data-inspa-overlay^="peer-sel"]')).toHaveCount(0);
});

test("a teammate's selection sent before its element renders is drawn once it does (#528)", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = await open(page);
  const target = frame.locator("h1[data-inspa-src]").first();
  const src = await target.getAttribute("data-inspa-src");
  expect(src).toBeTruthy();
  const post = (selections: unknown[]) =>
    page.evaluate(({ sel, msg }) => (document.querySelector(sel) as HTMLIFrameElement).contentWindow!.postMessage(msg, "*"), {
      sel: APP_FRAME,
      msg: { type: "inspa:peer-selections", version: PROTOCOL_VERSION, selections },
    });
  const box = frame.locator('[data-inspa-overlay="peer-select"][data-peer-id="maya"]');
  const chip = frame.locator('[data-inspa-overlay="peer-selchip"][data-peer-id="maya"]');
  const maya = { id: "maya", name: "Maya", color: "#0e9f6e", src, label: "<StatCard>" };
  // The overlay is listening (it may still be installing): drawn on the element that is there, then cleared.
  await expect(async () => {
    await post([maya]);
    await expect(box).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await post([]);
  await expect(box).toHaveCount(0);

  // The app has not drawn the element yet (as on a reload, when the editor re-sends at frame ready): take the h1 out.
  await target.evaluate((h1) => {
    const w = window as unknown as { __held: { h1: Element; mark: Comment } };
    const mark = document.createComment("held");
    h1.replaceWith(mark);
    w.__held = { h1, mark };
  });
  await expect(frame.locator(`[data-inspa-src="${src}"]`)).toHaveCount(0);
  await post([maya]);
  await expect(box).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(box).toBeHidden();
  await expect(chip).toBeHidden();

  // It renders: no new message from the editor, and the selection is drawn on it.
  await frame.locator("body").evaluate(() => {
    const { h1, mark } = (window as unknown as { __held: { h1: Element; mark: Comment } }).__held;
    mark.replaceWith(h1);
  });
  await expect(box).toBeVisible({ timeout: 2_000 });
  await expect(chip).toHaveText("Maya · StatCard");
  await expect(chip).toBeVisible();
  const [t, b] = await Promise.all(
    [target, box].map((l) => l.evaluate((el) => (({ left, top, width, height }) => ({ left, top, width, height }))(el.getBoundingClientRect()))),
  );
  expect(b).toEqual(t);
  await post([]);
});

test.describe("reduced motion", () => {
  // The config already runs every spec with reduced motion (#744); this says so here.
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("an update jumps: no frame in between", async ({ page }) => {
    test.setTimeout(120_000);
    const frame = await open(page);
    await sendPeers(page, [{ id: "maya", name: "Maya", color: "#0e9f6e", x: 200, y: 150 }]);
    await expect(frame.locator('[data-peer-id="maya"]')).toBeVisible();
    const xs = await sampleWhile(page, "maya", 500, () => sendPeers(page, [{ id: "maya", name: "Maya", color: "#0e9f6e", x: 600, y: 150 }]));
    expect(new Set(xs), `left per frame: ${xs.join(",")}`).toEqual(new Set([198, 598]));
    expect(xs.at(-1)).toBe(598);
  });
});
