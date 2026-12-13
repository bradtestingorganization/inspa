#!/usr/bin/env node
// Follow-init check (#1618): does a Next.js app work when its owner does exactly what
// `inspa init` prints, and nothing else?
//
//   node scripts/compat/follow-init.mjs <fixture> [--bundler webpack|turbopack] [--headed]
//
// run.mjs sets a fixture up itself (its `plugin/` files, packages copied into node_modules), so it
// cannot see an `init` that forgets a step or prints an install that does not work. This script
// takes the app as its owner wrote it and only does what the command says:
//   1. a working copy of the fixture with its own install (lib/prepare.mjs), minus the fixture's
//      `plugin/` folder; with `--bundler turbopack` the dev script gets Next's Turbopack flag;
//   2. `inspa init --yes` from this checkout: it must exit 0;
//   3. every install command it printed is run as printed, with no extra flag: each must exit 0 and
//      print no peer-dependency warning; for Turbopack the result must be a real folder, not a link;
//   4. `inspa` is started there and measured like any compat run (lib/measure.mjs): the overlay
//      loads, the manifest's elements are selectable with their source, one text edit lands.
// Nothing of the fixture's `plugin` mode is used. Takes the same machine-wide lock as run.mjs.
// Exit code: 0 when every step passed, 1 otherwise, 2 for a usage error.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CLI_BIN, measure, startInspa, stopInspa } from "./lib/measure.mjs";
import { acquireLock, cleanEnv, gitBaseline, installKind, prepareLockfileFixture, resolveFixture } from "./lib/prepare.mjs";
import { verdict } from "./lib/result.mjs";
import { loadManifest, UsageError } from "./run.mjs";

export const BUNDLERS = ["webpack", "turbopack"];
const INSPA_PACKAGES = ["@inspa/next", "@inspa/vite-plugin"];

/**
 * The install commands in what `inspa init` printed: the indented lines right under each line that
 * ends "install it:" (or "integration:"), in order, without repeats. Exactly what a reader would copy.
 */
export function commandsFromInit(output) {
  const lines = output.split(/\r?\n/);
  const commands = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/install (?:it|the plugin|the Next\.js integration):\s*$/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === "") j++;
    for (; j < lines.length && /^ {2}\S/.test(lines[j]); j++) if (!commands.includes(lines[j].trim())) commands.push(lines[j].trim());
  }
  return commands;
}

/** The dev script that runs this Next version on `bundler`: `--turbo` before 15, `--turbopack` from 15, `--webpack` from 16. */
export function devScript(nextVersion, bundler) {
  const major = Number(/\d+/.exec(nextVersion ?? "")?.[0] ?? 0);
  if (bundler === "turbopack") return major >= 15 ? "next dev --turbopack" : "next dev --turbo";
  return major >= 16 ? "next dev --webpack" : "next dev";
}

/** Lines of npm's output that say a peer dependency is missing or in conflict. */
export function peerWarnings(output) {
  return output.split(/\r?\n/).filter((line) => /ERESOLVE|peer dep|peerOptional|\bpeer\b.*\bfrom\b/i.test(line) && /warn|ERR|error/i.test(line));
}

export function parseArgs(argv) {
  const opts = { fixture: null, bundler: "webpack", headed: false, timeoutMs: 180_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bundler") {
      opts.bundler = argv[++i];
      if (!BUNDLERS.includes(opts.bundler)) throw new UsageError(`--bundler must be ${BUNDLERS.join(" or ")} (got "${opts.bundler}")`);
    } else if (arg === "--headed") opts.headed = true;
    else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else if (opts.fixture) throw new UsageError(`one fixture per run (got "${opts.fixture}" and "${arg}")`);
    else opts.fixture = arg;
  }
  if (!opts.fixture) throw new UsageError("usage: node scripts/compat/follow-init.mjs <fixture> [--bundler webpack|turbopack] [--headed]");
  return opts;
}

