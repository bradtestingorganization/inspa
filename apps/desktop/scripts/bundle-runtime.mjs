#!/usr/bin/env node
// Put the desktop app's runtime into src-tauri/resources/ (spike #1462, hardened in #1468).
//
//   node apps/desktop/scripts/bundle-runtime.mjs [--target aarch64-apple-darwin|x86_64-apple-darwin|x86_64-pc-windows-msvc] [--no-build]
//
// 1. Downloads the official Node build pinned in runtime.lock.json, checks its SHA-256, and writes Node's own
//    layout to resources/runtime/: bin/node, bin/{npm,npx,corepack} as two-line sh shims (Tauri's resource copy
//    drops symlinks), lib/node_modules/{npm,corepack}. No Tauri `externalBin`: npm and Corepack find Node
//    through that layout (the desktop-shell decision record, Runtime).
// 2. Builds and packs the workspace packages the app installs (npm pack) and installs them with
//    --omit=dev --omit=optional --no-bin-links --ignore-scripts into resources/app/. --omit=optional leaves out the
//    Claude Code and Codex executables (713 MB), which their SDKs pull in as optional per-platform packages: the
//    app finds or fetches an agent when it is first used (ADR, Agents; that find/fetch code is #1390, engine lane,
//    not landed yet: point this at its module once it does). The script fails if one got in anyway,
//    and removes source maps and type declarations, which nothing runs. Then slim-app.mjs packs what is left: the
//    code that runs, in few files.
// 2b. Stages the sample app (#1396, ON-5) in resources/sample/: examples/ledgerly's source, a setup.mjs that installs
//    its run dependencies on first use, and sample.json (scripts/sample.mjs). Source only, by the founder's call on
//    #1396 (option b): the dependencies are 40-45 MiB of Vite's native bundler, over the budget, and unsigned.
// 3. Lists every Mach-O file in resources/macho.txt (the inventory the signed build, #1486, signs), prints the size
//    of each top-level folder and fails over the budget (165 MiB for runtime/, app/ and sample/ together).
// 4. Copies the result to a folder OUTSIDE the repo and runs it there with `env -i PATH=/usr/bin:/bin`: inside
//    the repo, Node resolves a missing package from product/node_modules and hides the gap (ADR, the trap). With the
//    app, it also sets the sample up there (its first-use install, from the npm registry) and starts it with only
//    the runtime on PATH, then fetches its page and /api/invoices.
//
// Everything is written to *.partial and renamed only after every check passed, so a failed download, a wrong
// checksum, a failed install or a blown budget leaves the previous output as it was and no partial folder.
// The root package.json and lockfile are not touched: the install happens in resources/app/ from tarballs.
//
// Options: --no-build (reuse dist/), --no-sample (leave out resources/sample), --with-agents (keep the agent executables, for a measurement; skips the
// assertion), --runtime-only (no app/; for tests), --no-check (skip step 4), --out <dir> (instead of
// src-tauri/resources), --lock <file>, --dist-url <url> (instead of https://nodejs.org/dist; http only on
// loopback, for tests), --budget-mb <n>.
// Bumping the pinned Node: scripts/update-runtime.mjs.
//
// Windows (`x86_64-pc-windows-msvc`, built on Windows): Node's .zip has no bin/ folder, so resources/runtime/ holds
// node.exe, Node's own npm.cmd / npx.cmd / corepack.cmd and node_modules/{npm,corepack} at its top level; the
// inventory is of PE files (resources/pe.txt, what a signed build signs), and step 4 runs with only System32 on PATH.
// The whole Windows build, installer included: scripts/build-windows.mjs.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch as hostArch, platform as hostPlatform, tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setUpAndFetch, stageSample } from "./sample.mjs";
import { slimApp } from "./slim-app.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCT = join(DESKTOP, "..", "..");

/**
 * Tauri target triple -> the platform part of Node's file name, the kind of archive, and the host it runs on.
 * Windows is a .zip with node.exe and no bin/ folder: its layout, shims (.cmd) and inventory (PE files) differ.
 */
