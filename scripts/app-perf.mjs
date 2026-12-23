#!/usr/bin/env node
// Whole-app performance harness (founder: "it's super laggy").
//
// Starts its own `inspa` on a throwaway copy of examples/ledgerly with an 8-screen canvas, opens it in headless
// Chromium with the CPU throttled (4x by default, a laptop on battery) and plays the everyday gestures, each in its own
// measured window:
//   boot (until the canvas's loading screen has gone), pan/zoom on the canvas, focus a screen (the fly-in), hover across
//   the focused app (the overlay's hover outline), select elements (element bar, Design tab, Layers), type in the
//   composer, open/close menus and the left panel, switch the right panel's tabs, scroll the Layers tree, exit focus.
// Per window it records: React commits and how many components rendered (a devtools-hook walk of each commit, the way
// React DevTools tells a rendered fiber from a reused one), main-thread long tasks, requestAnimationFrame deltas
// (p50 / p95 / max, frames over 25 ms), Chrome's own script / style / layout time, the JS heap, and, for hover, the
// overlay's pointer → outline time (its `inspa:hover` measures, in the app frame).
// Nothing is asserted: it prints the numbers (and writes them as JSON with --json <file>) to compare runs.
//
// Run from product/ after building (`npm run build -w @inspa/core -w @inspa/vite-plugin -w inspa -w @inspa/ui`):
//   node scripts/app-perf.mjs [--headed] [--cpu 4] [--screens 8] [--json out.json] [--names]
// --names lists the components that rendered most per window (readable only with an unminified UI build, see
// INSPA_UI_DIR). --profile prints each window's CPU profile, top functions by self time with their callers.
// The CLI is this checkout's packages/cli; the UI is INSPA_UI_DIR or this checkout's packages/ui/dist; the overlay is
// INSPA_PLUGIN_DIR or this checkout's packages/vite-plugin (linked into the copy, so a baseline build can be compared).
// It stops its server and removes the copy when done.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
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
const SCREEN_COUNT = Number(opt("screens", "8"));
const CPU = Number(opt("cpu", "4"));
const NAMES = flag("names");
// --profile: a CPU profile per window, its top functions by self time printed (readable with an unminified UI build).
const PROFILE = flag("profile");

const cliBin = join(product, "packages", "cli", "bin", "inspa.js");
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
  const dir = mkdtempSync(join(product, "examples", ".perf-app-"));
  const skip = new Set(["node_modules", "dist", ".inspa"]);
  cpSync(join(product, "examples", "ledgerly"), dir, { recursive: true, filter: (src) => !skip.has(basename(src)) });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  mkdirSync(join(dir, ".inspa"), { recursive: true });
  writeFileSync(join(dir, ".inspa", ".gitignore"), "*\n");
  writeFileSync(join(dir, ".inspa", "workspace.json"), JSON.stringify({ schemaVersion: 1, screens: SCREENS }, null, 2));
  // The app loads this tree's overlay (packages/vite-plugin), not the one node_modules links to (it may be another
  // checkout's): a link in the copy's own node_modules wins.
  mkdirSync(join(dir, "node_modules", "@inspa"), { recursive: true });
  symlinkSync(process.env.INSPA_PLUGIN_DIR || join(product, "packages", "vite-plugin"), pluginLink(dir), "junction");
  return dir;
}

const pluginLink = (dir) => join(dir, "node_modules", "@inspa", "vite-plugin");

