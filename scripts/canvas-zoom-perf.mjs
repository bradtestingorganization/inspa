#!/usr/bin/env node
// Canvas zoom/pan performance harness (founder: "everything still reloads on zoom").
//
// Starts its own `inspa` on a throwaway copy of examples/invoices with a 12-screen canvas, opens the canvas in
// Chromium (Playwright), times the start-up (until the canvas's loading screen has gone), lets the live frames load,
// then plays, each in its own measured window: a pinch (~60 Ctrl+wheel events over ~1.5 s in and back out) with wheel
// and drag pans; a deep zoom into one screen and back out past the live threshold with pauses that let the canvas
// settle; the + / − keys; and a mouse wheel with no key held. It records per window:
//   - iframe loads (`load` events on every iframe in the canvas), iframes created/removed (MutationObserver),
//     and child-frame navigations, during the gesture and in the 2 s after it;
//   - React commits (a devtools-hook counter), main-thread long tasks, and requestAnimationFrame deltas
//     (p50 / p95 / max, frames over 25 ms);
//   - requests to /api/canvas/shot and workspace saves during the gesture.
// Nothing is asserted: it prints the numbers (and writes them as JSON with --json <file>) to compare runs.
//
// Run from product/ after building the UI (`npm run build -w @inspa/ui`):
//   node scripts/canvas-zoom-perf.mjs [--headed] [--screens 12] [--rounds 1] [--json out.json]
// The CLI is this checkout's packages/cli (built), else node_modules/inspa; the UI is this checkout's packages/ui/dist
// (INSPA_UI_DIR), so the numbers are for the code in this tree. It stops its server and removes the copy when done.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const product = fileURLToPath(new URL("..", import.meta.url));
const isWindows = process.platform === "win32";
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const SCREEN_COUNT = Number(opt("screens", "12"));
const ROUNDS = Number(opt("rounds", "1"));

const ownCli = join(product, "packages", "cli", "bin", "inspa.js");
const cliBin = existsSync(join(product, "packages", "cli", "dist", "index.js")) ? ownCli : join(product, "node_modules", "inspa", "bin", "inspa.js");
const uiDir = join(product, "packages", "ui", "dist");
if (!existsSync(join(uiDir, "index.html"))) {
  console.error("Build the UI first: npm run build -w @inspa/ui");
  process.exit(1);
}

const ROUTES = ["/invoices", "/dashboard", "/customers", "/settings"];
const COLS = 4;
const SCREENS = Array.from({ length: SCREEN_COUNT }, (_, i) => ({
  id: `s${i + 1}`,
  route: ROUTES[i % ROUTES.length],
  viewport: "desktop",
  x: (i % COLS) * 1400,
  y: Math.floor(i / COLS) * 1000,
  w: 1280,
  h: 800,
}));

