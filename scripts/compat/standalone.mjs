#!/usr/bin/env node
// Standalone check (#1613): with the Inspa plugin installed and Inspa NOT running, does the app
// behave exactly as it does without the plugin?
//
//   node scripts/compat/standalone.mjs <fixture> [--mode plugin] [--headed]
//
// A plugin that breaks its host is worse than one that does nothing: on Next 14 the page of an app
// with `<InspaScript />` threw `exports is not defined` and never hydrated, whether or not Inspa
// was running. run.mjs cannot see that (it only looks at the app through Inspa), so this script
// starts the app's own dev server twice in the same working copy, first as its owner wrote it and
// then with the mode's files and packages applied, opens each directly in a headless browser, and
// compares: page errors, console errors, the framework's error dialog, the visible text, and whether
// React attached to the page (a page that failed to hydrate has no fibers on its elements).
//
// Lockfile fixtures only (the ones under scripts/compat/test/fixtures). Takes the same machine-wide
// lock as run.mjs. Exit code: 0 when the two runs match, 1 when they differ, 2 for a usage error.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MODES, resolveMode } from "./lib/manifest.mjs";
import { loadPlaywright, stopInspa } from "./lib/measure.mjs";
import { acquireLock, applyMode, cleanEnv, installKind, prepareLockfileFixture, registerGroup, resolveFixture, unlinkMode } from "./lib/prepare.mjs";
import { loadManifest, UsageError } from "./run.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The dev command for an app, by what it depends on: `[bin, ...args]` relative to node_modules/.bin. */
export function devCommand(pkg, port) {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (deps.next) return ["next", "dev", "-p", String(port)];
  // Vite listens on `localhost`, which a hosted runner resolves to ::1 only: the check asks 127.0.0.1.
  if (deps.vite) return ["vite", "--host", "127.0.0.1", "--port", String(port), "--strictPort"];
  throw new UsageError(`${pkg.name ?? "the app"} depends on neither next nor vite: the standalone check does not know how to start it`);
}

/**
 * The folder the app is in, inside a working copy: the manifest's `app` for a monorepo fixture
 * (an npm workspace installed at its root, as run.mjs does), else the working copy itself.
 */
export function appDirOf(workDir, manifest) {
  return manifest?.app ? join(workDir, manifest.app) : workDir;
}

/**
 * The dev command's executable: the nearest `node_modules/.bin/<bin>` from the app's folder up to the
 * working copy's root (a workspace hoists it there). Null when there is none.
 */
export function findBin(bin, appDir, rootDir, { exists = existsSync, platform = process.platform } = {}) {
  const name = platform === "win32" ? `${bin}.cmd` : bin;
  const top = resolve(rootDir);
  for (let dir = resolve(appDir); ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", ".bin", name);
    if (exists(candidate)) return candidate;
    if (dir === top || dirname(dir) === dir || !dir.startsWith(top)) return null;
  }
}

/**
 * What differs between the app as written (`plain`) and the app with the plugin (`withPlugin`), as a
 * list of sentences; empty when the plugin left the app alone. Both are snapshots from `snapshot()`.
 */
