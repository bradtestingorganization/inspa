#!/usr/bin/env node
// Compat harness (#1457): run one app under Inspa and record the same three numbers for any of them.
//
//   node scripts/compat/run.mjs <fixture> [--mode plugin|zero-config]
//
// <fixture> is a folder with a package.json: a path (from the cwd or from product/) or the name of a
// folder under scripts/compat/test/fixtures/. Its `compat.json` says which elements to click and
// where each one is in the source (https://inspa.app/docs/testing.html, "Compat harness"); an app without one, like
// examples/ledgerly, gets a generated one (lib/generate.mjs).
//
// What a run does:
//   1. takes the machine-wide lock (one fixture at a time), makes a working copy, and installs it
//      with the fixture's own lockfile, cached by lockfile hash (lib/prepare.mjs);
//   2. starts the built `inspa` there with the fake agent (run `npm run build` first);
//   3. in one headless browser: time from the command to the first selectable element, located vs
//      expected file:line:column for every manifest element, and one direct text edit (lib/measure.mjs);
//   4. writes result.json and result.md (and the compat.json it used) to --out, prints the table,
//      stops the server and the browser, and removes what it made.
//
// Options:
//   --mode <m>      plugin (default; today's build plugin) or zero-config (no plugin, via the proxy)
//   --browser <b>   chromium (default), firefox or webkit: the browser the Inspa page and the app run in. The desktop
//                   app's window is WebKit. Firefox and WebKit are set up once per machine (https://inspa.app/docs/testing.html).
//   --stacks javascriptcore   Chromium only: print React's element stacks the way JavaScriptCore does (no name for
//                   React's frame, no frame for a JSX call in tail position; lib/jsc-stacks.js). An imitation for
//                   machines without WebKit; `--browser webkit` is the measurement.
//   --out <dir>     where the result goes (default scripts/compat/.results/<fixture>/<mode>/, and <mode>.<browser>/ for
//                   a browser other than Chromium)
//   --timeout <s>   seconds to wait for the first selectable element (default 180)
//   --headed        show the browser
//   --keep          leave a workspace fixture's working copy behind (its path is printed)
//   --print-manifest  print the compat.json the run would use (generated when the app has none) and stop
//
// Exit code: 0 when the outcome is what the manifest expects (pass, or a fail marked
// `expected: "fail"` with a ticket), 1 otherwise, 2 for a usage or manifest error. In a browser the
// fixture does not list in `browsers` the outcome is reported and the exit code is 0 (`required: false`).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateManifest } from "./lib/generate.mjs";
import { BROWSERS, isRequiredIn, MODES, resolveMode, validateManifest } from "./lib/manifest.mjs";
import { CLI_BIN, measure, startInspa, stopInspa } from "./lib/measure.mjs";
import {
  acquireLock,
  applyMode,
  gitBaseline,
  installKind,
  prepareLockfileFixture,
  prepareWorkspaceFixture,
  PRODUCT,
  resolveFixture,
  unlinkMode,
} from "./lib/prepare.mjs";
import { renderReport, RESULT_SCHEMA_VERSION, verdict } from "./lib/result.mjs";

