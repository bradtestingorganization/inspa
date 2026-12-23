#!/usr/bin/env node
// Canvas startup / screen-loading harness (founder: "increase performance on loading screens").
//
// Starts its own `inspa` on a throwaway copy of examples/ledgerly with a 16-screen canvas, twice on the same copy:
//   cold: a fresh project (no screenshots on disk), then
//   warm: inspa restarted on the same project (what a second `inspa` start finds on disk), each in a fresh browser.
// Per run it records, from the moment the CLI is spawned (`cli`) and from the page's navigation (the rest):
//   cli        the CLI's startup: spawn -> "Inspa is running at ..."
//   screens    the canvas has drawn its screens
//   useful     every screen in view shows the app (a loaded screenshot or a loaded live frame) and no loading screen covers it
//   overlay    the canvas's loading screen ("Loading N screens...") has gone (or never showed)
//   allLive    every screen's live frame has loaded
//   req        requests made by the browser until allLive: all / to the app's dev server / screenshots
//   cpu        the browser's CPU time (all processes, CDP SystemInfo) until allLive
//   heap       the UI page's JS heap at allLive
// Nothing is asserted. Run from product/ after building (`npm run build -w @inspa/core -w @inspa/vite-plugin -w inspa -w @inspa/ui`):
//   node scripts/canvas-load-perf.mjs [--screens 16] [--runs cold,warm] [--json out.json] [--headed]
// It stops only the servers it started and removes the copy when done.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const product = fileURLToPath(new URL("..", import.meta.url));
const isWindows = process.platform === "win32";
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const SCREEN_COUNT = Number(opt("screens", "16"));
const RUNS = opt("runs", "cold,warm").split(",");
const HEADED = args.includes("--headed");
const SHOT_DIR = opt("shots", "");
const SHOT_LABEL = opt("shot-label", "run");
const SHOT_TIMES = (opt("shot-times", "") || "500,1200,2500,4000").split(",").map(Number);
// --reduced: prefers-reduced-motion (no splash, no fades): the canvas's own loading from the first frame.
const REDUCED = args.includes("--reduced");
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
/** The copy's dev server port (never 5173, 5190 or 4400). */
const DEV_PORT = Number(opt("dev-port", "5391"));

// INSPA_CLI_BIN / INSPA_UI_DIR / INSPA_PLUGIN_DIR: another build (a baseline) to compare with.
const cliBin = process.env.INSPA_CLI_BIN || join(product, "packages", "cli", "bin", "inspa.js");
const uiDir = process.env.INSPA_UI_DIR || join(product, "packages", "ui", "dist");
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
  const dir = mkdtempSync(join(product, "examples", ".perf-load-"));
  const skip = new Set(["node_modules", "dist", ".inspa"]);
  cpSync(join(product, "examples", "ledgerly"), dir, { recursive: true, filter: (src) => !skip.has(basename(src)) });
  // Its own dev server on a spare port: on 5173 the CLI would attach to whatever dev server is already there.
  const cfg = join(dir, "vite.config.ts");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("defineConfig({", `defineConfig({ server: { port: ${DEV_PORT}, strictPort: true },`));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  mkdirSync(join(dir, ".inspa"), { recursive: true });
  writeFileSync(join(dir, ".inspa", ".gitignore"), "*\n");
  writeFileSync(join(dir, ".inspa", "workspace.json"), JSON.stringify({ schemaVersion: 1, screens: SCREENS }, null, 2));
  mkdirSync(join(dir, "node_modules", "@inspa"), { recursive: true });
  symlinkSync(process.env.INSPA_PLUGIN_DIR || join(product, "packages", "vite-plugin"), join(dir, "node_modules", "@inspa", "vite-plugin"), "junction");
  return dir;
}

/** The copy's own Vite dev server on DEV_PORT (the CLI is pointed at it with --url, so it never attaches to another). */
function startDev(cwd) {
  const t0 = Date.now();
  const child = spawn(process.execPath, [join(product, "node_modules", "vite", "bin", "vite.js"), "--port", String(DEV_PORT), "--strictPort"], {
    cwd,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["pipe", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  let log = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`vite did not start in 60s:\n${log}`)), 60_000);
    const onData = (buf) => {
      log += buf.toString();
      if (/ready in|Local:/.test(log)) {
        clearTimeout(timer);
        resolve({ child, url: `http://localhost:${DEV_PORT}/`, ms: Date.now() - t0 });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`vite exited (${code}):\n${log}`));
    });
  });
}

function startInspa(cwd, devUrl) {
  let log = "";
  const t0 = Date.now();
  // Port 0: a free port, never the founder's. stdin stays an open pipe: the CLI stops when its stdin closes.
  const child = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0", "--url", devUrl], {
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
        resolve({ child, url: m[1], ms: Date.now() - t0, log: () => log });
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
    else process.kill(-child.pid, "SIGTERM");
    setTimeout(resolve, 5000);
  });
}