function git(cwd, ...a) {
  const r = spawnSync("git", ["-c", "user.name=perf", "-c", "user.email=perf@example.com", ...a], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed: ${r.stderr}`);
}

function makeCopy() {
  const dir = mkdtempSync(join(product, "examples", ".perf-canvas-zoom-"));
  const skip = new Set(["node_modules", "dist", ".inspa"]);
  cpSync(join(product, "examples", "invoices"), dir, { recursive: true, filter: (src) => !skip.has(basename(src)) });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  mkdirSync(join(dir, ".inspa"), { recursive: true });
  writeFileSync(join(dir, ".inspa", ".gitignore"), "*\n");
  writeFileSync(join(dir, ".inspa", "workspace.json"), JSON.stringify({ schemaVersion: 1, screens: SCREENS }, null, 2));
  return dir;
}

function startInspa(cwd) {
  let log = "";
  // stdin stays an open pipe: the CLI stops when its stdin closes.
  const child = spawn(process.execPath, [cliBin, "--no-open", "--port", "0"], {
    cwd,
    env: { ...process.env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_UI_DIR: uiDir },
    stdio: ["pipe", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`inspa did not start in 90s:\n${log}`)), 90_000);
    const onData = (buf) => {
      log += buf.toString();
      const m = /Inspa is running at (http:\/\/\S+)/.exec(log);
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1], log: () => log });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`inspa exited (${code}):\n${log}`));
    });
  });
}

function killTree(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
    if (isWindows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGTERM");
    setTimeout(resolve, 5000);
  });
}

/** Installed before the page loads (top frame only): counters the gesture is measured with. */
function instrument() {
  if (window.top !== window) return;
  const m = { commits: 0, loads: 0, added: 0, removed: 0, longTasks: 0, longTaskMs: 0, frames: [], on: false };
  window.__perf = m;
  // React commits: the devtools hook React calls on every commit (production builds too).
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    isDisabled: false,
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: () => {
      if (m.on) m.commits++;
    },
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    checkDCE: () => {},
  };
  // Canvas frames only: the hidden probes (.ip-canvas-scan, the design check reading pages) come and go by themselves.
  const canvasFrame = (f) => !f.classList.contains("ip-canvas-scan");
  m.which = [];
  const count = (nodes, key) => {
    if (!m.on) return;
    for (const n of nodes) {
      if (!(n instanceof Element)) continue;
      const all = [...(n.tagName === "IFRAME" ? [n] : []), ...n.querySelectorAll("iframe")].filter(canvasFrame);
      m[key] += all.length;
      for (const f of all) m.which.push(`${key === "added" ? "+" : "-"}${f.className || "iframe"} "${f.title}"`);
    }
  };
  // `load` does not reach the window from an iframe: listen on each frame the canvas makes.
  const watched = new WeakSet();
  const watch = () => {
    for (const f of document.querySelectorAll("iframe")) {
      if (watched.has(f) || !canvasFrame(f)) continue;
      watched.add(f);
      f.addEventListener("load", () => {
        if (m.on) m.loads++;
      });
    }
  };
  new MutationObserver((recs) => {
    watch();
    for (const r of recs) {
      if (r.type === "attributes" && r.target instanceof HTMLIFrameElement && canvasFrame(r.target) && m.on) m.srcChanges = (m.srcChanges ?? 0) + 1;
      count(r.addedNodes, "added");
      count(r.removedNodes, "removed");
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  try {
    new PerformanceObserver((list) => {
      if (!m.on) return;
      for (const e of list.getEntries()) {
        m.longTasks++;
        m.longTaskMs += e.duration;
      }
    }).observe({ type: "longtask", buffered: false });
  } catch {
    /* no long task timing */
  }
  let last = 0;
  let zoomWas = 0;
  const tick = (t) => {
    if (m.on && last) m.frames.push(t - last);
    last = t;
    // How far the zoom jumps from one drawn frame to the next (the inline transform, whoever wrote it): smooth zooming
    // moves a few percent a frame, a jump moves 25% at once.
    const z = Number(/scale\(([^)]+)\)/.exec(document.querySelector('[data-testid="canvas-layer"]')?.style.transform ?? "")?.[1] ?? 0);
    if (m.on && z > 0 && zoomWas > 0) m.maxStep = Math.max(m.maxStep ?? 0, Math.abs(Math.log(z / zoomWas)));
    zoomWas = z;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Main-thread time (ms) from Chrome's own counters: script, style, layout, and all tasks. */
async function metrics(cdp) {
  const { metrics: list } = await cdp.send("Performance.getMetrics");
  const get = (n) => (list.find((x) => x.name === n)?.value ?? 0) * 1000;
  return { script: get("ScriptDuration"), style: get("RecalcStyleDuration"), layout: get("LayoutDuration"), task: get("TaskDuration") };
}

async function window_(page, cdp, net, label, act) {
  await page.evaluate(() => {
    const m = window.__perf;
    Object.assign(m, { srcChanges: 0, maxStep: 0, which: [], commits: 0, loads: 0, added: 0, removed: 0, longTasks: 0, longTaskMs: 0, frames: [], on: true });
  });
  net.reset();
  const c0 = await metrics(cdp);
  const t0 = Date.now();
  await act();
  const ms = Date.now() - t0;
  const c1 = await metrics(cdp);
  const d = (k) => Math.round(c1[k] - c0[k]);
  await Promise.all(net.pending);
  const m = await page.evaluate(() => {
    const p = window.__perf;
    p.on = false;
    return { ...p, frames: [...p.frames] };
  });
  const f = [...m.frames].sort((a, b) => a - b);
  const q = (p) => Math.round((f[Math.min(f.length - 1, Math.floor(f.length * p))] ?? 0) * 10) / 10;
  if (m.which.length) console.log(`${label}: iframes ${m.which.join(", ")}`);
  return {
    label,
    ms,
    iframeLoads: m.loads,
    iframesAdded: m.added,
    iframesRemoved: m.removed,
    srcChanges: m.srcChanges ?? 0,
    frameNavigations: net.navigations,
    reactCommits: m.commits,
    scriptMs: d("script"),
    styleMs: d("style"),
    layoutMs: d("layout"),
    taskMs: d("task"),
    longTasks: m.longTasks,
    longTaskMs: Math.round(m.longTaskMs),
    frames: f.length,
    p50: q(0.5),
    p95: q(0.95),
    max: Math.round((f.at(-1) ?? 0) * 10) / 10,
    over25ms: f.filter((d) => d > 25).length,
    maxZoomStepPct: Math.round((Math.exp(m.maxStep ?? 0) - 1) * 1000) / 10,
    shotRequests: net.shots,
    workspaceSaves: net.saves,
  };
}

/**
 * Wheel events played in the page at a trackpad's cadence (Playwright's own `mouse.wheel` waits a round trip per
 * event, several times slower than a real pinch): `steps` is [deltaX, deltaY, ctrl, gapMs][]. Dispatched on the
 * canvas, where the browser delivers them to React.
 */
const wheels = (page, steps) =>
  page.evaluate(async (list) => {
    const el = document.querySelector('[data-testid="canvas-layer"]').parentElement;
    const r = el.getBoundingClientRect();
    const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const [dx, dy, ctrl, gap] of list) {
      el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...at, deltaX: dx, deltaY: dy, ctrlKey: ctrl }));
      await new Promise((res) => setTimeout(res, gap));
    }
  }, steps);

async function gesture(page, box) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // ~60 Ctrl+wheel events over ~1.5 s: in, then back out (a trackpad pinch).
  await wheels(page, Array.from({ length: 60 }, (_, i) => [0, i < 30 ? -4 : 4, true, 25]));
  // Wheel pans (two-finger scroll), ~30 events.
  await wheels(page, Array.from({ length: 30 }, (_, i) => [i < 15 ? 30 : -30, i % 2 ? 12 : -12, false, 16]));
  // A drag pan on empty canvas, there and back (real pointer input).
  await page.mouse.move(cx, box.y + box.height - 20);
  await page.mouse.down();
  for (let i = 0; i < 20; i++) await page.mouse.move(cx + i * 15, box.y + box.height - 20 - i * 5, { steps: 1 });
  for (let i = 20; i >= 0; i--) await page.mouse.move(cx + i * 15, box.y + box.height - 20 - i * 5, { steps: 1 });
  await page.mouse.up();
  await page.mouse.move(cx, cy);
  // Zoom out past the live threshold (to see everything) and straight back in (no settle in between).
  await wheels(page, Array.from({ length: 40 }, (_, i) => [0, i < 20 ? 8 : -8, true, 16]));
}

/**
 * Zooming the way people look around, with pauses long enough for the canvas to settle (> 150 ms) in between: deep into
 * the middle screen (~3x), a pause, a pan to its neighbour, a pause, all the way out past the live threshold, a pause,
 * and back to where it started.
 */
async function deepZoom(page) {
  const pinch = (dy, n) => Array.from({ length: n }, () => [0, dy, true, 16]);
  await wheels(page, pinch(-6, 20)); // in ~3.3x
  await sleep(400);
  await wheels(page, Array.from({ length: 20 }, () => [60, 0, false, 16])); // pan one screen over
  await sleep(400);
  await wheels(page, Array.from({ length: 20 }, () => [-60, 0, false, 16])); // and back
  await wheels(page, pinch(6, 20)); // back out
  await sleep(400);
  await wheels(page, pinch(8, 15)); // past the live threshold
  await sleep(400);
  await wheels(page, pinch(-8, 15)); // and back
  await sleep(400);
}

/** The zoom keys (+ / −, as the zoom menu's Zoom in / Zoom out), three each with a pause. */
async function zoomKeys(page) {
  await page.getByTestId("canvas-layer").locator("xpath=..").focus();
  for (const key of ["+", "+", "+", "-", "-", "-"]) {
    await page.keyboard.press(key);
    await sleep(350);
  }
}

async function main() {
  const dir = makeCopy();
  let inspa;
  let browser;
  try {
    inspa = await startInspa(dir);
    console.log(`inspa at ${inspa.url} (cli ${cliBin === ownCli ? "this tree" : "node_modules/inspa"}, ui ${uiDir})`);
    browser = await chromium.launch({ headless: !flag("headed") });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.addInitScript(instrument);
    const net = { shots: 0, saves: 0, navigations: 0, pending: [], reset() { this.shots = 0; this.saves = 0; this.navigations = 0; this.pending = []; } };
    page.on("request", (r) => {
      const u = r.url();
      if (u.includes("/api/canvas/shot")) net.shots++;
      if (u.includes("/api/workspace") && r.method() !== "GET") net.saves++;
    });
    page.on("framenavigated", (f) => {
      if (f === page.mainFrame() || f.parentFrame() !== page.mainFrame()) return;
      // Not the hidden probes (see instrument()).
      net.pending.push(
        f
          .frameElement()
          .then((el) => el.getAttribute("class"))
          .then((cls) => {
            if (!cls?.includes("ip-canvas-scan")) net.navigations++;
          })
          .catch(() => {}),
      );
    });
    const t0 = Date.now();
    await page.goto(inspa.url);
    await page.getByTestId("canvas-home").waitFor({ timeout: 60_000 });
    // Start-up: until the canvas's loading screen has gone (a build without one: at once), and until no screen's frame
    // is loading any more.
    await page.waitForFunction(() => !document.querySelector('[data-testid="canvas-loading"]'), null, { timeout: 60_000 });
    const bootMs = Date.now() - t0;
    const bootFrames = await page.locator("iframe.ip-screen-frame").count();
    console.log(`start-up: canvas ready in ${bootMs} ms with ${bootFrames} live frames of ${SCREEN_COUNT} screens`);
    const space = page.getByTestId("canvas-layer").locator("xpath=..");
    // Zoom so that a good part of the screens are live (≥ the live threshold), then let every frame load.
    const box = await space.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByTestId("canvas-zoom").waitFor();
    await page.keyboard.down("Control");
    for (let i = 0; i < 8 && parseInt((await page.getByTestId("canvas-zoom").textContent()) ?? "0", 10) < 30; i++) {
      await page.mouse.wheel(0, -20);
      await sleep(250);
    }
    await page.keyboard.up("Control");
    await sleep(500);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const loading = await page.locator("iframe.ip-screen-frame[data-loading]").count();
      if (!loading) break;
      await sleep(500);
    }
    await sleep(2000);
    const live0 = await page.locator("iframe.ip-screen-frame").count();
    console.log(`zoom ${await page.getByTestId("canvas-zoom").textContent()}, ${live0} live frames of ${SCREEN_COUNT} screens`);
    const results = [];
    for (let r = 0; r < ROUNDS; r++) {
      const n = ROUNDS > 1 ? ` #${r + 1}` : "";
      results.push(await window_(page, cdp, net, `pinch+pan${n}`, () => gesture(page, box)));
      results.push(await window_(page, cdp, net, `after${n} (2 s)`, () => sleep(2000)));
      results.push(await window_(page, cdp, net, `deep zoom, settles${n}`, () => deepZoom(page)));
      results.push(await window_(page, cdp, net, `after${n} (2 s)`, () => sleep(2000)));
      results.push(await window_(page, cdp, net, `zoom keys${n}`, () => zoomKeys(page)));
      // A mouse wheel with no key held: 8 notches in, 8 out (zooms where the build tells a mouse from a trackpad).
      results.push(await window_(page, cdp, net, `mouse wheel${n}`, () => wheels(page, Array.from({ length: 16 }, (_, i) => [0, i < 8 ? -100 : 100, false, 60]))));
      results.push(await window_(page, cdp, net, `after${n} (2 s)`, () => sleep(2000)));
    }
    const live1 = await page.locator("iframe.ip-screen-frame").count();
    console.log(`live frames after: ${live1}`);
    // The dev server reloading every page by itself (Vite optimising dependencies it met for the first time) is not the canvas.
    const devReloads = inspa.log().split(/\r?\n/).filter((l) => /optimized dependencies changed|reloading/i.test(l));
    if (devReloads.length) console.log(`dev server reloads seen in the log:\n  ${devReloads.join("\n  ")}`);
    console.table(results);
    const out = opt("json", "");
    if (out) writeFileSync(out, JSON.stringify({ screens: SCREEN_COUNT, bootMs, bootFrames, liveBefore: live0, liveAfter: live1, results }, null, 2));
  } finally {
    await browser?.close();
    if (inspa) await killTree(inspa.child);
    for (let i = 0; i < 10 && existsSync(dir); i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        await sleep(500);
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