export class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = {
    fixture: null,
    mode: "plugin",
    browser: "chromium",
    stacks: null,
    out: null,
    timeoutMs: 180_000,
    headed: false,
    keep: false,
    printManifest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined) throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--mode") {
      opts.mode = value();
      if (!MODES.includes(opts.mode)) throw new UsageError(`--mode must be ${MODES.join(" or ")} (got "${opts.mode}")`);
    } else if (arg === "--browser") {
      opts.browser = value();
      if (!BROWSERS.includes(opts.browser)) throw new UsageError(`--browser must be one of ${BROWSERS.join(", ")} (got "${opts.browser}")`);
    } else if (arg === "--stacks") {
      opts.stacks = value();
      if (opts.stacks !== "javascriptcore") throw new UsageError(`--stacks takes javascriptcore (got "${opts.stacks}")`);
    } else if (arg === "--out") opts.out = value();
    else if (arg === "--timeout") {
      const s = Number(value());
      if (!(s > 0)) throw new UsageError("--timeout takes seconds, e.g. --timeout 180");
      opts.timeoutMs = s * 1000;
    } else if (arg === "--headed") opts.headed = true;
    else if (arg === "--keep") opts.keep = true;
    else if (arg === "--print-manifest") opts.printManifest = true;
    else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else if (opts.fixture) throw new UsageError(`one fixture per run (got "${opts.fixture}" and "${arg}")`);
    else opts.fixture = arg;
  }
  if (opts.stacks && opts.browser !== "chromium")
    throw new UsageError(`--stacks ${opts.stacks} imitates another engine's stacks in Chromium: it does not go with --browser ${opts.browser}`);
  if (!opts.fixture)
    throw new UsageError(
      "usage: node scripts/compat/run.mjs <fixture> [--mode plugin|zero-config] [--browser chromium|firefox|webkit] [--stacks javascriptcore] [--out <dir>] [--timeout <s>] [--headed] [--keep] [--print-manifest]",
    );
  return opts;
}