/** Installed before the UI loads (top frame only): when each iframe loads, and a probe of what the canvas shows. */
function instrument() {
  if (window.top !== window) return;
  const loads = new WeakMap();
  window.__loads = loads;
  document.addEventListener(
    "load",
    (e) => {
      const t = e.target;
      if (t instanceof HTMLIFrameElement && t.src && t.src !== "about:blank") loads.set(t, performance.now());
    },
    true,
  );
  window.__probe = () => {
    const vw = innerWidth;
    const vh = innerHeight;
    const screens = [...document.querySelectorAll('[data-testid="canvas-screen"]')];
    // What covers the canvas: its loading screen, or the splash until it starts to leave.
    const overlay = !!document.querySelector('[data-testid="canvas-loading"], [data-testid="splash"]:not([data-leaving])');
    let inView = 0;
    let shown = 0;
    let live = 0;
    for (const s of screens) {
      const f = s.querySelector("iframe.ip-screen-frame");
      const frameLoaded = !!f && loads.has(f) && f.dataset.loading === undefined;
      if (frameLoaded || (f && loads.has(f))) live++;
      const r = s.getBoundingClientRect();
      if (r.right < 0 || r.bottom < 0 || r.left > vw || r.top > vh || r.width < 2) continue;
      inView++;
      const img = s.querySelector('img.ip-screen-shot[data-loaded="true"]');
      if (frameLoaded || (f && loads.has(f)) || img) shown++;
    }
    return { t: performance.now(), screens: screens.length, overlay, inView, shown, live };
  };
}

async function cpuTotal(browserCdp) {
  try {
    const { processInfo } = await browserCdp.send("SystemInfo.getProcessInfo");
    return processInfo.reduce((a, p) => a + p.cpuTime, 0) * 1000;
  } catch {
    return NaN;
  }
}

