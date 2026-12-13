#!/usr/bin/env node
// Set up the sample app on first use (#1396, ON-5). Shipped in the desktop bundle as resources/sample/setup.mjs,
// next to the template (resources/sample/ledgerly) and sample.json; the shell tells the launcher where that folder is
// in INSPA_DESKTOP_SAMPLE.
//
//   <bundled node> <resources>/sample/setup.mjs --to <folder> [--modules <node_modules>] [--npm-cli <npm-cli.js>] [--prefer-offline]
//
// The bundle ships the sample's source only (founder, #1396, option b): its run dependencies are 40-45 MiB with Vite's
// native bundler, over the 280 MiB budget. So on first use this:
//   1. copies the template to <folder> (a folder the user can write to: the bundle's Resources is read-only, and
//      inspa edits the sample's source and keeps .inspa/ in it),
//   2. installs its run dependencies there with the bundled npm (needs the network, once; native packages for this
//      machine come from the registry, so nothing in the signed bundle changes),
//   3. copies @inspa/vite-plugin, which the sample's vite.config.ts imports, and what it needs from the bundle's own
//      app/node_modules (--modules) into the sample's node_modules. A copy, not a link: the plugin imports `vite`, its
//      peer, which must resolve to the sample's own Vite; from inside the bundle's app/ there is none.
//   4. writes <folder>/.inspa-sample.json ({ ready: true }), so a second run is a no-op that answers at once.
//
// Progress, for the launcher to show: one JSON object per line on stdout.
//   {"step":"copy","path":…}  {"step":"install","packages":4}  {"step":"install","fetched":n}  {"step":"plugin","copied":[…]}
//   {"step":"done","path":…,"name":"Ledgerly","ms":…,"already":bool}   or, on failure (exit 1), {"step":"failed","error":…}
// Then the launcher opens <folder> like any project: its `dev` script is `vite`.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MARKER = ".inspa-sample.json";

/** The npm that ships next to this Node: Node's own layout (lib/node_modules/npm on macOS, node_modules/npm on Windows). */
export function npmCliNextTo(execPath, os = process.platform) {
  const bin = dirname(execPath);
  return os === "win32" ? join(bin, "node_modules", "npm", "bin", "npm-cli.js") : join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}

/** Is <folder> already set up (and its install complete)? */
export function isReady(folder) {
  try {
    const m = JSON.parse(readFileSync(join(folder, MARKER), "utf8"));
    return m.ready === true && existsSync(join(folder, "node_modules", "vite", "package.json"));
  } catch {
    return false;
  }
}

/** May setup write into <folder>? Missing, empty, or a sample setup that did not finish (nobody has edited it yet). */
export function canSetUpIn(folder) {
  if (!existsSync(folder)) return true;
  const entries = readdirSync(folder);
  if (entries.length === 0) return true;
  try {
    return JSON.parse(readFileSync(join(folder, MARKER), "utf8")).ready === false;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const value = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const to = value("--to");
  if (!to) throw new Error("--to <folder> is required: where the sample goes (a folder the user can write to)");
  return {
    to: resolve(to),
    template: resolve(value("--template") ?? join(HERE, "ledgerly")),
    modules: resolve(value("--modules") ?? join(HERE, "..", "app", "node_modules")),
    npmCli: resolve(value("--npm-cli") ?? npmCliNextTo(process.execPath)),
    preferOffline: argv.includes("--prefer-offline"),
  };
}

const versionAt = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
};

/**
 * Copies package `name` from the node_modules tree `from` into the node_modules `to`, then each dependency it needs
 * that `to` does not already hold at the same version (a different version goes under the copy's own node_modules).
 * Peer dependencies are not copied: they resolve from `to`, which is the point. Returns the names copied.
 */
