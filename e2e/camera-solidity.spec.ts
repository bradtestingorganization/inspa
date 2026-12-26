// CS-1 camera solidity (master doc › PM-Specs-CS; V3-02 MO-CV-3; #1526): the camera never moves unless someone asked.
// A scripted session on the ledgerly demo with the fake agent reads the camera trace (window.__inspaCameraTrace, every
// move with its request kind) after each step and checks the rules:
// - no move breaks a rule: a panel or chrome request never zooms;
// - after the first open settles, no "open" fit again (a panel, ⌘\, a selection never refit);
// - a pan-only move (panel, chrome) never jumps more than 24 px in one write that no spring explains;
// - reload puts the camera back where it was, and nothing moves it after.
// Part 3: the whole CS-1 session runs for 90 s (CS_SESSION_MS): rounds of panels, a selection, typing in the composer
// and ⌘\ twice, a screen found mid-session (SR-6, `inspa:routes-added`; the canvas goes to it), then reload. CS_VIDEO=1 records it with the
// trace drawn over the canvas (the polish evidence).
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

// The polish evidence: a video of the session with the trace drawn over it.
const VIDEO = !!process.env.CS_VIDEO;
if (VIDEO) test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

// A fresh demo per run: the session adds a screen, and a repeat (--repeat-each) starts clean.
test.beforeEach(async () => {
  test.setTimeout(240_000);
  app = makeDemoCopy(".e2e-camera-solidity-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  inspa = undefined;
  app = "";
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

/** Draws the trace's last moves over the canvas (CS_VIDEO only): kind, jump and zoom, newest at the bottom. */
function traceOverlay() {
  // The top window only: the frames' own documents get init scripts too.
  if (window !== window.top) return;
  const draw = () => {
    const w = window as unknown as { __inspaCameraTrace?: () => Move[] };
    let box = document.getElementById("cs-trace");
    if (!box && document.body) {
      box = document.createElement("pre");
      box.id = "cs-trace";
      box.setAttribute("aria-hidden", "true");
      box.style.cssText =
        "position:fixed;left:72px;bottom:72px;z-index:2147483647;margin:0;padding:8px 10px;pointer-events:none;" +
        "font:11px/1.35 ui-monospace,monospace;color:#e8e8e8;background:rgba(16,16,16,.82);border-radius:8px;min-width:420px;white-space:pre";
      document.body.appendChild(box);
    }
    if (box) {
      const all = w.__inspaCameraTrace?.() ?? [];
      const step = (window as unknown as { __csStep?: string }).__csStep ?? "";
      const rows = all.slice(-8).map((m) => {
        const px = (innerWidth / 2 - m.from.x) / m.from.zoom;
        const py = (innerHeight / 2 - m.from.y) / m.from.zoom;
        const j = Math.hypot(px * m.to.zoom + m.to.x - innerWidth / 2, py * m.to.zoom + m.to.y - innerHeight / 2);
        return `${(m.t / 1000).toFixed(2).padStart(7)}s  ${m.kind.padEnd(8)} ${j.toFixed(1).padStart(6)} px  zoom ${m.to.zoom.toFixed(3)}`;
      });
      box.textContent = `camera trace · ${all.length} moves · step: ${step}\n${rows.join("\n") || "(no moves)"}`;
    }
    setTimeout(draw, 120);
  };
  draw();
}

/** Names the step on the overlay. */
const stepName = (page: Page, name: string) =>
  VIDEO ? page.evaluate((n) => ((window as unknown as { __csStep?: string }).__csStep = n), name) : Promise.resolve();

const chromeHidden = (page: Page) => page.getByTestId("editor-chrome-default").evaluate((el) => el.hasAttribute("data-hidden"));

test("camera solidity: a 90 s session moves the camera only as asked", async ({ page }) => {
  // CS-1: a 90 s scripted session (CS_SESSION_MS shortens it while working on it).
  const SESSION_MS = Number(process.env.CS_SESSION_MS ?? 90_000);
  test.setTimeout(SESSION_MS + 180_000);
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
  if (VIDEO) await page.addInitScript(traceOverlay);
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
  await cameraStill(page);
  // On a cold open the pages bar arrives seconds after the first fit. Wait for it, so any move it made is in the
  // opening's window, not a round's.
  await page
    .getByTestId("editor-pages-bar")
    .waitFor({ state: "visible", timeout: 20_000 })
    .catch(() => {});
  await cameraStill(page);
  const opening = await drain(page);
  expect(opening.length, "the first open placed the camera").toBeGreaterThan(0);
  checkRules("first open", opening, ["open", "restore"]);
  // The first open fits once (MO-CV-5: the camera starts at the fit). Chrome that arrives after it (the pages bar) is
  // discovery, and discovery never moves the camera: no second "open" fit (product on #1526; part 3 saw it jump 27 px).
  expect(
    opening.slice(1).filter((m) => m.kind === "open"),
    `first open: refit after the first placement (${JSON.stringify(opening)})`,
  ).toEqual([]);

  const t0 = Date.now();
  const ids = ["s2", "s1", "s3"];
  let screens = 3;
  for (let round = 0; round === 0 || Date.now() - t0 < SESSION_MS; round++) {
    const r = `round ${round + 1}`;

    // A panel opens and closes (⌘3, History): the room it needs is a pan, and the close goes back.
    await stepName(page, `${r}: History panel`);
    await page.keyboard.press("ControlOrMeta+3");
    await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-expanded", "true");
    await cameraStill(page);
    checkRules(`${r} panel open`, await drain(page), ["panel"]);
    await page.keyboard.press("ControlOrMeta+3");
    await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-expanded", "false");
    await cameraStill(page);
    checkRules(`${r} panel close`, await drain(page), ["panel"]);

    // Select a frame from its header: only a pan may keep it clear.
    const id = ids[round % ids.length]!;
    // The round before may have left it off screen: ⇧1 shows every page.
    await page.keyboard.press("Shift+Digit1");
    await cameraStill(page);
    checkRules(`${r} show all`, await drain(page), ["fit"]);
    await stepName(page, `${r}: select ${id}`);
    await page
      .locator(`[data-frame="${id}"]`)
      .getByTestId("editor-frame-header")
      .click({ position: { x: 24, y: 10 } });
    await expect(page.locator(`[data-frame="${id}"]`)).toHaveAttribute("data-selected", "");
    await cameraStill(page);
    checkRules(`${r} select`, await drain(page), ["panel", "chrome"]);

    // Type in the composer: opening Chat may pan, typing never moves the camera.
    await stepName(page, `${r}: type in the composer`);
    const input = page.getByTestId("composer-input");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(input).toBeFocused();
    await cameraStill(page);
    // Every page was in view: when they don't fit beside Chat, it is their fit, zooming out only (MO-CV-3, #1157).
    const room = await drain(page);
    checkRules(`${r} chat open`, room, ["panel", "fit"]);
    for (const m of room) expect(m.to.zoom, `${r} chat open: zoomed in`).toBeLessThanOrEqual(m.from.zoom + 1e-3);
    await input.pressSequentially("Tidy the spacing here", { delay: 60 });
    await cameraStill(page);
    checkRules(`${r} typing`, await drain(page), []);
    await input.fill("");
    await page.keyboard.press("Escape");

    // ⌘\ hides the chrome and shows it again (V3-05 MO-ISL-2/3, #1226): the camera stays put both ways.
    await stepName(page, `${r}: ⌘\\ hide`);
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect.poll(() => chromeHidden(page), { message: "⌘\\ hid the chrome" }).toBe(true);
    await cameraStill(page);
    checkRules(`${r} hide chrome`, await drain(page), []);
    await stepName(page, `${r}: ⌘\\ show`);
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect.poll(() => chromeHidden(page), { message: "⌘\\ showed the chrome" }).toBe(false);
    await cameraStill(page);
    checkRules(`${r} show chrome`, await drain(page), []);

    // A screen found mid-session (SR-6, the host's path for pages a run added): the canvas goes to it.
    if (round === 0) {
      await stepName(page, `${r}: a screen appears`);
      await page.evaluate(() => window.dispatchEvent(new CustomEvent("inspa:routes-added", { detail: { routes: ["/settings"] } })));
      screens++;
      await expect(page.getByTestId("editor-frame")).toHaveCount(screens, { timeout: 15_000 });
      await page.waitForTimeout(800);
      await cameraStill(page);
      checkRules(`${r} screen found`, await drain(page), ["focus"]);
    }

    // Deselect, then idle: nothing moves on its own.
    await stepName(page, `${r}: idle`);
    await page.keyboard.press("Escape");
    await cameraStill(page);
    checkRules(`${r} deselect`, await drain(page), ["panel", "chrome"]);
    expect(await watchCamera(page, 1500), `${r}: an idle camera moved`).toEqual([]);
    expect(await drain(page), `${r}: an idle camera moved`).toEqual([]);
  }

  // Reload: the camera comes back where it was (saved once still), and nothing moves it after.
  await stepName(page, "reload");
  const before = await page.locator("[data-world]").evaluate((w) => (w as HTMLElement).style.transform);
  // The camera is saved once it has been still a moment (SAVE_IDLE_MS, 250 ms) and again on pagehide; watching it hold
  // still for longer than that also proves nothing moved it before the reload.
  expect(await watchCamera(page, 1000), "the camera moved before the reload").toEqual([]);
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(screens, { timeout: 30_000 });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
  await cameraStill(page);
  expect(await watchCamera(page, 1500), "the camera moved after the reload").toEqual([]);
  const reload = await drain(page);
  const after = await page.locator("[data-world]").evaluate((w) => (w as HTMLElement).style.transform);
  expect(after, `reload moved the camera (trace: ${JSON.stringify(reload.map((m) => m.kind))})`).toBe(before);
  // At most the one placement that puts the saved camera back; no fit over it.
  expect(
    reload.filter((m) => m.kind !== "restore"),
    `reload: moves other than the restore: ${JSON.stringify(reload)}`,
  ).toEqual([]);
  expect(Date.now() - t0, "the session ran its full length").toBeGreaterThanOrEqual(Math.min(SESSION_MS, 90_000));
});
