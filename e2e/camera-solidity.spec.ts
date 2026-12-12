// CS-1 camera solidity (master doc › PM-Specs-CS; V3-02 MO-CV-3; #1526): the camera never moves unless someone asked.
// A scripted session on the ledgerly demo with the fake agent reads the camera trace (window.__inspaCameraTrace, every
// move with its request kind) after each step and checks the rules:
// - no move breaks a rule: a panel or chrome request never zooms;
// - after the first open settles, no "open" fit again (a panel, ⌘\, a selection never refit);
// - a pan-only move (panel, chrome) never jumps more than 24 px in one write that no spring explains;
// - reload puts the camera back where it was, and nothing moves it after.
import type { ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const screen = (id: string, route: string, label: string, x: number, y: number) => ({ id, route, label, viewport: "desktop", x, y, w: 1280, h: 800 });
const WORKSPACE = {
  schemaVersion: 2,
  screens: [screen("s1", "/dashboard", "Dashboard", 0, 0), screen("s2", "/invoices", "Invoices", 1440, 0), screen("s3", "/customers", "Customers", 0, 1000)],
};

// The camera's motion is the subject: full motion (the config's default is reduced, where every move is a jump by design).
test.use({ contextOptions: { reducedMotion: "no-preference" } });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-camera-solidity-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

type Cam = { x: number; y: number; zoom: number };
type Move = { t: number; kind: string; from: Cam; to: Cam };

/** The trace's moves since the last drain (the page keeps a ring of 240; the test keeps them all). */
async function drain(page: Page): Promise<Move[]> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __inspaCameraTrace?: () => Move[];
      __drained?: number;
    };
    const all = w.__inspaCameraTrace?.() ?? [];
    const since = w.__drained ?? -Infinity;
    const fresh = all.filter((m) => m.t > since);
    if (all.length) w.__drained = all[all.length - 1]!.t;
    return fresh.map((m) => ({
      t: m.t,
      kind: m.kind,
      from: { ...m.from },
      to: { ...m.to },
    }));
  });
}

/**
 * Watches the world layer's transform on every frame for `ms` and returns each change it saw: an idle camera's window
 * is observed frame by frame (a single-frame jump shows), not slept through.
 */
async function watchCamera(page: Page, ms: number): Promise<string[]> {
  return page.evaluate(
    (span) =>
      new Promise<string[]>((resolve) => {
        const w = document.querySelector<HTMLElement>("[data-world]");
        let last = w?.style.transform ?? "";
        const changes: string[] = [];
        const t0 = performance.now();
        const tick = () => {
          const t = w?.style.transform ?? "";
          if (t !== last) changes.push(`${(performance.now() - t0).toFixed(0)} ms: ${last} -> ${t}`);
          last = t;
          if (performance.now() - t0 >= span) return resolve(changes);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

/** Waits until the camera is still: the world layer's transform is the same for ten frames running. */
async function cameraStill(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const w = document.querySelector<HTMLElement>("[data-world]");
        let last = "";
        let same = 0;
        const t0 = performance.now();
        const tick = () => {
          const t = w?.style.transform ?? "";
          same = t === last ? same + 1 : 0;
          last = t;
          if (same >= 10 || performance.now() - t0 > 5000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

const PAN_ONLY = new Set(["panel", "chrome"]);
const VW = 1440;
const VH = 900;

/** How far the canvas point under the window's centre moved on screen in one move (cameraRequest.ts moveJump). */
function jump(m: Move): number {
  const px = (VW / 2 - m.from.x) / m.from.zoom;
  const py = (VH / 2 - m.from.y) / m.from.zoom;
  return Math.hypot(px * m.to.zoom + m.to.x - VW / 2, py * m.to.zoom + m.to.y - VH / 2);
}

function checkRules(step: string, moves: Move[], allowed: readonly string[]) {
  for (const m of moves) {
    expect(allowed, `${step}: a ${m.kind} move nobody asked for (${JSON.stringify(m)})`).toContain(m.kind);
    if (PAN_ONLY.has(m.kind)) {
      expect(Math.abs(m.to.zoom - m.from.zoom), `${step}: a ${m.kind} move zoomed`).toBeLessThan(1e-6);
      // Over 24 px in one write is a jump unless it is a frame of the spring the request started (under a 4x throttle
      // the spring's frames are ~100 ms apart, so a frame of it can cover more): a lone write is a teleport.
      const animated = moves.filter((o) => o.kind === m.kind).length > 1;
      if (!animated) expect(jump(m), `${step}: a ${m.kind} move jumped in one write`).toBeLessThanOrEqual(24);
    }
  }
}

test("camera solidity: panels, ⌘\\, a selection and reload move the camera only as asked", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: VW, height: VH });
  // CS-1 acceptance: under CPU throttle 4x (CS_THROTTLE=0 turns it off).
  const rate = Number(process.env.CS_THROTTLE ?? 4);
  if (rate > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
  await cameraStill(page);
  const opening = await drain(page);
  expect(opening.length, "the first open placed the camera").toBeGreaterThan(0);
  checkRules("first open", opening, ["open", "restore"]);

  // A panel opens and closes (⌘1, Screens): the room it needs is a pan, and the close goes back.
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByRole("button", { name: "Screens", exact: true })).toHaveAttribute("aria-expanded", "true");
  await cameraStill(page);
  checkRules("panel open", await drain(page), ["panel"]);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByRole("button", { name: "Screens", exact: true })).toHaveAttribute("aria-expanded", "false");
  await cameraStill(page);
  checkRules("panel close", await drain(page), ["panel"]);

  // Select a frame from its header (the inspector opens beside it): only a pan keeps it clear.
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await expect(page.locator('[data-frame="s2"]')).toHaveAttribute("data-selected", "");
  await cameraStill(page);
  checkRules("select", await drain(page), ["panel", "chrome"]);

  // ⌘\ hides the chrome and shows it again: pans only, never a refit.
  await page.keyboard.press("ControlOrMeta+Backslash");
  await cameraStill(page);
  checkRules("hide chrome", await drain(page), ["panel", "chrome"]);
  await page.keyboard.press("ControlOrMeta+Backslash");
  await cameraStill(page);
  checkRules("show chrome", await drain(page), ["panel", "chrome"]);

  // Idle: nothing moves on its own.
  expect(await watchCamera(page, 1500), "an idle camera moved").toEqual([]);
  expect(await drain(page), "an idle camera moved").toEqual([]);

  // Reload: the camera comes back where it was (saved once still), and nothing moves it after.
  await page.keyboard.press("Escape");
  await cameraStill(page);
  await drain(page);
  const before = await page.locator("[data-world]").evaluate((w) => (w as HTMLElement).style.transform);
  // The camera is saved once it has been still a moment (SAVE_IDLE_MS, 250 ms) and again on pagehide; watching it hold
  // still for longer than that also proves nothing moved it before the reload.
  expect(await watchCamera(page, 1000), "the camera moved before the reload").toEqual([]);
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
  await cameraStill(page);
  expect(await watchCamera(page, 1500), "the camera moved after the reload").toEqual([]);
  const reload = await drain(page);
  const after = await page.locator("[data-world]").evaluate((w) => (w as HTMLElement).style.transform);
  expect(after, `reload moved the camera (trace: ${JSON.stringify(reload.map((m) => m.kind))})`).toBe(before);
  // At most the one placement that puts the saved camera back; no fit over it.
  const kinds = reload.map((m) => m.kind);
  expect(
    kinds.filter((k) => k !== "restore"),
    `reload: moves other than the restore: ${JSON.stringify(reload)}`,
  ).toEqual([]);
});