export const TARGETS = {
  "aarch64-apple-darwin": { node: "darwin-arm64", os: "darwin", cpu: "arm64", archive: "tar.xz" },
  "x86_64-apple-darwin": { node: "darwin-x64", os: "darwin", cpu: "x64", archive: "tar.xz" },
  "x86_64-pc-windows-msvc": { node: "win-x64", os: "win32", cpu: "x64", archive: "zip" },
};

/** The target built when `--target` is not given: this machine's. */
export function defaultTarget(os = hostPlatform(), cpu = hostArch()) {
  if (os === "win32") return "x86_64-pc-windows-msvc";
  return cpu === "x64" ? "x86_64-apple-darwin" : "aarch64-apple-darwin";
}

/** Where things are inside resources/runtime for a target (Node's own layout on that system). */
export function layoutOf(t, runtime) {
  if (t.os === "win32")
    return { node: join(runtime, "node.exe"), bin: runtime, modules: join(runtime, "node_modules"), shim: (name) => join(runtime, `${name}.cmd`) };
  return {
    node: join(runtime, "bin", "node"),
    bin: join(runtime, "bin"),
    modules: join(runtime, "lib", "node_modules"),
    shim: (name) => join(runtime, "bin", name),
  };
}

/** The inventory of native executables for a target: its file name and the only entries it may hold. */
export function inventoryOf(t) {
  return t.os === "win32" ? { file: "pe.txt", kind: "PE", allowed: ALLOWED_PE } : { file: "macho.txt", kind: "Mach-O", allowed: ALLOWED_MACHO };
}

/** The default budget for resources/runtime, resources/app and resources/sample together: about 140 on a Mac, 23 more where Node could not be stripped. */
export const BUDGET_MIB = 165;

/** The only Mach-O files the resources may hold: the agent executables are fetched later, never shipped (ADR, Agents). */
export const ALLOWED_MACHO = ["runtime/bin/node"];

/** The same rule on Windows, for PE files (.exe, .dll, .node). */
export const ALLOWED_PE = ["runtime/node.exe"];

/** A Node version as the lock and nodejs.org write it: exactly x.y.z. Nothing else goes into a path or a URL. */
export function isNodeVersion(v) {
  return typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);
}

/** A temporary folder named after this process (`<prefix>-<pid>-…`), so a later run can tell an abandoned one.
 * On Windows TEMP can hold a short name (`RUNNER~1`), and Vite refuses to serve files from one: spelled out there. */