function startInspa(cwd) {
  let log = "";
  // stdin stays an open pipe: the CLI stops when its stdin closes. Port 0: a free port, never the founder's.
  const child = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0"], {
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

/** Installed before the page loads (top frame only): the counters each window is measured with. */
function instrument() {
  if (window.top !== window) return;
  const m = { commits: 0, rendered: 0, names: {}, longTasks: 0, longTaskMs: 0, frames: [], on: false };
  window.__perf = m;
  const PerformedWork = 1;
  const nameOf = (f) => {
    const t = f.type;
    if (!t || typeof t === "string") return null;
    return t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && (t.type.displayName || t.type.name)) || "?";
  };
  // Count the components a commit rendered: walk the new tree beside the old one and skip every child list React
  // reused as is (the way React DevTools' didFiberRender does), so a commit costs a walk of what changed only.
  const walk = (next, prev) => {
    let child = next.child;
    if (prev && next.child === prev.child) return;
    while (child) {
      const alt = child.alternate;
      const tag = child.tag;
      // Function, class, forwardRef, memo, simple memo components.
      if ((tag === 0 || tag === 1 || tag === 11 || tag === 14 || tag === 15) && (!alt || child.flags & PerformedWork)) {
        m.rendered++;
        const n = nameOf(child);
        if (n) m.names[n] = (m.names[n] ?? 0) + 1;
      }
      walk(child, alt);
      child = child.sibling;
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    isDisabled: false,
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (_id, root) => {
      if (!m.on) return;
      m.commits++;
      try {
        walk(root.current, root.current.alternate);
      } catch {
        /* a shape this walk does not know */
      }
    },
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    checkDCE: () => {},
  };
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
  const tick = (t) => {
    if (m.on && last) m.frames.push(t - last);
    last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function metrics(cdp) {
  const { metrics: list } = await cdp.send("Performance.getMetrics");
  const get = (n) => list.find((x) => x.name === n)?.value ?? 0;
  return {
    script: get("ScriptDuration") * 1000,
    style: get("RecalcStyleDuration") * 1000,
    layout: get("LayoutDuration") * 1000,
    task: get("TaskDuration") * 1000,
    layouts: get("LayoutCount"),
    recalcs: get("RecalcStyleCount"),
    heap: get("JSHeapUsedSize"),
    nodes: get("Nodes"),
  };
}

async function measure(page, cdp, label, act, extra) {
  await page.evaluate(() => Object.assign(window.__perf, { commits: 0, rendered: 0, names: {}, longTasks: 0, longTaskMs: 0, frames: [], on: true }));
  if (PROFILE) await cdp.send("Profiler.start");
  const c0 = await metrics(cdp);
  const t0 = Date.now();
  const more = (await act()) ?? {};
  const ms = Date.now() - t0;
  const c1 = await metrics(cdp);
  if (PROFILE) {
    const { profile } = await cdp.send("Profiler.stop");
    const self = new Map();
    const dt = new Map();
    profile.samples.forEach((id, i) => dt.set(id, (dt.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
    const parent = new Map();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const keyOf = (n) => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber + 1}`;
    const callers = new Map();
    for (const n of profile.nodes) {
      const cf = n.callFrame;
      if (cf.functionName === "(idle)" || cf.functionName === "(program)") continue;
      const key = keyOf(n);
      const t = (dt.get(n.id) ?? 0) / 1000;
      self.set(key, (self.get(key) ?? 0) + t);
      // The nearest two callers, for native functions (querySelector, getBoundingClientRect) that say nothing alone.
      const p1 = byId.get(parent.get(n.id));
      const p2 = p1 && byId.get(parent.get(p1.id));
      const via = [p1, p2].filter(Boolean).map(keyOf).join(" < ");
      const m = callers.get(key) ?? new Map();
      m.set(via, (m.get(via) ?? 0) + t);
      callers.set(key, m);
    }
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18);
    const lines = top.map(([k, v]) => {
      const via = [...(callers.get(k) ?? new Map()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
      return `${v.toFixed(0).padStart(5)} ms  ${k}${via ? `   < ${via}` : ""}`;
    });
    console.log(["", `${label}, self time:`, ...lines.map((l) => `  ${l}`)].join("\n"));
  }
  const d = (k) => Math.round(c1[k] - c0[k]);
  const m = await page.evaluate(() => {
    const p = window.__perf;
    p.on = false;
    return { ...p, frames: [...p.frames] };
  });
  const f = [...m.frames].sort((a, b) => a - b);
  const q = (p) => Math.round((f[Math.min(f.length - 1, Math.floor(f.length * p))] ?? 0) * 10) / 10;
  if (NAMES) {
    const top = Object.entries(m.names)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([n, c]) => `${n}×${c}`);
    console.log(`${label}: ${top.join(" ")}`);
  }
  return {
    label,
    ms,
    commits: m.commits,
    rendered: m.rendered,
    scriptMs: d("script"),
    styleMs: d("style"),
    layoutMs: d("layout"),
    taskMs: d("task"),
    layouts: d("layouts"),
    longTasks: m.longTasks,
    longTaskMs: Math.round(m.longTaskMs),
    frames: f.length,
    p50: q(0.5),
    p95: q(0.95),
    max: Math.round((f.at(-1) ?? 0) * 10) / 10,
    over25ms: f.filter((x) => x > 25).length,
    heapMB: Math.round(c1.heap / 1e5) / 10,
    ...extra,
    ...more,
  };
}

/** Wheel events dispatched on the canvas at a trackpad's cadence: [deltaX, deltaY, ctrl, gapMs][]. */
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

const APP_FRAME = 'iframe[title="Your app"]';

async function clickIfThere(locator) {
  if (await locator.count()) {
    await locator.first().click();
    return true;
  }
  return false;
}

async function main() {
  const dir = makeCopy();
  let inspa;
  let browser;
  const results = [];
  try {
    inspa = await startInspa(dir);
    console.log(`inspa at ${inspa.url} (ui ${uiDir}), CPU ${CPU}x`);
    browser = await chromium.launch({ headless: !flag("headed") });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    if (PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    }
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    await page.addInitScript(instrument);

    // Boot: until the canvas's loading screen has gone.
    const t0 = Date.now();
    await page.goto(inspa.url);
    await page.getByTestId("canvas-home").waitFor({ timeout: 120_000 });
    await page.waitForFunction(() => !document.querySelector('[data-testid="canvas-loading"]'), null, { timeout: 120_000 });
    const bootMs = Date.now() - t0;
    const boot = await metrics(cdp);
    console.log(`boot: ${bootMs} ms, heap ${Math.round(boot.heap / 1e5) / 10} MB, ${boot.nodes} DOM nodes`);
    // Background work after boot: hidden probe frames (the screens' design checks) still loading pages.
    const settled = await measure(page, cdp, "after boot (idle)", async () => {
      const t = Date.now();
      let probes = 0;
      let seenProbe = false;
      while (Date.now() - t < 60_000) {
        const n = await page.locator(".ip-canvas-scan").count();
        if (n) {
          seenProbe = true;
          probes = Date.now() - t;
        } else if (Date.now() - t > 3000) break;
        await sleep(250);
      }
      return { probesBusyMs: seenProbe ? probes : 0 };
    });
    results.push(settled);
    await sleep(1000);

    const space = page.getByTestId("canvas-layer").locator("xpath=..");
    const box = await space.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);

    results.push(
      await measure(page, cdp, "canvas pan/zoom", async () => {
        await wheels(
          page,
          Array.from({ length: 40 }, (_, i) => [0, i < 20 ? -4 : 4, true, 25]),
        );
        await wheels(
          page,
          Array.from({ length: 30 }, (_, i) => [i < 15 ? 30 : -30, i % 2 ? 12 : -12, false, 16]),
        );
        await page.mouse.move(cx, box.y + box.height - 20);
        await page.mouse.down();
        for (let i = 0; i < 20; i++) await page.mouse.move(cx + i * 15, box.y + box.height - 20 - i * 5);
        for (let i = 20; i >= 0; i--) await page.mouse.move(cx + i * 15, box.y + box.height - 20 - i * 5);
        await page.mouse.up();
      }),
    );
    await sleep(1000);

    // Focus the first screen (the fly-in): double-click its shield, until the editor's frame is there and settled.
    const first = page.getByTestId("canvas-screen").first();
    results.push(
      await measure(page, cdp, "focus (fly-in)", async () => {
        await first.locator(".ip-screen-shield").dblclick();
        await page.locator(APP_FRAME).waitFor({ timeout: 30_000 });
        await page.getByTestId("exit-focus").waitFor({ timeout: 30_000 });
        await sleep(1200);
      }),
    );
    const app = page.frameLocator(APP_FRAME);
    await app.locator("body *").first().waitFor({ timeout: 30_000 });
    await sleep(1500);
    const frameBox = await page.locator(APP_FRAME).boundingBox();
    const appFrame = await (await page.locator(APP_FRAME).elementHandle()).contentFrame();

    // Hover across the app: a diagonal sweep and back, ~60 pointer moves.
    await appFrame.evaluate(() => performance.clearMeasures("inspa:hover"));
    results.push(
      await measure(page, cdp, "hover in app", async () => {
        for (let k = 0; k < 2; k++) {
          for (let i = 0; i <= 30; i++) {
            const t = k ? 1 - i / 30 : i / 30;
            await page.mouse.move(frameBox.x + 40 + t * (frameBox.width - 80), frameBox.y + 40 + t * (frameBox.height - 80));
            await sleep(16);
          }
        }
        const hov = await appFrame.evaluate(() => performance.getEntriesByName("inspa:hover").map((e) => e.duration));
        hov.sort((a, b) => a - b);
        return {
          hoverOutlines: hov.length,
          hoverP50: Math.round(hov[Math.floor(hov.length / 2)] ?? 0),
          hoverP95: Math.round(hov[Math.floor(hov.length * 0.95)] ?? 0),
        };
      }),
    );

    // Select: click a few elements (buttons and headings) in the app, each until the element bar names it.
    const targets = app.locator("h1:visible, h2:visible, button:visible, td:visible");
    const n = Math.min(6, await targets.count());
    results.push(
      await measure(page, cdp, "select elements", async () => {
        for (let i = 0; i < n; i++) {
          const before = await page
            .getByTestId("selection-chip")
            .textContent()
            .catch(() => "");
          await targets
            .nth(i * 2)
            .click({ timeout: 3000 })
            .catch(() => {});
          await page
            .waitForFunction((b) => document.querySelector('[data-testid="selection-chip"]')?.textContent !== b, before, { timeout: 5000, polling: 100 })
            .catch(() => {});
          await sleep(400);
        }
      }),
    );

    // Type in the composer.
    const input = page.getByRole("textbox", { name: "Describe the change" });
    if (await input.isEnabled().catch(() => false)) {
      await input.click();
      results.push(
        await measure(page, cdp, "type in composer", async () => {
          await page.keyboard.type("make this button larger and use the accent colour", { delay: 30 });
          await sleep(300);
        }),
      );
      await input.fill("");
    } else console.log("composer disabled: no selection?");

    // Right panel tabs: Design → Changes → Review, three rounds.
    results.push(
      await measure(page, cdp, "right tabs", async () => {
        for (let r = 0; r < 3; r++) {
          for (const name of ["Changes", "Review", "Design"]) {
            await clickIfThere(page.getByRole("tab", { name, exact: true }));
            await sleep(150);
          }
        }
      }),
    );

    // Menus and panels: the zoom menu and the left panel's tabs, open and close.
    results.push(
      await measure(page, cdp, "menus + left tabs", async () => {
        for (let r = 0; r < 3; r++) {
          for (const name of ["System", "Layers"]) {
            await clickIfThere(page.getByRole("tab", { name, exact: true }));
            await sleep(150);
          }
          if (await clickIfThere(page.getByTestId("canvas-zoom"))) {
            await sleep(150);
            await page.keyboard.press("Escape");
            await sleep(150);
          }
        }
      }),
    );

    // Scroll the Layers tree.
    const tree = page.locator('[role="tree"]').first();
    if (await tree.count()) {
      const rows = await page.locator('[role="treeitem"]').count();
      const tb = await tree.boundingBox();
      results.push(
        await measure(
          page,
          cdp,
          "scroll layers",
          async () => {
            await page.mouse.move(tb.x + tb.width / 2, tb.y + Math.min(200, tb.height / 2));
            for (let i = 0; i < 30; i++) {
              await page.mouse.wheel(0, i < 15 ? 120 : -120);
              await sleep(16);
            }
          },
          { treeRows: rows },
        ),
      );
    } else console.log("no layers tree");

    // Back to the whole canvas.
    results.push(
      await measure(page, cdp, "exit focus", async () => {
        await page.getByTestId("exit-focus").click();
        await page
          .getByTestId("exit-focus")
          .waitFor({ state: "detached", timeout: 15_000 })
          .catch(() => {});
        await sleep(1200);
      }),
    );
    const end = await metrics(cdp);
    console.log(`end: heap ${Math.round(end.heap / 1e5) / 10} MB, ${end.nodes} DOM nodes`);
    const perFrame = await Promise.all(
      page.frames().map(
        async (f) =>
          `${
            f === page.mainFrame()
              ? "top"
              : await f
                  .frameElement()
                  .then((e) => e.getAttribute("title"))
                  .catch(() => "?")
          }: ${await f.evaluate(() => document.querySelectorAll("*").length).catch(() => "?")}`,
      ),
    );
    console.log(`elements per frame: ${perFrame.join(", ")}`);
    console.table(results);
    const out = opt("json", "");
    if (out) writeFileSync(out, JSON.stringify({ cpu: CPU, screens: SCREEN_COUNT, bootMs, bootHeapMB: Math.round(boot.heap / 1e5) / 10, results }, null, 2));
  } finally {
    await browser?.close();
    if (inspa) await killTree(inspa.child);
    // The link first, on its own: removing the copy must never walk into the package it points at.
    try {
      unlinkSync(pluginLink(dir));
    } catch {
      /* already gone */
    }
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
