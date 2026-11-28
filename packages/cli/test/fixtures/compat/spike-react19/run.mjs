#!/usr/bin/env node
// Spike #1421: measures two ways to find a React 19 element's source at runtime, with no build plugin.
// Usage: node run.mjs [--work <folder>] [--only name,name] [--runs 3] [--json <file>] [--record <folder>]
// --record writes, per toolchain, the 20 raw `_debugStack` strings and the scripts and source maps
// they resolve through (local paths replaced by /spike), as input for unit tests (#1422).
// It installs each toolchain into the work folder (outside the repo by default), starts one dev
// server at a time, drives it with Playwright's Chromium, prints a table and stops the server.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TOOLCHAINS } from "./toolchains.mjs";
import { setupApp } from "./setup.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const work = resolve(flag("work", join(tmpdir(), "inspa-spike-react19")));
const only = flag("only", "");
const runs = Number(flag("runs", "3"));
const jsonOut = flag("json", join(work, "results.json"));
const recordDir = flag("record", "");

// Playwright, @babel/parser and stampJsx come from the product's install (SPIKE_PRODUCT overrides
// the folder, for running a copy of this fixture from outside the repo).
const product = process.env.SPIKE_PRODUCT || join(here, "../../../../../..");
const require = createRequire(join(product, "package.json"));
const { chromium } = require("playwright");

const MARK_FILES = ["Marked.jsx"];
const PROBE = readFileSync(join(here, "probe.js"), "utf8");

// ---------- what stampJsx gives for each marked opening tag ----------
async function truth() {
  const out = new Map();
  let how = "stampJsx";
  for (const file of MARK_FILES) {
    const rel = `src/${file}`;
    const code = readFileSync(join(here, "shared", file), "utf8");
    let stamped = null;
    const dist = join(product, "packages/vite-plugin/dist/transform.js");
    if (existsSync(dist)) {
      const { stampJsx } = await import(pathToFileURL(dist).href);
      stamped = stampJsx(code, rel, "Marked")?.code ?? null;
    }
    if (stamped) {
      const re = /<[\w.]+\s+data-inspa-(src|usage)="([^"]+)"[^<>]*?\b(?:data-mark|mark)="(m\d\d)"/g;
      for (const m of stamped.matchAll(re)) out.set(m[3], { kind: m[1] === "src" ? "host" : "usage", where: m[2] });
    } else {
      // Same rule as stampJsx (opening.loc.start, column + 1), for a checkout that is not built.
      how = "@babel/parser (vite-plugin is not built; same rule as stampJsx)";
      const { parse } = require("@babel/parser");
      const ast = parse(code, { sourceType: "module", plugins: ["jsx"] });
      const walk = (node) => {
        if (!node || typeof node.type !== "string") return;
        if (node.type === "JSXOpeningElement") {
          for (const a of node.attributes) {
            const name = a.type === "JSXAttribute" && a.name.name;
            if ((name === "data-mark" || name === "mark") && a.value?.type === "StringLiteral") {
              const { line, column } = node.loc.start;
              out.set(a.value.value, { kind: name === "mark" ? "usage" : "host", where: `${rel}:${line}:${column + 1}` });
            }
          }
        }
        for (const k of Object.keys(node)) {
          const v = node[k];
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v === "object" && k !== "loc") walk(v);
        }
      };
      walk(ast.program);
    }
  }
  return { marks: out, how };
}