export function tempDir(prefix) {
  const dir = hostPlatform() === "win32" ? realpathSync.native(tmpdir()) : tmpdir();
  return mkdtempSync(join(dir, `${prefix}-${process.pid}-`));
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

/** Remove the temporary folders of earlier runs that were killed (Ctrl-C, a crash) before they cleaned up. */
export function cleanStaleTemp(dir = tmpdir()) {
  const removed = [];
  for (const name of readdirSync(dir)) {
    const m = /^inspa-(?:runtime|runtime-update|bundle-check)-(\d+)-/.exec(name);
    if (!m || Number(m[1]) === process.pid || alive(Number(m[1]))) continue;
    rmSync(join(dir, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/** The npm packages that carry an agent's native executable (ADR, Agents). `@openai/codex-sdk` is plain JS. */
export function isAgentExecutablePackage(name) {
  return /^@anthropic-ai\/claude-agent-sdk-/.test(name) || (/^@openai\/codex-/.test(name) && name !== "@openai/codex-sdk");
}

/** Every package folder under a node_modules tree (nested ones too), as { name, dir }. */
export function listPackages(nodeModules) {
  const out = [];
  if (!existsSync(nodeModules)) return out;
  for (const d of readdirSync(nodeModules)) {
    if (d.startsWith(".")) continue;
    const p = join(nodeModules, d);
    if (!lstatSync(p).isDirectory()) continue;
    const scoped = d.startsWith("@") ? readdirSync(p).map((s) => [`${d}/${s}`, join(p, s)]) : [[d, p]];
    for (const [name, dir] of scoped) {
      if (!lstatSync(dir).isDirectory()) continue;
      out.push({ name, dir });
      out.push(...listPackages(join(dir, "node_modules")));
    }
  }
  return out;
}

/** Every regular file under a folder (no symlinks followed). */
export function walkFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) out.push(p);
    }
  }
  return out;
}

/** Files nothing runs: source maps and TypeScript declarations, but not TypeScript's own `lib.*.d.ts`: the type check reads those. */
export function isPrunable(file) {
  if (/[\\/]node_modules[\\/]typescript[\\/]lib[\\/]lib\.[\w.]*d\.ts$/.test(file)) return false;
  return /\.map$/.test(file) || /\.d\.[cm]?ts$/.test(file);
}

/** Removes the prunable files under a folder; returns how many bytes went. */
export function prune(root) {
  let bytes = 0;
  for (const f of walkFiles(root)) {
    if (!isPrunable(f)) continue;
    bytes += lstatSync(f).size;
    rmSync(f);
  }
  return bytes;
}

/** Could this be Mach-O, by its first four bytes? (0xcafebabe is also a Java class file; `file` decides.) */
export function hasMachOMagic(buf) {
  if (buf.length < 4) return false;
  const m = buf.readUInt32BE(0);
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(m);
}

/** The Mach-O files under `root`, relative to it, sorted: magic bytes first, then `file` must say Mach-O. */
export function machOFiles(root) {
  const candidates = [];
  const buf = Buffer.alloc(4);
  for (const f of walkFiles(root)) {
    const fd = openSync(f, "r");
    try {
      if (readSync(fd, buf, 0, 4, 0) === 4 && hasMachOMagic(buf)) candidates.push(f);
    } finally {
      closeSync(fd);
    }
  }
  const out = [];
  for (const f of candidates) {
    const r = spawnSync("file", ["-b", f], { encoding: "utf8" });
    if (/Mach-O/.test(r.stdout ?? "")) out.push(relative(root, f).split(sep).join("/"));
  }
  return out.sort();
}

/** Is this a PE file (a Windows .exe, .dll or .node)? "MZ", then "PE\0\0" where the header says it is. */
export function isPE(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(64);
    if (readSync(fd, head, 0, 64, 0) !== 64 || head.readUInt16LE(0) !== 0x5a4d) return false;
    const sig = Buffer.alloc(4);
    return readSync(fd, sig, 0, 4, head.readUInt32LE(60)) === 4 && sig.readUInt32LE(0) === 0x00004550;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

/** The PE files under `root`, relative to it, sorted. */
export function peFiles(root) {
  return walkFiles(root)
    .filter(isPE)
    .map((f) => relative(root, f).split(sep).join("/"))
    .sort();
}

/** Apparent size of a folder in bytes. */
export function sizeOf(root) {
  if (!existsSync(root)) return 0;
  return walkFiles(root).reduce((n, f) => n + lstatSync(f).size, 0);
}

export const mib = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;

/** The URL a download may come from: https anywhere, http only on loopback (the tests' local server). */
export function checkDistUrl(url) {
  const u = new URL(url);
  if (u.protocol === "https:") return;
  if (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return;
  throw new Error(`refusing to download the runtime over ${u.protocol}//${u.host}: use https`);
}

/** Streams `url` to `file`, hashing it on the way; returns the SHA-256 hex. Throws on a non-2xx or a cut connection. */
export async function download(url, file) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`download failed: ${url} answered ${res.status}`);
  const hash = createHash("sha256");
  const body = Readable.fromWeb(res.body);
  body.on("data", (chunk) => hash.update(chunk));
  await pipeline(body, createWriteStream(file));
  return hash.digest("hex");
}

/** `--budget-mb`: a number, or the run stops (a typo must not switch the budget off). */
export function budgetOf(raw) {
  const n = Number(raw);
  if (raw === undefined || raw === "" || !Number.isFinite(n)) throw new Error(`--budget-mb needs a number of MiB (got ${JSON.stringify(raw)})`);
  return n;
}

function parseArgs(argv) {
  const value = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
  return {
    target: value("--target", defaultTarget()),
    build: !argv.includes("--no-build"),
    sample: !argv.includes("--no-sample"),
    withAgents: argv.includes("--with-agents"),
    runtimeOnly: argv.includes("--runtime-only"),
    check: !argv.includes("--no-check"),
    out: value("--out", join(DESKTOP, "src-tauri", "resources")),
    lock: value("--lock", join(DESKTOP, "runtime.lock.json")),
    distUrl: value("--dist-url", "https://nodejs.org/dist").replace(/\/+$/, ""),
    budgetMib: budgetOf(value("--budget-mb", String(BUDGET_MIB))),
  };
}

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(" ")} failed (${r.error?.message ?? r.status})`);
  return r;
}

const onWindows = hostPlatform() === "win32";

/** The host's npm. On Windows it is npm.cmd, which only a shell can start; arguments with spaces are quoted for it. */
function hostNpm(argv, opts = {}) {
  if (!onWindows) return spawnSync("npm", argv, opts);
  return spawnSync(
    "npm",
    argv.map((a) => (/\s/.test(a) ? `"${a}"` : a)),
    { ...opts, shell: true },
  );
}

/** process.env without its PATH (whatever its case: Windows spells it `Path`), plus the one given. */
function envWithPath(path) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  return { ...env, PATH: path };
}

/** The system folders a command needs besides the runtime: nothing that holds a Node. */
function systemPath() {
  return onWindows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32") : "/usr/bin:/bin";
}

/** Does this machine run the target's binaries natively (so the bundled node can be started here)? */
function runsHere(t) {
  return hostPlatform() === t.os && hostArch() === t.cpu;
}

/** Not npm's manual (2.6 MB) or its notes: only `npm help` opens them. */
const isModuleFile = (path) => !/[\\/]npm[\\/](?:docs|man)$|[\\/](?:README|CHANGELOG)\.md$/.test(path);

/**
 * Takes the names of Node's internal functions out of the program (24 MB, for debuggers only). Changing the file breaks
 * its signature, and a Mac refuses to run that, so it is signed again; a release signs it once more (package-macos.mjs).
 */
function stripNode(node) {
  const head = Buffer.alloc(4);
  const fd = openSync(node, "r");
  readSync(fd, head, 0, 4, 0);
  closeSync(fd);
  if (hostPlatform() !== "darwin" || !hasMachOMagic(head)) return;
  run("strip", ["-x", node]);
  run("codesign", ["--force", "--sign", "-", node]);
}

/** Step 1: Node's layout in `<out>/runtime.partial`. */
async function buildRuntime(opts, t, version, expected, work) {
  const name = `node-v${version}-${t.node}`;
  const tarball = join(work, `${name}.${t.archive}`);
  const url = `${opts.distUrl}/v${version}/${name}.${t.archive}`;
  console.log(`runtime: downloading ${url}`);
  const got = await download(url, tarball);
  if (got !== expected) throw new Error(`checksum mismatch for ${name}.${t.archive}: got ${got}, runtime.lock.json pins ${expected}`);
  console.log(`runtime: SHA-256 ok (${got})`);
  // bsdtar (macOS, and Windows' own tar.exe) reads a .zip too. By full path on Windows: Git's tar, earlier on PATH, does not.
  const tar = onWindows ? join(systemPath(), "tar.exe") : "tar";
  run(tar, [t.archive === "zip" ? "-xf" : "-xJf", tarball, "-C", work]);
  const src = join(work, name);
  const out = join(opts.out, "runtime.partial");
  if (t.os === "win32") {
    // Node's own layout on Windows, with its own .cmd shims (they find node.exe next to themselves).
    mkdirSync(out, { recursive: true });
    for (const f of ["node.exe", "npm.cmd", "npx.cmd", "corepack.cmd", "LICENSE"]) cpSync(join(src, f), join(out, f));
    for (const m of ["npm", "corepack"])
      cpSync(join(src, "node_modules", m), join(out, "node_modules", m), { recursive: true, verbatimSymlinks: true, filter: isModuleFile });
    return out;
  }
  mkdirSync(join(out, "bin"), { recursive: true });
  cpSync(join(src, "bin", "node"), join(out, "bin", "node"));
  chmodSync(join(out, "bin", "node"), 0o755);
  stripNode(join(out, "bin", "node"));
  for (const m of ["npm", "corepack"]) {
    cpSync(join(src, "lib", "node_modules", m), join(out, "lib", "node_modules", m), { recursive: true, verbatimSymlinks: true, filter: isModuleFile });
  }
  cpSync(join(src, "LICENSE"), join(out, "LICENSE"));
  const shims = { npm: "npm/bin/npm-cli.js", npx: "npm/bin/npx-cli.js", corepack: "corepack/dist/corepack.js" };
  for (const [bin, entry] of Object.entries(shims)) {
    const file = join(out, "bin", bin);
    writeFileSync(file, `#!/bin/sh\nd=$(cd "$(dirname "$0")" && pwd)\nexec "$d/node" "$d/../lib/node_modules/${entry}" "$@"\n`);
    chmodSync(file, 0o755);
  }
  return out;
}