export function compareStandalone(plain, withPlugin) {
  const reasons = [];
  const extra = (key, label) => {
    const known = new Set(plain[key]);
    const added = withPlugin[key].filter((line) => !known.has(line));
    if (added.length) reasons.push(`${label} only with the plugin: ${added.slice(0, 3).join(" | ")}`);
  };
  extra("pageErrors", "page error");
  extra("consoleErrors", "console error");
  if (withPlugin.errorDialog && !plain.errorDialog) reasons.push("the framework's error dialog is showing only with the plugin");
  if (plain.hydrated && !withPlugin.hydrated) reasons.push("React did not attach to the page with the plugin (it does without)");
  if (plain.text !== withPlugin.text)
    reasons.push(`the visible text differs: "${withPlugin.text.slice(0, 80)}" with the plugin, "${plain.text.slice(0, 80)}" without`);
  return reasons;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Start the app's own dev server (no Inspa) in `appDir` and wait until `route` answers. */
async function startApp(workDir, appDir, route, timeoutMs) {
  const port = await freePort();
  const [bin, ...args] = devCommand(JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")), port);
  const exe = findBin(bin, appDir, workDir);
  if (!exe) throw new Error(`no node_modules/.bin/${bin} between ${appDir} and ${workDir}: the install did not put the app's dev server there`);
  let log = "";
  const child = spawn(exe, args, {
    cwd: appDir,
    env: cleanEnv({ NO_COLOR: "1", FORCE_COLOR: "0", NEXT_TELEMETRY_DISABLED: "1" }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
    shell: process.platform === "win32",
  });
  registerGroup(child.pid);
  child.stdout.on("data", (buf) => (log += buf));
  child.stderr.on("data", (buf) => (log += buf));
  const url = `http://127.0.0.1:${port}${route}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (child.exitCode !== null) throw Object.assign(new Error(`the dev server exited (code ${child.exitCode})\n${log.slice(-2000)}`), { child });
    try {
      // Any answer means it is serving; a 500 is something the snapshot should see, not a reason to wait.
      await fetch(url, { signal: AbortSignal.timeout(30_000) });
      return { child, url, log: () => log };
    } catch {
      if (Date.now() > deadline)
        throw Object.assign(new Error(`the dev server did not answer at ${url} in ${Math.round(timeoutMs / 1000)}s\n${log.slice(-2000)}`), { child });
      await sleep(500);
    }
  }
}

/** Open `url` directly and record what its owner would see. */
async function snapshot(url, { headless = true, settleMs = 4000 } = {}) {
  const browser = await loadPlaywright().chromium.launch({ headless });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err.message ?? err).split("\n")[0]));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().split("\n")[0]);
    });
    await page.goto(url, { waitUntil: "load" });
    await page.waitForTimeout(settleMs);
    const dom = await page.evaluate(() => {
      const hydrated = [...document.querySelectorAll("body, body *")].some((el) =>
        Object.keys(el).some((key) => key.startsWith("__reactFiber$") || key.startsWith("__reactContainer$")),
      );
      const dialog = [...document.querySelectorAll("nextjs-portal, vite-error-overlay")].some(
        (el) => el.tagName === "VITE-ERROR-OVERLAY" || el.shadowRoot?.querySelector("[role=dialog], [data-nextjs-dialog]"),
      );
      return { hydrated, errorDialog: dialog, text: document.body.innerText.replace(/\s+/g, " ").trim() };
    });
    return { pageErrors, consoleErrors, ...dom };
  } finally {
    await browser.close();
  }
}

export function parseArgs(argv) {
  const opts = { fixture: null, mode: "plugin", headed: false, timeoutMs: 120_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode") {
      opts.mode = argv[++i];
      if (!MODES.includes(opts.mode)) throw new UsageError(`--mode must be ${MODES.join(" or ")} (got "${opts.mode}")`);
    } else if (arg === "--headed") opts.headed = true;
    else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else if (opts.fixture) throw new UsageError(`one fixture per run (got "${opts.fixture}" and "${arg}")`);
    else opts.fixture = arg;
  }
  if (!opts.fixture) throw new UsageError("usage: node scripts/compat/standalone.mjs <fixture> [--mode plugin] [--headed]");
  return opts;
}

export async function main(argv, { log = (line) => console.log(`[standalone] ${line}`) } = {}) {
  const opts = parseArgs(argv);
  let fixtureDir;
  let modeSpec;
  let manifest;
  try {
    fixtureDir = resolveFixture(opts.fixture);
    ({ manifest } = loadManifest(fixtureDir));
    modeSpec = resolveMode(manifest, opts.mode);
  } catch (err) {
    throw err instanceof UsageError ? err : new UsageError(err.message);
  }
  if (installKind(fixtureDir, manifest) !== "lockfile" || !existsSync(join(fixtureDir, "package-lock.json")))
    throw new UsageError(`${opts.fixture} is not a lockfile fixture: the standalone check needs an app with its own install`);

  const cleanup = [];
  const runCleanup = async () => {
    while (cleanup.length) await Promise.resolve(cleanup.pop()()).catch(() => {});
  };
  const onSignal = () => void runCleanup().then(() => process.exit(130));
  // SIGHUP and a closed output pipe too: whoever started this (matrix.mjs, a terminal) is gone, and
  // the servers and the lock must not outlive the run.
  // Once only, and the pipe's errors stay handled after the first (a later write must not crash the clean-up).
  let stopping = false;
  const onStop = () => {
    if (stopping) return;
    stopping = true;
    onSignal();
  };
  const STOP_ON = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const sig of STOP_ON) process.on(sig, onStop);
  process.stdout.on("error", onStop);
  process.stderr.on("error", onStop);
  const visit = async (workDir, label) => {
    let app;
    try {
      app = await startApp(workDir, appDirOf(workDir, manifest), manifest.route ?? "/", opts.timeoutMs);
    } catch (err) {
      await stopInspa(err.child);
      throw err;
    }
    try {
      const shot = await snapshot(app.url, { headless: !opts.headed });
      log(
        `${label}: ${shot.pageErrors.length} page error(s), ${shot.consoleErrors.length} console error(s), React ${shot.hydrated ? "attached" : "not attached"}, ${shot.text.length} characters of text`,
      );
      return shot;
    } finally {
      await stopInspa(app.child);
    }
  };
  let reasons;
  try {
    cleanup.push(await acquireLock({ log }));
    const { workDir } = prepareLockfileFixture(fixtureDir, manifest.name, { log });
    const plain = await visit(workDir, "as written");
    applyMode(workDir, modeSpec);
    cleanup.push(() => unlinkMode(workDir, modeSpec));
    const withPlugin = await visit(workDir, `${opts.mode} mode, Inspa not running`);
    reasons = compareStandalone(plain, withPlugin);
    if (!plain.hydrated) reasons.push("React did not attach to the app as written either: the check cannot tell a working page from a broken one here");
  } finally {
    await runCleanup();
    for (const sig of STOP_ON) process.off(sig, onStop);
    process.stdout.off("error", onStop);
    process.stderr.off("error", onStop);
  }
  if (reasons.length === 0) log(`${manifest.name}: the app behaves the same with the ${opts.mode} files and packages installed`);
  else for (const reason of reasons) log(`${manifest.name}: DIFFERENT: ${reason}`);
  return reasons.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof UsageError ? err.message : err);
      process.exit(err instanceof UsageError ? 2 : 1);
    },
  );
}