// ---------- dev server ----------
async function startDev(tc, dir, port) {
  const [bin, ...rest] = tc.dev(port);
  const child = spawn(join(dir, "node_modules/.bin", bin), rest, {
    cwd: dir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", BROWSER: "none" },
  });
  running = child;
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  child.on("error", (e) => (log += String(e)));
  const url = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + 180_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`${tc.name}: dev server exited\n${log.slice(-2000)}`);
    try {
      const res = await fetch(url);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      stopDev(child);
      throw new Error(`${tc.name}: dev server did not answer in 180 s\n${log.slice(-2000)}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { child, url, log: () => log };
}
function stopDev(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}

// ---------- one page load in one mode ----------
const relOf = (file) => {
  if (!file) return "";
  const s = String(file).replace(/\\/g, "/").replace(/\?.*$/, "");
  const i = s.lastIndexOf("/src/");
  return i >= 0 ? s.slice(i + 1) : s.replace(/^\.\//, "");
};

async function measure(browser, tc, url, mode, marks) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(`window.__probeMode = ${JSON.stringify(mode)};\nwindow.__probeRecord = ${recordDir ? "true" : "false"};\n${PROBE}`);
  if ((mode === "jsx" || mode === "element-stack") && tc.kind === "vite") {
    // What the proxy would do on Vite: answer the optimized `react/jsx-dev-runtime` URL with a
    // module that imports the real one (same URL plus a marker), wraps jsxDEV, and re-exports it.
    await page.route(/\/react_jsx-dev-runtime\.js(\?|$)/, async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.has("inspa-raw")) {
        u.searchParams.delete("inspa-raw");
        const res = await route.fetch({ url: u.href });
        return route.fulfill({ response: res });
      }
      const raw = u.pathname + (u.search ? u.search + "&" : "?") + "inspa-raw";
      return route.fulfill({
        contentType: "text/javascript",
        body: `import rt from ${JSON.stringify(raw)};\nwindow.__probe && window.__probe.wrapRuntime(rt, "vite:module-rewrite");\nexport default rt;\n`,
      });
    });
  }
  const cdp = await context.newCDPSession(page);
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));

  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => window.__spikeReady === true, null, { timeout: 120_000 });
  const readyMs = await page.evaluate(() => performance.now());

  const out = { mode, readyMs, errors };
  if (mode !== "none") {
    // accuracy on the 20 marks; the first call is cold (source-map fetch and decode for mode "stack")
    const rows = [];
    let firstLocateMs = null;
    for (const [mark, t] of marks) {
      const sel = t.kind === "host" ? `[data-mark="${mark}"]` : `[data-cmark="${mark}"]`;
      const r = await page.evaluate(
        async ([s, k]) => {
          const t0 = performance.now();
          const loc = await window.__probe.locate(s, k);
          return { loc, ms: performance.now() - t0 };
        },
        [sel, t.kind],
      );
      if (firstLocateMs === null) firstLocateMs = r.ms;
      const loc = r.loc || {};
      const got = loc.line ? `${relOf(loc.file)}:${loc.line}:${loc.column}` : null;
      const [, wantLine, wantCol] = /:(\d+):(\d+)$/.exec(t.where);
      rows.push({
        mark,
        kind: t.kind,
        want: t.where,
        got,
        raw: loc,
        exact: got === t.where,
        lineOk: !!loc.line && relOf(loc.file) === t.where.replace(/:\d+:\d+$/, "") && loc.line === +wantLine,
        colDelta: loc.line === +wantLine ? loc.column - +wantCol : null,
      });
    }
    out.rows = rows;
    if (recordDir && mode === "stack") {
      const stacks = {};
      for (const [mark, t] of marks) {
        const sel = t.kind === "host" ? `[data-mark="${mark}"]` : `[data-cmark="${mark}"]`;
        stacks[mark] = await page.evaluate(([s, k]) => window.__probe.rawStack(s, k), [sel, t.kind]);
      }
      out.recording = { stacks, scripts: await page.evaluate(() => window.__probe.recorded) };
    }
    out.firstLocateMs = firstLocateMs;
    out.firstSelectableMs = readyMs + firstLocateMs;
    // an element created in a Server Component (Next only): what does each mechanism see?
    if (tc.kind === "next") out.serverElement = await page.evaluate(() => window.__probe.locate("body", "host"));
  }

  // cost: 600 rows = 3,000 host elements in one synchronous render
  const heap0 = await heap();
  out.renderMs = await page.evaluate(() => window.__spikeRender(600));
  if (mode !== "none") {
    out.parse = mode !== "jsx" ? await page.evaluate(() => window.__probe.parseAll("[data-big]")) : null;
    out.locateAll = await page.evaluate(() => window.__probe.locateAll("[data-big]"));
  }
  out.heapDeltaBytes = (await heap()) - heap0;

  if (mode !== "none") {
    // past React's cap: 2,600 rows = 13,000 elements (plus the 20 marks' tree) in one render
    await page.evaluate(() => window.__spikeRender(0));
    await page.waitForTimeout(1100); // the cap's counter resets when a render starts 1 s after the last reset
    out.capRenderMs = await page.evaluate(() => window.__spikeRender(2600));
    out.cap = await page.evaluate(() => window.__probe.locateAll("[data-big]"));
  }
  out.probe = await page.evaluate(() => {
    const p = window.__probe;
    return {
      calls: p.calls,
      captured: p.captured,
      wrappedVia: p.wrappedVia,
      wrapError: p.wrapError,
      turboNoModule: p.turboNoModule,
      turboError: p.turboError,
      capLifted: !!p.capLifted,
      rendererVersion: p.rendererVersion,
      capNote: p.capNote,
      mapFetches: p.mapFetches,
      mapBytes: p.mapBytes,
      mapMs: p.mapMs,
      mapError: p.mapError,
      sectioned: !!p.sectioned,
      reactVersion: (() => {
        const el = document.querySelector("[data-mark]");
        for (const k in el || {}) if (k.startsWith("__reactFiber$")) return "fiber";
        return "no fiber";
      })(),
    };
  });
  await context.close();
  return out;
}

const median = (xs) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const f1 = (x) => (x == null ? "n/a" : x.toFixed(1));
const mb = (x) => (x == null ? "n/a" : (x / 1048576).toFixed(2));

function summarise(tc, mode, loads) {
  const last = loads[loads.length - 1];
  const rows = last.rows || [];
  const hosts = rows.filter((r) => r.kind === "host");
  const usages = rows.filter((r) => r.kind === "usage");
  const n = (xs, key) => `${xs.filter((r) => r[key]).length}/${xs.length}`;
  return {
    toolchain: tc.name,
    mode,
    exact: n(rows, "exact"),
    hostExact: n(hosts, "exact"),
    usageExact: n(usages, "exact"),
    lineOk: n(rows, "lineOk"),
    colDeltas: [...new Set(rows.filter((r) => !r.exact && r.colDelta !== null).map((r) => r.colDelta))].join(",") || "",
    misses: rows.filter((r) => !r.exact).map((r) => `${r.mark}:${r.got ?? JSON.stringify(r.raw).slice(0, 80)}`),
    readyMs: median(loads.map((l) => l.readyMs)),
    firstLocateMs: median(loads.map((l) => l.firstLocateMs)),
    firstSelectableMs: median(loads.map((l) => l.firstSelectableMs)),
    renderMs: median(loads.map((l) => l.renderMs)),
    locate3000Ms: median(loads.map((l) => l.locateAll?.ms)),
    parse3000Ms: median(loads.map((l) => l.parse?.ms)),
    located3000: last.locateAll ? `${last.locateAll.ok}/${last.locateAll.count}` : "",
    heapDeltaBytes: median(loads.map((l) => l.heapDeltaBytes)),
    capRenderMs: median(loads.map((l) => l.capRenderMs)),
    recording: last.recording,
    cap: last.cap ? `${last.cap.ok}/${last.cap.count} (${last.cap.placeholder} placeholder)` : "",
    probe: last.probe,
    serverElement: last.serverElement,
    sampleRaw: rows[1]?.raw,
    errors: last.errors,
  };
}

// ---------- main ----------
const { marks, how } = await truth();
console.log(`Ground truth: ${marks.size} marks from ${how}`);
if (marks.size !== 20) throw new Error(`expected 20 marks, found ${marks.size}`);
mkdirSync(work, { recursive: true });
const picked = TOOLCHAINS.filter((t) => !only || only.split(",").includes(t.name));
const results = [];
const failures = [];
let port = 5330;
// never leave a dev server behind, also when the runner itself is stopped
let running = null;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    if (running) stopDev(running);
    process.exit(130);
  });
}
for (const tc of picked) {
  port++;
  console.log(`\n== ${tc.label}`);
  let dev = null;
  let browser = null;
  let dir = "";
  try {
    dir = setupApp(tc, work);
    dev = await startDev(tc, dir, port);
    running = dev.child;
    browser = await chromium.launch({ args: ["--js-flags=--expose-gc"] });
    // one warm-up load so the dev server has compiled and optimized everything
    await measure(browser, tc, dev.url, "none", marks);
    for (const mode of ["none", "stack", "stack-nocap", "jsx", "element-stack"]) {
      const loads = [];
      for (let i = 0; i < runs; i++) loads.push(await measure(browser, tc, dev.url, mode, marks));
      const s = summarise(tc, mode, loads);
      if (s.recording) {
        mkdirSync(recordDir, { recursive: true });
        const expected = Object.fromEntries([...marks].map(([m, t]) => [m, { kind: t.kind, where: t.where }]));
        const text = JSON.stringify({ toolchain: tc.label, expected, ...s.recording }, null, 1);
        writeFileSync(join(recordDir, `${tc.name}.json`), text.split(dir).join("/spike").split(encodeURI(dir)).join("/spike") + "\n");
        delete s.recording;
      }
      results.push(s);
      console.log(
        `${mode.padEnd(13)} exact ${s.exact || "-"} (host ${s.hostExact || "-"}, usage ${s.usageExact || "-"}) ` +
          `render3000 ${f1(s.renderMs)} ms, first locate ${f1(s.firstLocateMs)} ms, locate3000 ${f1(s.locate3000Ms)} ms, ` +
          `heap ${mb(s.heapDeltaBytes)} MB, past cap ${s.cap || "-"} in ${f1(s.capRenderMs)} ms`,
      );
      if (s.misses.length) console.log(`      misses: ${s.misses.slice(0, 6).join("  ")}`);
      if (s.errors.length) console.log(`      page errors: ${s.errors.slice(0, 2).join(" | ")}`);
    }
  } catch (err) {
    failures.push({ toolchain: tc.name, error: String(err.message || err).slice(0, 1500) });
    console.log(`FAILED: ${String(err.message || err).slice(0, 1500)}`);
  } finally {
    if (browser) await browser.close();
    if (dev) stopDev(dev.child);
    running = null;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

writeFileSync(jsonOut, JSON.stringify({ node: process.version, how, results, failures }, null, 2));

console.log("\n| Toolchain | Mechanism | Exact (of 20) | Hosts | Usages | Right line | Column off by | Render 3,000 (ms) | First locate (ms) | Locate 3,000 (ms) | Heap (MB) | 13,000 in one render | Render 13,000 (ms) |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const s of results) {
  const name = { none: "none (baseline)", stack: "`_debugStack`", "stack-nocap": "`_debugStack`, cap lifted", jsx: "`jsxDEV` argument", "element-stack": "element `_debugStack` (wrapped `jsxDEV`)" }[s.mode];
  console.log(
    `| ${s.toolchain} | ${name} | ${s.exact.startsWith("0/0") ? "" : s.exact} | ${s.mode === "none" ? "" : s.hostExact} | ${s.mode === "none" ? "" : s.usageExact} | ${s.mode === "none" ? "" : s.lineOk} | ${s.colDeltas} | ${f1(s.renderMs)} | ${s.mode === "none" ? "" : f1(s.firstLocateMs)} | ${s.mode === "none" ? "" : f1(s.locate3000Ms)} | ${mb(s.heapDeltaBytes)} | ${s.cap} | ${s.mode === "none" ? "" : f1(s.capRenderMs)} |`,
  );
}
for (const f of failures) console.log(`\nNot measured: ${f.toolchain}: ${f.error.split("\n")[0]}`);
console.log(`\nDetails: ${jsonOut}`);