/**
 * Every workspace package the app installs, in build order: @inspa/core depends on @inspa/protocol and @inspa/agents
 * at runtime, @inspa/data on core and protocol, @inspa/vite-plugin on @inspa/overlay (which needs protocol), and the
 * CLI on core, data, protocol and ui. Without their tarballs here (and in `overrides`), the install below would look
 * them up on the npm registry instead (a 404: they are private). A test keeps this list closed over their deps.
 */
export const PACKAGES = [
  ["@inspa/protocol", "packages/protocol"],
  ["@inspa/agents", "packages/agents"],
  ["@inspa/overlay", "packages/overlay"],
  ["@inspa/core", "packages/core"],
  ["@inspa/data", "packages/data"],
  ["@inspa/vite-plugin", "packages/vite-plugin"],
  ["@inspa/ui", "packages/ui"],
  ["inspa", "packages/cli"],
];

/** Step 2: the workspace packages' production install in `<out>/app.partial`. */
async function buildApp(opts, t, runtime, work) {
  if (opts.build) {
    for (const [n] of PACKAGES) {
      const r = hostNpm(["run", "build", "-w", n], { cwd: PRODUCT, stdio: "inherit" });
      if (r.status !== 0) throw new Error(`npm run build -w ${n} failed (${r.error?.message ?? r.status})`);
    }
  }
  const tarDir = join(work, "tarballs");
  mkdirSync(tarDir);
  const deps = {};
  for (const [n, dir] of PACKAGES) {
    const r = hostNpm(["pack", "--json", "--pack-destination", tarDir], { cwd: join(PRODUCT, dir), encoding: "utf8" });
    if (r.status !== 0) throw new Error(`npm pack ${n} failed: ${r.stderr}`);
    deps[n] = `file:${join(tarDir, JSON.parse(r.stdout)[0].filename)}`;
  }
  const app = join(opts.out, "app.partial");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "inspa-desktop-runtime", private: true, dependencies: deps, overrides: deps }, null, 2));
  // The bundled npm, on the bundled node when it runs here, else on this node (an x64 bundle built on arm64).
  const layout = layoutOf(t, runtime);
  const node = runsHere(t) ? layout.node : process.execPath;
  const flags = ["--omit=dev", ...(opts.withAgents ? [] : ["--omit=optional"]), "--no-bin-links", "--ignore-scripts", "--no-audit", "--no-fund"];
  run(node, [join(layout.modules, "npm", "bin", "npm-cli.js"), "install", ...flags, `--os=${t.os}`, `--cpu=${t.cpu}`], {
    cwd: app,
    env: envWithPath(`${layout.bin}${delimiter}${systemPath()}`),
  });
  rmSync(join(app, "package-lock.json"), { force: true });
  if (!opts.withAgents) {
    const agents = listPackages(join(app, "node_modules")).filter((p) => isAgentExecutablePackage(p.name));
    if (agents.length) throw new Error(`agent executables were installed (they must not ship, ADR Agents): ${agents.map((p) => p.name).join(", ")}`);
  }
  const pruned = prune(app);
  console.log(`app: removed ${mib(pruned)} MiB of source maps and type declarations`);
  const slim = await slimApp(app);
  console.log(`app: ${slim.before} files, now ${slim.after}`);
  if (!existsSync(join(app, "node_modules", "inspa", "bin", "inspa.js"))) throw new Error("the CLI is missing from resources/app");
  return app;
}