async function run(label, dir) {
  const dev = await startDev(dir);
  const inspa = await startInspa(dir, dev.url).catch(async (e) => {
    await killTree(dev.child);
    throw e;
  });
  if (process.env.LOAD_PERF_LOG) console.log(inspa.log());
  const browser = await chromium.launch({ headless: !HEADED });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(REDUCED ? { reducedMotion: "reduce" } : {}) });
    await ctx.addInitScript(instrument);
    const page = await ctx.newPage();
    const browserCdp = await browser.newBrowserCDPSession();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Performance.enable");
    const appOrigin = new URL(inspa.url).origin;
    const req = { all: 0, app: 0, shots: 0, ui: 0 };
    let counting = true;
    const appPaths = new Map();
    const uiTimes = [];
    page.on("requestfinished", (r) => {
      if (!process.env.LOAD_PERF_DUMP) return;
      const u = new URL(r.url());
      if (u.origin === appOrigin) uiTimes.push(`${Math.round(r.timing().responseEnd)}ms ${u.pathname}`);
    });
    page.on("request", (r) => {
      if (!counting) return;
      req.all++;
      const u = new URL(r.url());
      if (u.pathname === "/api/canvas/shot") req.shots++;
      else if (u.origin === appOrigin) req.ui++;
      else {
        req.app++;
        if (process.env.LOAD_PERF_DUMP) appPaths.set(u.pathname, (appPaths.get(u.pathname) ?? 0) + 1);
      }
    });
    const cpu0 = await cpuTotal(browserCdp);
    if (process.env.LOAD_PERF_PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    await page.goto(inspa.url);
    const marks = { screens: null, useful: null, overlay: null, allLive: null };
    const deadline = Date.now() + 90_000;
    const taken = new Set();
    while (Date.now() < deadline) {
      const p = await page.evaluate(() => window.__probe());
      // --shots <dir>: what the designer sees at these moments after the page opened.
      for (const at of SHOT_TIMES) {
        if (SHOT_DIR && p.t >= at && !taken.has(at)) {
          taken.add(at);
          await page.screenshot({ path: join(SHOT_DIR, `${SHOT_LABEL}-${label}-${String(at).padStart(4, "0")}ms.png`) });
        }
      }
      if (process.env.LOAD_PERF_TRACE && p.t < 7000)
        console.log(JSON.stringify(p), await page.evaluate(() => document.body.innerText.slice(0, 80).replace(/\s+/g, " ")));
      if (p.screens >= SCREEN_COUNT && marks.screens === null) {
        marks.screens = p.t;
        if (process.env.LOAD_PERF_PROFILE) {
          const { profile } = await cdp.send("Profiler.stop");
          const self = new Map();
          const byId = new Map(profile.nodes.map((n) => [n.id, n]));
          profile.samples.forEach((id, i) => {
            const n = byId.get(id);
            const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber + 1}`;
            self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
          });
          console.log(
            [...self]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 25)
              .map(([k, v]) => `${v.toFixed(0).padStart(6)} ms ${k}`)
              .join("\n"),
          );
        }
      }
      if (p.screens >= SCREEN_COUNT && !p.overlay && marks.overlay === null) marks.overlay = p.t;
      if (p.screens >= SCREEN_COUNT && !p.overlay && p.inView > 0 && p.shown >= p.inView && marks.useful === null) marks.useful = p.t;
      if (p.screens >= SCREEN_COUNT && p.live >= SCREEN_COUNT && marks.allLive === null) marks.allLive = p.t;
      if (marks.useful !== null && marks.allLive !== null && marks.overlay !== null && (!SHOT_DIR || taken.size === SHOT_TIMES.length)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    counting = false;
    // Before a warm run: stay open until the CLI has kept its screenshots on disk (it shoots them in the background,
    // once the canvas has stopped asking), as a designer's session would; at most 45 s.
    if (label === "cold" && RUNS.includes("warm")) {
      const shots = join(dir, ".inspa", "cache", "shots");
      const count = () => {
        try {
          return readdirSync(shots).filter((n) => n.endsWith(".png")).length;
        } catch {
          return 0;
        }
      };
      let last = -1;
      let stableSince = Date.now();
      for (const end = Date.now() + 45_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
        const n = count();
        if (n !== last) {
          last = n;
          stableSince = Date.now();
        } else if (n > 0 && Date.now() - stableSince > 4000) break;
      }
      console.log(`(cold: ${last} screenshot(s) kept on disk for the warm run)`);
    }
    const cpu = (await cpuTotal(browserCdp)) - cpu0;
    const { metrics } = await cdp.send("Performance.getMetrics");
    const heap = metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
    if (process.env.LOAD_PERF_DUMP) {
      const groups = new Map();
      for (const [p, n] of appPaths) {
        const g = p.includes("vite-plugin")
          ? "overlay"
          : p.startsWith("/node_modules/.vite")
            ? "deps"
            : p.startsWith("/@")
              ? p.split("/").slice(0, 2).join("/")
              : p.startsWith("/src")
                ? "src"
                : p;
        groups.set(g, (groups.get(g) ?? 0) + n);
      }
      console.log("app requests by group:", JSON.stringify(Object.fromEntries(groups)), "distinct", appPaths.size);
      console.log(
        "overlay paths:",
        [...appPaths.keys()]
          .filter((p) => p.includes("vite-plugin"))
          .slice(0, 6)
          .join(" "),
      );
      console.log("ui requests:", uiTimes.join("\n  "));
    }
    const r = (v) => (v === null ? null : Math.round(v));
    const out = {
      run: label,
      dev: dev.ms,
      cli: inspa.ms,
      screens: r(marks.screens),
      useful: r(marks.useful),
      overlay: r(marks.overlay),
      allLive: r(marks.allLive),
      req,
      cpuMs: Math.round(cpu),
      heapMB: Math.round(heap / 1e5) / 10,
    };
    console.log(
      `${label.padEnd(5)} dev ${out.dev} ms | cli ${out.cli} ms | screens ${out.screens} | useful ${out.useful} | overlay gone ${out.overlay} | all live ${out.allLive} ms | ` +
        `req ${req.all} (app ${req.app}, shots ${req.shots}, ui ${req.ui}) | cpu ${out.cpuMs} ms | heap ${out.heapMB} MB`,
    );
    return out;
  } finally {
    await browser.close().catch(() => undefined);
    await killTree(inspa.child);
    await killTree(dev.child);
  }
}

const REPEAT = Number(opt("repeat", "1"));
const results = [];
for (let n = 0; n < REPEAT; n++) {
  const dir = makeCopy();
  try {
    for (const label of RUNS) results.push(await run(label, dir));
  } finally {
    // The plugin link first: never follow it into this checkout.
    try {
      unlinkSync(join(dir, "node_modules", "@inspa", "vite-plugin"));
    } catch {
      /* already gone */
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
// Medians per run kind (this machine is shared: single runs are noisy).
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};
const summary = RUNS.map((label) => {
  const rs = results.filter((r) => r.run === label);
  const m = (f) => median(rs.map(f));
  return {
    run: label,
    n: rs.length,
    dev: m((r) => r.dev),
    cli: m((r) => r.cli),
    screens: m((r) => r.screens),
    useful: m((r) => r.useful),
    overlay: m((r) => r.overlay),
    allLive: m((r) => r.allLive),
    req: m((r) => r.req.all),
    appReq: m((r) => r.req.app),
    shots: m((r) => r.req.shots),
    cpuMs: m((r) => r.cpuMs),
    heapMB: m((r) => r.heapMB),
  };
});
if (REPEAT > 1) for (const s of summary) console.log("median", JSON.stringify(s));
const json = opt("json", "");
if (json) writeFileSync(json, JSON.stringify({ screens: SCREEN_COUNT, results, summary }, null, 2));
