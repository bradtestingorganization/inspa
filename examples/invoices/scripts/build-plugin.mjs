#!/usr/bin/env node
// Builds the workspace's @inspa/vite-plugin before dev/build/typecheck (#150).
//
// The demo used to run `npm run build --prefix ../../packages/vite-plugin`, which only works
// when the app sits exactly two folders below the workspace root. Variants run the dev server
// from a git worktree (`<app>/.inspa/worktrees/<id>`), and a standalone copy of the demo
// (like the e2e's) is its own repo, so that relative path pointed nowhere. Instead, find the
// plugin the way Node does: walk up looking for node_modules/@inspa/vite-plugin.
//
// - Workspace link (a symlink to packages/vite-plugin with a src/): build it, unless the last
//   build is already newer than every source file (so parallel variant servers don't rebuild at once).
//   "The last build" is a stamp file this script writes after each successful build (#176), not
//   dist/index.js: tsc leaves an output alone when it compiles to the same text, so after a
//   `git checkout` round trip index.js stays older than src forever, and every dev server start
//   rebuilt the plugin, rewriting dist/overlay/client.bundle.js under the frames other Playwright
//   workers had already loaded.
//   The check and the build run under a lock (#159): with two dev servers starting together
//   (Playwright workers, variants), one would otherwise see dist/index.js already rewritten and
//   import the half-emitted dist while the other's tsc was still writing it.
// - Installed from a registry (no src/): it ships dist already; nothing to do.
// - Not found: say so and exit 0; Vite will report the missing plugin itself.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, realpathSync, rmSync, statSync, utimesSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";

/** Walk up from `fromDir` to the first `node_modules/<name>` with a package.json; its real path. */
export function findPackageDir(name, fromDir) {
  let dir = fromDir;
  const { root } = parse(dir);
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === root) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    const t = entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs;
    if (t > newest) newest = t;
  }
  return newest;
}

/** The stamp a successful build leaves; its mtime is when that build started. Git-ignored. */
export const STAMP = ".build-stamp";

/**
 * True when `pluginDir/dist` exists and the last build is at least as new as its src/ and tsconfig.
 * The last build is the stamp's mtime; with no stamp yet (dist from a root `npm run build`), it is
 * dist/index.js's, as before.
 */
export function isUpToDate(pluginDir) {
  const out = join(pluginDir, "dist", "index.js");
  if (!existsSync(out)) return false;
  const stamp = statSync(join(pluginDir, STAMP), { throwIfNoEntry: false });
  const built = (stamp ?? statSync(out)).mtimeMs;
  const sources = Math.max(newestMtime(join(pluginDir, "src")), statSync(join(pluginDir, "tsconfig.json")).mtimeMs);
  return built >= sources;
}

/**
 * Record a build that started at `startedMs`. The stamp gets the start time, not the end, so a
 * source saved while tsc was running still counts as newer than the build.
 */
export function writeStamp(pluginDir, startedMs) {
  const file = join(pluginDir, STAMP);
  closeSync(openSync(file, "w"));
  const t = new Date(startedMs);
  utimesSync(file, t, t);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Run `fn` while holding `<dir>/.build-lock` (mkdir is atomic on every OS). Waits up to
 * `timeoutMs`; a lock older than `staleMs` is from a crashed build and is taken over.
 */
export function withLock(dir, fn, { timeoutMs = 180_000, staleMs = 120_000, pollMs = 100 } = {}) {
  const lock = join(dir, ".build-lock");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const mtime = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (mtime === undefined) continue; // released between mkdir and stat: retry now
      const age = Date.now() - mtime;
      if (age > staleMs) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`[build-plugin] timed out waiting for ${lock}`, { cause: err });
      sleep(pollMs);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function npmBuild(pluginDir) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const r = spawnSync(npm, ["run", "build", "--prefix", pluginDir], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  return r.status ?? 1;
}

/** `build(pluginDir)` returns an exit status; tests pass a fake instead of running npm. */
export function main(cwd = process.cwd(), log = console.log, build = npmBuild) {
  const pluginDir = findPackageDir("@inspa/vite-plugin", cwd);
  if (!pluginDir) {
    log("[build-plugin] @inspa/vite-plugin is not installed; skipping (run npm install).");
    return 0;
  }
  if (!existsSync(join(pluginDir, "src")) || !existsSync(join(pluginDir, "tsconfig.json"))) return 0;
  return withLock(pluginDir, () => {
    if (isUpToDate(pluginDir)) return 0;
    const startedMs = Date.now();
    const status = build(pluginDir);
    if (status === 0) writeStamp(pluginDir, startedMs);
    return status;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