/** Step 3: sizes, by top-level folder, against the budget. */
function report(opts, runtime, app, sample) {
  const rows = [["runtime", sizeOf(runtime)]];
  if (app) rows.push(["app", sizeOf(app)]);
  if (sample) rows.push(["sample", sizeOf(sample)]);
  const total = rows.reduce((n, [, b]) => n + b, 0);
  console.log(`\nsizes (MiB, apparent):`);
  for (const [n, b] of rows) console.log(`  resources/${n.padEnd(8)} ${String(mib(b)).padStart(7)}`);
  console.log(`  total             ${String(mib(total)).padStart(7)}  (budget ${opts.budgetMib})`);
  if (app) {
    const nm = join(app, "node_modules");
    const top = new Map();
    for (const f of walkFiles(nm)) {
      const parts = relative(nm, f).split(sep);
      const key = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
      top.set(key, (top.get(key) ?? 0) + lstatSync(f).size);
    }
    console.log(`  largest in app/node_modules:`);
    for (const [n, b] of [...top].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`    ${String(mib(b)).padStart(6)}  ${n}`);
  }
  if (mib(total) > opts.budgetMib) throw new Error(`resources are ${mib(total)} MiB, over the ${opts.budgetMib} MiB budget`);
}

/**
 * The packed app from the copy outside the repo: every package it loads by name answers, and the launcher starts, finds
 * its routes and serves the home screen. Slimming (slim-app.mjs) that dropped a needed file stops here.
 */