/** The fixture's compat.json, or a generated one when the folder has none. Throws UsageError when it is invalid. */
export function loadManifest(fixtureDir) {
  const file = join(fixtureDir, "compat.json");
  let manifest;
  let generated = false;
  if (existsSync(file)) {
    try {
      manifest = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      throw new UsageError(`${file} is not valid JSON: ${err.message}`);
    }
  } else {
    manifest = generateManifest(fixtureDir);
    generated = true;
  }
  const errors = validateManifest(manifest);
  if (errors.length) throw new UsageError(`${generated ? "the generated manifest" : file} is invalid:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  return { manifest, generated };
}

function repoCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: PRODUCT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export async function main(argv, { log = (line) => console.log(`[compat] ${line}`) } = {}) {
  const opts = parseArgs(argv);
  let fixtureDir;
  try {
    fixtureDir = resolveFixture(opts.fixture);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const { manifest, generated } = loadManifest(fixtureDir);
  if (opts.printManifest) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return 0;
  }
  let modeSpec;
  try {
    modeSpec = resolveMode(manifest, opts.mode);
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (!existsSync(join(PRODUCT, "packages", "cli", "dist", "index.js")))
    throw new UsageError(`${relative(PRODUCT, CLI_BIN)} is not built: run \`npm run build\` in product/ first`);
  const outDir = resolve(
    opts.out ??
      join(
        PRODUCT,
        "scripts",
        "compat",
        ".results",
        manifest.name,
        opts.stacks ? `${opts.mode}.${opts.stacks}-stacks` : opts.browser === "chromium" ? opts.mode : `${opts.mode}.${opts.browser}`,
      ),
  );
  rmSync(join(outDir, "failure.png"), { force: true }); // an earlier run's; a run that does not pass writes its own
  const required = isRequiredIn(manifest, opts.browser);
  const install = installKind(fixtureDir, manifest);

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

  const startedAt = new Date();
  let prepared = { workDir: null, installMs: 0, installCached: false };
  let measured = {
    firstSelectableMs: null,
    resolutionMs: null,
    sources: { total: 0, exact: 0, lineOnly: 0, skipped: 0, accuracy: null, entries: [] },
    edit: { attempted: false, success: false, fileChanged: false, pageChanged: false },
    error: null,
  };
  let readyMs = null;
  let inspaLog = "";
  try {
    cleanup.push(await acquireLock({ log }));
    log(
      `${manifest.name}: ${opts.mode} mode (via ${modeSpec.via}), ${opts.browser}${opts.stacks ? ` with ${opts.stacks}-shaped stacks` : ""}${required ? "" : " (not a required browser for this fixture)"}, ${install} install${generated ? ", generated compat.json" : ""}`,
    );
    if (install === "workspace") {
      prepared = prepareWorkspaceFixture(fixtureDir);
      if (opts.keep) log(`working copy kept at ${prepared.workDir}`);
      else cleanup.push(() => rmSync(prepared.workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));
    } else {
      prepared = prepareLockfileFixture(fixtureDir, manifest.name, { log });
      log(prepared.installCached ? "install: cached" : `install: ${(prepared.installMs / 1000).toFixed(1)}s`);
    }
    applyMode(prepared.workDir, modeSpec);
    if (install === "lockfile") cleanup.push(() => unlinkMode(prepared.workDir, modeSpec));
    gitBaseline(prepared.workDir);

    let started;
    try {
      // A monorepo fixture names its app's folder (`app`): `inspa` runs there, as its owner would run it.
      started = await startInspa(manifest.app ? join(prepared.workDir, manifest.app) : prepared.workDir, {
        args: modeSpec.args,
        env: modeSpec.env,
        timeoutMs: opts.timeoutMs,
      });
    } catch (err) {
      await stopInspa(err.child);
      throw err;
    }
    cleanup.push(() => stopInspa(started.child));
    readyMs = started.readyMs;
    log(`inspa is up after ${(readyMs / 1000).toFixed(1)}s at ${started.url}`);
    measured = await measure({
      url: started.url,
      t0: started.t0,
      manifest,
      workDir: prepared.workDir,
      appDir: manifest.app ? join(prepared.workDir, manifest.app) : prepared.workDir,
      via: modeSpec.via,
      browser: opts.browser,
      stacks: opts.stacks,
      timeoutMs: opts.timeoutMs,
      headless: !opts.headed,
      log,
      diagDir: outDir,
    });
    inspaLog = started.log();
  } catch (err) {
    if (err instanceof UsageError) throw err;
    measured.error = String(err.message ?? err);
  } finally {
    await runCleanup();
    for (const sig of STOP_ON) process.off(sig, onStop);
    process.stdout.off("error", onStop);
    process.stderr.off("error", onStop);
  }

  const v = verdict(measured, modeSpec.expected);
  const result = {
    schemaVersion: RESULT_SCHEMA_VERSION,
    fixture: manifest.name,
    path: relative(PRODUCT, fixtureDir).split("\\").join("/"),
    labels: manifest.labels ?? {},
    mode: opts.mode,
    via: modeSpec.via,
    browser: opts.browser,
    // "javascriptcore" when Chromium imitated that engine's stacks (--stacks); absent otherwise.
    ...(opts.stacks ? { stacks: opts.stacks } : {}),
    // False when the fixture does not list this browser in `browsers`: the outcome is reported and fails nothing.
    required,
    expected: modeSpec.expected,
    ticket: modeSpec.ticket,
    outcome: v.outcome,
    ok: v.ok,
    reasons: v.reasons,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    manifestGenerated: generated,
    timings: {
      install,
      installMs: prepared.installMs,
      installCached: prepared.installCached,
      // Both from the moment the `inspa` command was started.
      serverReadyMs: readyMs,
      firstSelectableMs: measured.firstSelectableMs,
      resolutionMs: measured.resolutionMs,
    },
    sources: measured.sources,
    edit: measured.edit,
    hydration: measured.hydration ?? [],
    environment: { commit: repoCommit(), node: process.version, platform: `${process.platform}-${process.arch}` },
    // What `inspa` printed, when the run did not pass: the first thing to read.
    ...(v.passed ? {} : { log: inspaLog.slice(-4000) }),
    // And what the canvas held then (lib/measure.mjs, diagnose): its screens, the app frame, failure.png beside this file.
    ...(v.passed || !measured.diagnostics ? {} : { diagnostics: measured.diagnostics }),
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(outDir, "compat.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const report = renderReport(result);
  writeFileSync(join(outDir, "result.md"), report);
  process.stdout.write(`\n${report}\n`);
  log(`result: ${join(outDir, "result.json")}`);
  return v.ok || !required ? 0 : 1;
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