export function copyPackage(name, from, to, copied = [], outer = [from]) {
  const src = realpathSync(join(from, name));
  const dest = join(to, name);
  rmSync(dest, { recursive: true, force: true });
  const own = join(src, "node_modules");
  cpSync(src, dest, { recursive: true, dereference: true, filter: (p) => p !== own && !p.startsWith(own + sep) });
  copied.push(name);
  const deps = Object.keys(JSON.parse(readFileSync(join(dest, "package.json"), "utf8")).dependencies ?? {});
  // Where Node would look for its dependencies: its own node_modules, then the folders around it, nearest first.
  const lookup = [own, ...outer];
  for (const dep of deps) {
    const base = lookup.find((d) => existsSync(join(d, dep)));
    if (!base) throw new Error(`${name} needs ${dep}, which is not in ${from}`);
    const want = versionAt(join(base, dep));
    const have = versionAt(join(to, dep));
    if (have === want) continue;
    copyPackage(dep, base, have ? join(dest, "node_modules") : to, copied, lookup.slice(lookup.indexOf(base)));
  }
  return copied;
}

/** Runs the bundled npm's install in <folder>; calls onFetched(n) as packages arrive. */
function install(folder, npmCli, preferOffline, onFetched) {
  const args = [
    npmCli,
    "install",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--loglevel=http",
    "--progress=false",
    ...(preferOffline ? ["--prefer-offline"] : []),
  ];
  // npm and the commands it runs find this Node first on PATH.
  const sep = process.platform === "win32" ? ";" : ":";
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const env = { ...process.env, [pathKey]: [dirname(process.execPath), process.env[pathKey]].filter(Boolean).join(sep) };
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"] });
    let fetched = 0;
    let tail = "";
    let pending = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      tail = (tail + chunk).slice(-4000);
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (/\bhttp fetch GET 200 .*\.tgz\b/.test(line)) onFetched(++fetched);
    });
    child.stdout.resume();
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0 ? done(fetched) : fail(new Error(`npm install failed (exit ${code}): ${tail.trim().split("\n").slice(-5).join(" | ")}`)),
    );
  });
}

export async function setup(opts, emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)) {
  const started = Date.now();
  const name = JSON.parse(readFileSync(join(opts.template, "..", "sample.json"), "utf8")).name ?? "Ledgerly";
  if (isReady(opts.to)) {
    emit({ step: "done", path: opts.to, name, ms: Date.now() - started, already: true });
    return opts.to;
  }
  if (!canSetUpIn(opts.to)) throw new Error(`${opts.to} already holds other files: pick an empty folder`);
  if (!existsSync(join(opts.modules, "@inspa", "vite-plugin"))) throw new Error(`the bundle has no @inspa/vite-plugin in ${opts.modules}`);
  if (!existsSync(opts.npmCli)) throw new Error(`no npm at ${opts.npmCli}`);

  emit({ step: "copy", path: opts.to });
  mkdirSync(opts.to, { recursive: true });
  writeFileSync(join(opts.to, MARKER), `${JSON.stringify({ ready: false })}\n`);
  cpSync(opts.template, opts.to, { recursive: true });
  // A failed install before: start the install from scratch.
  rmSync(join(opts.to, "node_modules"), { recursive: true, force: true });

  const deps = Object.keys(JSON.parse(readFileSync(join(opts.to, "package.json"), "utf8")).dependencies ?? {});
  emit({ step: "install", packages: deps.length });
  await install(opts.to, opts.npmCli, opts.preferOffline, (n) => emit({ step: "install", fetched: n }));

  // After the install: an install removes what it did not put there.
  const copied = copyPackage("@inspa/vite-plugin", opts.modules, join(opts.to, "node_modules"));
  emit({ step: "plugin", copied });

  writeFileSync(join(opts.to, MARKER), `${JSON.stringify({ ready: true, name, at: new Date().toISOString() })}\n`);
  emit({ step: "done", path: opts.to, name, ms: Date.now() - started, already: false });
  return opts.to;
}

/**
 * Is `argv1` the script at `url`? Node resolves the main module through symlinks (import.meta.url is the real path)
 * but leaves process.argv[1] as given, so compare real paths. On macOS the temp folder (/var/folders/…) is a link to
 * /private/var/…: a plain comparison made setup.mjs run from there skip its own main, exit 0 and print nothing (#1812).
 */
export function isMain(url, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(url)) === realpathSync(argv1);
  } catch {
    return url === pathToFileURL(argv1).href;
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    await setup(parseArgs(process.argv.slice(2)));
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ step: "failed", error: e.message })}\n`);
    // exitCode, not exit(): on macOS a pipe is written asynchronously, and exit() can drop the line above.
    process.exitCode = 1;
  }
}