async function checkApp(node, copy, env) {
  const inspa = join(copy, "app", "node_modules", "inspa");
  const names = ["@anthropic-ai/claude-agent-sdk", "@openai/codex-sdk", "playwright-core", "typescript"];
  const script = `for (const n of ${JSON.stringify(names)}) await import(n);`;
  const loaded = spawnSync(node, ["--input-type=module", "-e", script], { cwd: inspa, env, encoding: "utf8" });
  if (loaded.status !== 0) throw new Error(`check outside the repo failed: ${loaded.stderr}`);
  const started = performance.now();
  const child = spawn(node, [join(inspa, "bin", "inspa.js"), "desktop", "--port", "0", "--no-open", "--json"], {
    cwd: copy,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  try {
    const line = await new Promise((ok, fail) => {
      let out = "";
      child.stdout.on("data", (d) => (out += d).includes("\n") && ok(out));
      child.on("error", fail);
      child.on("exit", () => fail(new Error(`check outside the repo failed: the launcher did not start: ${err}`)));
    });
    const ms = Math.round(performance.now() - started);
    const { url } = JSON.parse(line);
    for (const path of ["", "api/launcher/health"]) {
      const res = await fetch(new URL(path, url), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`check outside the repo failed: the launcher answered ${res.status} for /${path}`);
    }
    return `  ${"launcher".padEnd(9)} started in ${ms} ms, home screen answered`;
  } finally {
    child.removeAllListeners("exit");
    const gone = new Promise((ok) => child.once("exit", ok));
    child.kill();
    await gone;
  }
}

/** Step 4: run the result from a copy outside the repo, with no Node on PATH. */
async function checkOutside(t, runtime, app, sample) {
  const copy = tempDir("inspa-bundle-check");
  if (t.os === "win32") {
    try {
      cpSync(runtime, join(copy, "runtime"), { recursive: true, verbatimSymlinks: true });
      if (app) cpSync(app, join(copy, "app"), { recursive: true, verbatimSymlinks: true });
      if (sample) cpSync(sample, join(copy, "sample"), { recursive: true });
      const layout = layoutOf(t, join(copy, "runtime"));
      // Nothing of this machine's environment but what Windows itself needs; no Node on PATH.
      const env = {
        PATH: systemPath(),
        SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
        USERPROFILE: copy,
        APPDATA: join(copy, "AppData"),
        LOCALAPPDATA: join(copy, "AppData"),
        TEMP: copy,
        TMP: copy,
      };
      const lines = [];
      const exec = (label, cmd, argv, viaCmd = false) => {
        const r = viaCmd
          ? spawnSync(`"${cmd}" ${argv.join(" ")}`, { encoding: "utf8", cwd: copy, env, shell: join(systemPath(), "cmd.exe") })
          : spawnSync(cmd, argv, { encoding: "utf8", cwd: copy, env });
        if (r.status !== 0) throw new Error(`check outside the repo failed: ${label}: ${r.error?.message ?? (r.stderr || r.stdout)}`);
        lines.push(`  ${label.padEnd(9)} ${r.stdout.trim().split("\n")[0]}`);
      };
      exec("node", layout.node, ["--version"]);
      for (const shim of ["npm", "npx", "corepack"]) exec(shim, layout.shim(shim), ["--version"], true);
      if (app) exec("inspa", layout.node, [join(copy, "app", "node_modules", "inspa", "bin", "inspa.js"), "--version"]);
      if (app) lines.push(await checkApp(layout.node, copy, env));
      if (app && sample) lines.push(await checkSample(layout.node, copy, { ...env, PATH: `${layout.bin};${env.PATH}` }));
      console.log(`\nchecked outside the repo (${copy}, PATH=${env.PATH} only):\n${lines.join("\n")}`);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
    return;
  }
  try {
    cpSync(runtime, join(copy, "runtime"), { recursive: true, verbatimSymlinks: true });
    if (app) cpSync(app, join(copy, "app"), { recursive: true, verbatimSymlinks: true });
    if (sample) cpSync(sample, join(copy, "sample"), { recursive: true });
    const env = { PATH: "/usr/bin:/bin", HOME: copy };
    const bin = join(copy, "runtime", "bin");
    const lines = [];
    const exec = (label, cmd, argv) => {
      const r = spawnSync("/usr/bin/env", ["-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), cmd, ...argv], { encoding: "utf8", cwd: copy });
      if (r.status !== 0) throw new Error(`check outside the repo failed: ${label}: ${r.stderr || r.stdout}`);
      lines.push(`  ${label.padEnd(9)} ${r.stdout.trim().split("\n")[0]}`);
    };
    exec("node", join(bin, "node"), ["--version"]);
    exec("npm", join(bin, "npm"), ["--version"]);
    exec("npx", join(bin, "npx"), ["--version"]);
    exec("corepack", join(bin, "corepack"), ["--version"]);
    if (app) exec("inspa", join(bin, "node"), [join(copy, "app", "node_modules", "inspa", "bin", "inspa.js"), "--version"]);
    if (app) lines.push(await checkApp(join(bin, "node"), copy, { PATH: `${bin}:${env.PATH}`, HOME: copy }));
    if (app && sample) lines.push(await checkSample(join(bin, "node"), copy, { PATH: `${bin}:${env.PATH}`, HOME: copy }));
    console.log(`\nchecked outside the repo (${copy}, env -i PATH=/usr/bin:/bin):\n${lines.join("\n")}`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/**
 * The sample from the copy outside the repo: its first-use setup with the bundled node and npm (from the registry, the
 * one network step), then its dev server with only the runtime on PATH, the plugin linked from the copy's app/.
 */
async function checkSample(node, copy, env) {
  // The install reaches the registry the way this machine does (a proxy and its CA, if any); nothing else is passed.
  const net = Object.entries(process.env).filter(([k]) =>
    /^(https?_proxy|no_proxy|node_extra_ca_certs|npm_config_(registry|cafile|proxy|https_proxy))$/i.test(k),
  );
  env = { ...Object.fromEntries(net), ...env };
  const r = await setUpAndFetch({ node, sampleDir: join(copy, "sample"), to: join(copy, "home", "Ledgerly"), env });
  if (!r.html.includes('<div id="root">') || !Array.isArray(r.invoices) || !r.invoices.length)
    throw new Error("check outside the repo failed: the sample's page or /api/invoices is wrong");
  return `  ${"sample".padEnd(9)} set up in ${r.setup.at(-1).ms} ms, page answered ${r.startMs} ms after start (${r.invoices.length} invoices)`;
}

export async function main(argv) {
  const opts = parseArgs(argv);
  const t = TARGETS[opts.target];
  if (!t) throw new Error(`unsupported target ${opts.target} (supported: ${Object.keys(TARGETS).join(", ")})`);
  const inventory = inventoryOf(t);
  checkDistUrl(opts.distUrl);
  const lock = JSON.parse(readFileSync(opts.lock, "utf8"));
  const version = lock.node.version;
  if (!isNodeVersion(version)) throw new Error(`runtime.lock.json has no valid Node version (got ${JSON.stringify(version)})`);
  const expected = lock.node.sha256?.[opts.target];
  if (!/^[0-9a-f]{64}$/.test(expected ?? "")) throw new Error(`runtime.lock.json has no SHA-256 for ${opts.target}`);
  mkdirSync(opts.out, { recursive: true });
  const partials = ["runtime.partial", "app.partial", "sample.partial", `${inventory.file}.partial`].map((p) => join(opts.out, p));
  // What an earlier run left when it was killed: its partial output and its temporary folders.
  for (const p of partials) rmSync(p, { recursive: true, force: true });
  for (const name of cleanStaleTemp()) console.log(`removed ${name}, left by an earlier run`);
  const work = tempDir("inspa-runtime");
  // Ctrl-C or SIGTERM: leave nothing behind. (During a synchronous step the handler runs once that step returns;
  // Ctrl-C reaches tar and npm too, as they are in the same process group.)
  const onSignal = (signal) => {
    rmSync(work, { recursive: true, force: true });
    for (const p of partials) rmSync(p, { recursive: true, force: true });
    console.error(`bundle-runtime: stopped by ${signal}; partial output removed`);
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const runtime = await buildRuntime(opts, t, version, expected, work);
    const app = opts.runtimeOnly ? null : await buildApp(opts, t, runtime, work);
    const sample = app && opts.sample ? stageSample(join(opts.out, "sample.partial")) : null;
    const natives = t.os === "win32" ? peFiles : machOFiles;
    const macho = [
      ...natives(runtime).map((f) => `runtime/${f}`),
      ...(app ? natives(app).map((f) => `app/${f}`) : []),
      ...(sample ? natives(sample).map((f) => `sample/${f}`) : []),
    ];
    // By file, not only by package name: a renamed package with an executable in it is caught here.
    const unexpected = macho.filter((f) => !inventory.allowed.includes(f));
    if (unexpected.length && !opts.withAgents)
      throw new Error(`executables other than ${inventory.allowed.join(", ")} in the resources (nothing else may ship unsigned): ${unexpected.join(", ")}`);
    writeFileSync(join(opts.out, `${inventory.file}.partial`), macho.length ? `${macho.join("\n")}\n` : "");
    console.log(`\n${inventory.kind} files (resources/${inventory.file}, what a signed build signs): ${macho.length}`);
    for (const f of macho) console.log(`  ${f}`);
    report(opts, runtime, app, sample);
    if (opts.check) {
      if (runsHere(t)) await checkOutside(t, runtime, app, sample);
      else console.log(`\nnot checked: ${opts.target} does not run on this machine`);
    }
    // Every check passed: replace the previous output.
    for (const [partial, final] of [
      [runtime, "runtime"],
      [app, "app"],
      [sample, "sample"],
      [join(opts.out, `${inventory.file}.partial`), inventory.file],
    ]) {
      if (!partial) continue;
      rmSync(join(opts.out, final), { recursive: true, force: true });
      renameSync(partial, join(opts.out, final));
    }
    console.log(`\nwrote ${opts.out}: Node ${version} (${opts.target})${app ? " and the app" : ""}${sample ? " and the sample" : ""}`);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    rmSync(work, { recursive: true, force: true });
    for (const p of partials) rmSync(p, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`bundle-runtime: ${e.message}`);
    process.exit(1);
  });
}