export async function main(argv, { log = (line) => console.log(`[follow-init] ${line}`) } = {}) {
  const opts = parseArgs(argv);
  let fixtureDir;
  let manifest;
  try {
    fixtureDir = resolveFixture(opts.fixture);
    ({ manifest } = loadManifest(fixtureDir));
  } catch (err) {
    throw err instanceof UsageError ? err : new UsageError(err.message);
  }
  if (installKind(fixtureDir, manifest) !== "lockfile" || !existsSync(join(fixtureDir, "package-lock.json")))
    throw new UsageError(`${opts.fixture} is not a lockfile fixture: this check needs an app with its own install`);
  const fixturePkg = JSON.parse(readFileSync(join(fixtureDir, "package.json"), "utf8"));
  if (!fixturePkg.dependencies?.next) throw new UsageError(`${opts.fixture} is not a Next.js app: this check follows what \`inspa init\` prints for Next`);
  if (!existsSync(join(CLI_BIN, "..", "..", "dist", "index.js"))) throw new UsageError("the CLI is not built: run `npm run build` in product/ first");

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
  const failures = [];
  try {
    cleanup.push(await acquireLock({ log }));
    const { workDir } = prepareLockfileFixture(fixtureDir, manifest.name, { log });
    const slot = (name) => join(workDir, "node_modules", ...name.split("/"));
    // The cached install is shared with run.mjs: start without Inspa's packages, and take out what this run installs.
    const removeInstalled = () => {
      spawnSync("npm", ["uninstall", "--no-audit", "--no-fund", ...INSPA_PACKAGES], {
        cwd: workDir,
        env: cleanEnv(),
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      for (const name of INSPA_PACKAGES) rmSync(slot(name), { recursive: true, force: true });
    };
    for (const name of INSPA_PACKAGES) rmSync(slot(name), { recursive: true, force: true });
    cleanup.push(removeInstalled);

    // The app as its owner has it: no plugin-mode files, and the dev script of the bundler under test.
    rmSync(join(workDir, "plugin"), { recursive: true, force: true });
    const pkgFile = join(workDir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
    pkg.scripts = { ...pkg.scripts, dev: devScript(pkg.dependencies.next, opts.bundler) };
    writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
    gitBaseline(workDir);
    log(`${manifest.name}: next ${pkg.dependencies.next}, dev script \`${pkg.scripts.dev}\``);

    const init = spawnSync(process.execPath, [CLI_BIN, "init", "--yes"], {
      cwd: workDir,
      env: cleanEnv({ NO_COLOR: "1", FORCE_COLOR: "0" }),
      encoding: "utf8",
    });
    const printed = `${init.stdout ?? ""}${init.stderr ?? ""}`;
    process.stdout.write(`${printed.trimEnd().replace(/^/gm, "  | ")}\n`);
    if (init.status !== 0) failures.push(`\`inspa init --yes\` exited ${init.status}`);

    const commands = commandsFromInit(init.stdout ?? "");
    if (commands.length === 0) failures.push("`inspa init` printed no install command");
    for (const command of commands) {
      log(`running, as printed: ${command}`);
      const r = spawnSync(command, { cwd: workDir, env: cleanEnv(), encoding: "utf8", shell: true });
      const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
      if (r.status !== 0) failures.push(`\`${command}\` exited ${r.status}: ${output.trim().split("\n").slice(-6).join(" | ")}`);
      const peers = peerWarnings(output);
      if (peers.length) failures.push(`\`${command}\` warned about peer dependencies: ${peers.slice(0, 3).join(" | ")}`);
    }
    const installed = lstatSync(slot("@inspa/next"), { throwIfNoEntry: false });
    if (!installed) failures.push("@inspa/next is not in node_modules after the printed commands");
    else log(`@inspa/next is installed as a ${installed.isSymbolicLink() ? "link to the checkout" : "real folder"}`);
    if (installed?.isSymbolicLink() && opts.bundler === "turbopack")
      failures.push("init printed a linked install for a Turbopack app, which Turbopack cannot load");
    if (existsSync(slot("vite"))) failures.push("the printed install put `vite` into a Next.js app");

    if (failures.length === 0) {
      gitBaseline(workDir);
      let started;
      try {
        started = await startInspa(workDir, { timeoutMs: opts.timeoutMs });
      } catch (err) {
        await stopInspa(err.child);
        throw err;
      }
      cleanup.push(() => stopInspa(started.child));
      log(`inspa is up after ${(started.readyMs / 1000).toFixed(1)}s at ${started.url}`);
      // Which bundler really served the app: webpack's page loads its runtime as chunks/webpack.js, Turbopack's has no such chunk.
      const appUrl = /Dev server running at (http:\/\/\S+)/.exec(started.log())?.[1];
      const html = appUrl
        ? await fetch(new URL(manifest.route ?? "/", appUrl), { signal: AbortSignal.timeout(opts.timeoutMs) }).then(
            (r) => r.text(),
            () => "",
          )
        : "";
      const served = /\/_next\/static\/chunks\/webpack[.-]/.test(html) ? "webpack" : html.includes("/_next/static/chunks/") ? "turbopack" : null;
      log(`the app's dev server at ${appUrl ?? "(no URL printed)"} is serving with ${served ?? "an unknown bundler"}`);
      if (served !== opts.bundler) failures.push(`the dev server ran ${served ?? "an unknown bundler"}, not ${opts.bundler}`);
      const measured = await measure({ url: started.url, t0: started.t0, manifest, workDir, timeoutMs: opts.timeoutMs, headless: !opts.headed, log });
      const devLog = started.log();
      failures.push(...verdict(measured, "pass").reasons);
      if (failures.length) process.stdout.write(`${devLog.slice(-3000).trimEnd().replace(/^/gm, "  > ")}\n`);
    }
  } catch (err) {
    failures.push(String(err.message ?? err));
  } finally {
    await runCleanup();
    for (const sig of STOP_ON) process.off(sig, onStop);
    process.stdout.off("error", onStop);
    process.stderr.off("error", onStop);
  }
  if (failures.length === 0) log(`${manifest.name} on ${opts.bundler}: following \`inspa init\` literally gives a working set-up`);
  else for (const failure of failures) log(`${manifest.name} on ${opts.bundler}: FAILED: ${failure}`);
  return failures.length === 0 ? 0 : 1;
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
