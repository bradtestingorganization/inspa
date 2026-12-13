#!/usr/bin/env node
// The compat matrix (#1459): every fixture, in each mode and browser it declares, one after another.
//
//   node scripts/compat/matrix.mjs [--out <dir>] [--fixtures a,b*] [--changed-file <file>] [--dry-run]
//
// It finds the fixtures (lib/matrix.mjs), runs `run.mjs` for every cell and the checks next to them
// (the standalone check per fixture, and what budgets.json lists under `checks`), each as its own
// process with a time limit, and writes under --out what `report.mjs` reads:
//   <fixture>/<mode>[.<browser>]/result.json   run.mjs's own result, or a `crash` result when the
//                                              cell died, timed out or wrote nothing
//   <fixture>/<mode>[.<browser>]/log.txt       what the cell printed
//   _checks/<id>/check.json                    one per check: ok, exit code, the end of its output
//   _checks/<id>/...                           what the check writes itself (INSPA_COMPAT_CHECK_DIR):
//                                              render-diff.json and the screenshots of a render-diff check
//   matrix.json                                the plan, written before the first cell, and how long
//                                              each cell took, written after the last
// One cell at a time: run.mjs takes the lock of its cache folder anyway, and the runner is an 8 GB laptop.
// The scheduled job gives the matrix a cache folder (and so a lock) of its own (INSPA_COMPAT_CACHE),
// so it never waits for, or keeps waiting, the merge train's specs that use the harness.
//
// Stopping: SIGINT, SIGTERM or SIGHUP (a cancelled job, the job's time limit, a closed terminal) stops
// the cell that is running (SIGTERM to its process group, so run.mjs cleans up; SIGKILL after a grace
// period), then every process group the cell wrote down (INSPA_COMPAT_GROUPS: the `inspa` and the
// dev server it started), removes the lock if the killed cell still held it, starts nothing more,
// writes matrix.json with `stopped`, and exits 128 + the signal's number. A second signal stops at once.
//
// Options:
//   --out <dir>            where the results go (default scripts/compat/.results)
//   --fixtures <list>      only these fixtures: names separated by commas, `*` matches anything
//   --changed-file <file>  only what the changed paths in this file affect (one repo-relative path
//                          per line, as `git diff --name-only` prints them)
//   --browsers <list>      also run every fixture in these browsers (not required where the fixture
//                          does not list them)
//   --cell-timeout <s>     seconds one cell or check may take (default 600)
//   --budget-min <m>       stop starting cells after this many minutes; the rest are "not run"
//   --no-checks            cells only
//   --dry-run              print the plan and stop
//   --list-browsers        print the browsers of the plan other than Chromium, on one line, and stop
//                          (what `npx playwright install` still has to fetch on a new runner)
//   --real-world <list>    the real-world apps of real-world.json instead of the fixtures (#229): names
//                          separated by commas, `*` for anything, `all` for every app. Each app's pinned
//                          commit is fetched into INSPA_COMPAT_CACHE (never into this repo), installed
//                          there with its own package manager (cached per commit and recipe), set up,
//                          started with its own dev command on a free port (`{port}` in `dev` or `env`),
//                          and every route it lists is opened; --cell-timeout limits the dev server's
//                          start. <out>/real-world/<app>/result.json says how each stage went and
//                          <out>/real-world/report.md is the table. With --dry-run it prints the apps,
//                          their pins and which framework has no app yet. An app with a `canvas` entry
//                          then has the canvas opened on it (lib/real-world-canvas.mjs): the built
//                          `inspa --url <its dev server> --proxy`, a click that selects with a source,
//                          and one direct text edit that must change only the entry's file (put back
//                          after). This part needs `npm run build` and Playwright's Chromium.
//                          Once the canvas passed, the prompt stage (lib/real-world-prompt.mjs, CP-5
//                          #1610) sends two fake-agent prompts on the same app: one with the entry's
//                          element selected, which must land in that element's file, show in the frame
//                          and come back off with ⌘Z, and one with nothing selected and the first screen
//                          focused, which must land in the screen's page and not the shell.
//                          After the prompts (passed or not: ×3 needs only the canvas's selection), the
//                          ×3 stage (lib/real-world-explore.mjs, CP-7 #1796) turns ×3 on with the
//                          entry's element selected: three option frames
//                          must show, Pick B must land in that element's file only (bytes and git
//                          status), and the explore refs it left are deleted.
//                          A failure before the dev server answers (checkout, install, setup, start) is
//                          infrastructure and is retried once; a route, canvas or edit failure is the
//                          product's and never is. <out>/real-world/bugs.json lists one bug per failing
//                          app with its owning lane, for the workflow's notify job.
//   --no-start             with --real-world: stop after the checkout
//   --no-canvas            with --real-world: stop after the routes, even for an app with a `canvas` entry
//   --no-prompts           with --real-world: stop after the canvas's direct edit, without the two prompts (nor ×3)
//   --no-explore           with --real-world: stop after the two prompts, without ×3 and Pick
//
// Exit code: 0 when the matrix ran to its end, whatever the cells did (report.mjs gives the verdict),
// 1 when a --real-world app did not pass, 2 for a usage or configuration error, 129 / 130 / 143 when SIGHUP / SIGINT / SIGTERM stopped it.
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_VIA } from "./lib/manifest.mjs";
import {
  BROWSERS,
  cellDir,
  DEFAULT_BROWSER,
  findFixtures,
  loadBudgets,
  planMatrix,
  PRODUCT,
  renderPlan,
} from "./lib/matrix.mjs";
import {
  acquireLock,
  cacheRoot,
  killRegisteredGroups,
} from "./lib/prepare.mjs";
import {
  checkoutApp,
  coverage,
  loadRealWorld,
  renderRealWorldPlan,
  selectApps,
} from "./lib/real-world.mjs";
import { runCanvas } from "./lib/real-world-canvas.mjs";
import { promptCell, runPrompts } from "./lib/real-world-prompt.mjs";
import { runExplore } from "./lib/real-world-explore.mjs";
import {
  failureKind,
  freePort,
  installApp,
  probeRoutes,
  realWorldBugs,
  renderRealWorldReport,
  startDev,
  stopDev,
} from "./lib/real-world-run.mjs";
import { RESULT_SCHEMA_VERSION } from "./lib/result.mjs";

export class UsageError extends Error {}

export const MATRIX_SCHEMA_VERSION = 1;
const LIST_RE = /^[a-z0-9*-]+(,[a-z0-9*-]+)*$/;
const USAGE =
  "usage: node scripts/compat/matrix.mjs [--out <dir>] [--fixtures a,b*] [--changed-file <file>] [--browsers firefox,webkit] [--cell-timeout <s>] [--budget-min <m>] [--no-checks] [--dry-run] [--list-browsers] [--real-world <apps|all> [--no-start] [--no-canvas] [--no-prompts] [--no-explore]]";

export function parseArgs(argv) {
  const opts = {
    out: null,
    fixtures: null,
    changedFile: null,
    browsers: null,
    cellTimeoutMs: 600_000,
    budgetMs: null,
    checks: true,
    dryRun: false,
    listBrowsers: false,
    realWorld: null,
    start: true,
    canvas: true,
    prompts: true,
    explore: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined)
        throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    const positive = (what) => {
      const n = Number(value());
      if (!(n > 0))
        throw new UsageError(`${arg} takes ${what}, e.g. ${arg} 600`);
      return n;
    };
    if (arg === "--out") opts.out = value();
    else if (arg === "--fixtures") {
      const list = value();
      if (!LIST_RE.test(list))
        throw new UsageError(
          `--fixtures takes fixture names separated by commas (lower-case letters, digits, "-", and "*" for anything), got "${list}"`,
        );
      opts.fixtures = list.split(",");
    } else if (arg === "--changed-file") opts.changedFile = value();
    else if (arg === "--browsers") {
      opts.browsers = value().split(",");
      const unknown = opts.browsers.filter((b) => !BROWSERS.includes(b));
      if (unknown.length)
        throw new UsageError(
          `--browsers: unknown browser ${unknown.join(", ")} (use ${BROWSERS.join(", ")})`,
        );
    } else if (arg === "--cell-timeout")
      opts.cellTimeoutMs = positive("seconds") * 1000;
    else if (arg === "--budget-min")
      opts.budgetMs = positive("minutes") * 60_000;
    else if (arg === "--no-checks") opts.checks = false;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--list-browsers") opts.listBrowsers = true;
    else if (arg === "--no-start") opts.start = false;
    else if (arg === "--no-canvas") opts.canvas = false;
    else if (arg === "--no-prompts") opts.prompts = false;
    else if (arg === "--no-explore") opts.explore = false;
    else if (arg === "--real-world") {
      const list = value();
      if (!LIST_RE.test(list))
        throw new UsageError(
          `--real-world takes app names separated by commas (lower-case letters, digits, "-", "*" for anything, or all), got "${list}"`,
        );
      opts.realWorld = list.split(",");
    } else
      throw new UsageError(
        arg.startsWith("-")
          ? `unknown option ${arg}\n${USAGE}`
          : `unexpected argument "${arg}"\n${USAGE}`,
      );
  }
  if (!opts.start && !opts.realWorld)
    throw new UsageError(
      "--no-start only goes with --real-world (it stops after the checkout)",
    );
  if (!opts.canvas && !opts.realWorld)
    throw new UsageError(
      "--no-canvas only goes with --real-world (it stops after the routes)",
    );
  if (!opts.prompts && !opts.realWorld)
    throw new UsageError(
      "--no-prompts only goes with --real-world (it stops after the canvas)",
    );
  if (!opts.explore && !opts.realWorld)
    throw new UsageError(
      "--no-explore only goes with --real-world (it stops after the prompts)",
    );
  if (
    opts.realWorld &&
    (opts.fixtures || opts.changedFile || opts.browsers || opts.listBrowsers)
  )
    throw new UsageError(
      "--real-world runs the real-world apps, not the fixtures: it does not go with --fixtures, --changed-file, --browsers or --list-browsers",
    );
  return opts;
}

/**
 * `--real-world`: for each app, fetch its pinned commit into the cache, install it and run its setup
 * (cached per commit and recipe), start its own dev server on a free port and open every route it
 * lists, then open the canvas on it when it has a `canvas` entry; then stop it. One app at a time, under the cache folder's lock, like the fixtures' cells.
 * Writes <out>/real-world/<app>/result.json (and dev.log when the server started) and
 * <out>/real-world/report.md. Returns the exit code: 0 when every app passed, 1 when one did not.
 * `--no-start` stops after the checkout.
 */
export async function realWorldMain(opts, deps = {}) {
  const {
    log,
    root = PRODUCT,
    file = join(root, "scripts", "compat", "real-world.json"),
    checkout = checkoutApp,
    install = installApp,
    start = startDev,
    stop = stopDev,
    probe = probeRoutes,
    canvas = runCanvas,
    prompts = runPrompts,
    explore = runExplore,
    port = freePort,
    lock = acquireLock,
    env = process.env,
  } = deps;
  let cfg;
  let apps;
  try {
    cfg = loadRealWorld(file);
    apps = selectApps(cfg, opts.realWorld);
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (opts.dryRun) {
    process.stdout.write(`${renderRealWorldPlan(apps, cfg)}\n`);
    return 0;
  }
  const outDir = resolve(
    opts.out ?? join(root, "scripts", "compat", ".results"),
  );
  const missing = coverage(cfg).missing;
  if (missing.length) log(`no real-world app yet for: ${missing.join(", ")}`);
  const cache = cacheRoot(env);
  const release = opts.start ? await lock({ root: cache, log }) : () => {};
  // A signal stops the running dev server before this process goes.
  let running = null;
  const onSignal = (sig) => {
    log(`${sig}: stopping`);
    void Promise.resolve(running && stop(running, { env })).finally(() => {
      release();
      process.exit(128 + SIGNAL_NUMBERS[sig]);
    });
  };
  if (opts.start && deps.handleSignals !== false)
    for (const sig of Object.keys(SIGNAL_NUMBERS)) process.once(sig, onSignal);
  const results = [];
  /** One attempt at an app: checkout, install and setup, dev server, routes, canvas. Fills `record` in. */
  const attemptApp = async (app, record, dir) => {
    let co;
    try {
      co = checkout(app, { root: cache, log });
      record.checkout = {
        ok: true,
        appDir: co.appDir,
        cached: co.cached,
        ms: co.durationMs,
      };
      log(
        `${app.name}: ${app.sha.slice(0, 12)} ${co.cached ? "already checked out" : `fetched in ${(co.durationMs / 1000).toFixed(0)}s`} at ${co.appDir}`,
      );
    } catch (err) {
      record.checkout = { ok: false, appDir: null, cached: false, ms: null };
      record.error = `checkout: ${err.message ?? err}`;
      log(`${app.name}: FAILED: ${record.error}`);
      return;
    }
    if (!opts.start) {
      record.ok = true;
      return;
    }
    record.install = install(app, {
      repoDir: co.repoDir,
      appDir: co.appDir,
      log,
      env,
    });
    if (!record.install.ok) {
      record.error = record.install.error;
      log(`${app.name}: FAILED: ${record.error}`);
      return;
    }
    log(
      `${app.name}: ${record.install.cached ? "install: cached" : `installed in ${(record.install.ms / 1000).toFixed(0)}s`}`,
    );
    const devPort = await port();
    let server = null;
    try {
      server = await start(app, co.appDir, {
        port: devPort,
        env,
        timeoutMs: opts.cellTimeoutMs,
        onSpawn: (child) => (running = child),
      });
      record.dev = {
        ok: true,
        port: devPort,
        url: server.url,
        readyMs: server.readyMs,
      };
      log(
        `${app.name}: dev server up after ${(server.readyMs / 1000).toFixed(1)}s at ${server.url}`,
      );
      record.routes = await probe(server.url, app.routes);
      const bad = record.routes.filter((r) => !r.ok);
      record.ok = bad.length === 0;
      if (bad.length)
        record.error = `route ${bad.map((r) => `${r.route}: ${r.error}`).join("; ")}`;
      for (const r of record.routes)
        log(
          `${app.name}: ${r.route} ${r.ok ? "rendered" : `FAILED (${r.error})`} in ${(r.ms / 1000).toFixed(1)}s`,
        );
      // The canvas (part 3): only for an app with a `canvas` entry, and only once its routes rendered.
      if (record.ok && app.canvas && opts.canvas) {
        const { log: inspaLog, ...seen } = await canvas(
          app,
          co.appDir,
          server.url,
          { log, timeoutMs: opts.cellTimeoutMs },
        );
        record.canvas = seen;
        if (inspaLog) writeFileSync(join(dir, "inspa.log"), inspaLog);
        record.ok = seen.ok;
        if (!seen.ok) record.error = `canvas: ${seen.error}`;
        log(
          `${app.name}: canvas ${seen.ok ? `passed (selectable after ${(seen.firstSelectableMs / 1000).toFixed(1)}s, edit landed in ${app.canvas.edit.file})` : `FAILED (${seen.error})`}`,
        );
        // The prompts (CP-5, #1610): only once the direct edit landed. A wrong file is the product's, never retried.
        if (seen.ok && opts.prompts !== false) {
          const p = await prompts(app, co.appDir, server.url, {
            log,
            timeoutMs: opts.cellTimeoutMs,
            diagDir: dir,
          });
          record.prompts = {
            ok: p.ok,
            selected: p.selected,
            open: p.open,
            seen: p.seen,
          };
          record.ok = p.ok;
          if (!p.ok)
            record.error = `prompt: ${promptCell(p, { max: Number.POSITIVE_INFINITY })}`;
          // ×3 and Pick (CP-7, #1796): after the prompts, whatever they did. ×3 needs only the selection the canvas
          // proved, so a known prompt red (the nothing-selected prompt, #1894) must not hide its verdict: the row
          // stays red on the prompt and the ×3 Pick cell says what ×3 did. Never retried, like the prompts.
          if (opts.explore !== false) {
            const x = await explore(app, co.appDir, server.url, {
              log,
              timeoutMs: opts.cellTimeoutMs,
              diagDir: dir,
            });
            record.explore = { ok: x.ok, error: x.error, seen: x.seen };
            record.ok = p.ok && x.ok;
            if (!x.ok)
              record.error = [record.error, `explore: ${x.error}`]
                .filter(Boolean)
                .join("; ");
          }
        }
      }
    } catch (err) {
      const why = String(err.message ?? err);
      log(`${app.name}: FAILED: ${why}`);
      if (server) {
        // The server was up: a throw from the routes or the canvas is the product's, never retried.
        record.ok = false;
        const routesOk =
          record.routes.length > 0 && record.routes.every((r) => r.ok);
        if (record.prompts && opts.explore !== false) {
          const error = `inspa: ${why.split("\n")[0]}`;
          record.explore = { ok: false, error };
          record.error = [
            record.prompts.ok ? null : record.error,
            `explore: ${error}`,
          ]
            .filter(Boolean)
            .join("; ");
        } else if (record.canvas?.ok && opts.prompts !== false) {
          const error = `inspa: ${why.split("\n")[0]}`;
          record.prompts = {
            ok: false,
            selected: { ok: false, error },
            open: { ok: false, error },
          };
          record.error = `prompt: ${error}`;
        } else if (routesOk && app.canvas && opts.canvas) {
          record.canvas = {
            ...(record.canvas ?? {}),
            ok: false,
            error: why.split("\n")[0],
          };
          record.error = `canvas: ${why.split("\n")[0]}`;
        } else record.error = `route: ${why.split("\n")[0]}`;
      } else {
        record.dev = { ok: false, port: devPort, url: null, readyMs: null };
        record.error = `dev: ${why.split("\n")[0]}`;
        server = { child: err.child ?? running, log: () => why };
      }
    } finally {
      if (server?.child ?? running)
        await stop(server?.child ?? running, { env });
      running = null;
      if (server?.log) writeFileSync(join(dir, "dev.log"), server.log());
    }
  };
  try {
    for (const app of apps) {
      const dir = join(outDir, "real-world", app.name);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const startedAt = Date.now();
      const record = {
        name: app.name,
        framework: app.framework,
        repo: app.repo,
        sha: app.sha,
        licence: app.licence,
        startedAt: new Date(startedAt).toISOString(),
      };
      results.push(record);
      // One retry, only for an infrastructure failure (checkout, install, setup, the dev server's
      // start): a route, canvas, edit or prompt failure is the product's and is never retried.
      for (let attempt = 1; ; attempt++) {
        Object.assign(record, {
          ok: false,
          error: null,
          checkout: null,
          install: null,
          dev: null,
          routes: [],
          canvas: null,
          prompts: null,
          explore: null,
        });
        await attemptApp(app, record, dir);
        const failure = failureKind(record);
        if (attempt > 1 || failure?.kind !== "infra") break;
        record.retried = { stage: failure.stage, error: record.error };
        for (const f of ["dev.log", "inspa.log"])
          if (existsSync(join(dir, f)))
            renameSync(join(dir, f), join(dir, `attempt1-${f}`));
        log(
          `${app.name}: infrastructure failure (${failure.stage}), retrying once`,
        );
      }
      writeFileSync(
        join(dir, "result.json"),
        `${JSON.stringify({ ...record, durationMs: Date.now() - startedAt }, null, 2)}\n`,
      );
    }
  } finally {
    for (const sig of Object.keys(SIGNAL_NUMBERS)) process.off(sig, onSignal);
    release();
  }
  const passed = results.filter((r) => r.ok).length;
  if (opts.start) {
    const report = renderRealWorldReport(results, { missing });
    mkdirSync(join(outDir, "real-world"), { recursive: true });
    writeFileSync(join(outDir, "real-world", "report.md"), `${report}\n`);
    // One bug per failing app, for the workflow's notify job (it files each in the owning lane).
    writeFileSync(
      join(outDir, "real-world", "bugs.json"),
      `${JSON.stringify(realWorldBugs(results), null, 2)}\n`,
    );
    process.stdout.write(`\n${report}\n\n`);
    log(
      `${passed}/${apps.length} app(s) passed; results in ${join(outDir, "real-world")}`,
    );
  } else
    log(
      `${passed}/${apps.length} app(s) checked out; results in ${join(outDir, "real-world")}`,
    );
  return passed === apps.length ? 0 : 1;
}

/** A result for a cell that left none: the table then has its row, and the report counts it as a failure. */
export function crashResult(
  cell,
  { reason, startedAt, durationMs, log = "", labels = {}, environment = {} },
) {
  return {
    schemaVersion: RESULT_SCHEMA_VERSION,
    fixture: cell.fixture,
    path: cell.path,
    labels,
    mode: cell.mode,
    via: cell.via ?? DEFAULT_VIA[cell.mode],
    ...(cell.browser && cell.browser !== DEFAULT_BROWSER
      ? { browser: cell.browser, required: cell.listed !== false }
      : {}),
    expected: cell.expected,
    ticket: cell.ticket ?? null,
    outcome: "crash",
    ok: false,
    crashed: true,
    reasons: [reason],
    startedAt,
    durationMs,
    manifestGenerated: false,
    timings: {
      install: null,
      installMs: null,
      installCached: false,
      serverReadyMs: null,
      firstSelectableMs: null,
      resolutionMs: null,
    },
    sources: {
      total: 0,
      exact: 0,
      lineOnly: 0,
      skipped: 0,
      accuracy: null,
      entries: [],
    },
    edit: {
      attempted: false,
      success: false,
      fileChanged: false,
      pageChanged: false,
    },
    hydration: [],
    environment,
    log: log.slice(-4000),
  };
}

/** The processes runProcess has started and not yet seen close: what a signal must stop. */
const ACTIVE = new Set();
export const SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

const signalGroup = (child, sig) => {
  try {
    if (process.platform === "win32") child.kill(sig);
    else process.kill(-child.pid, sig);
  } catch {
    // already gone
  }
};

/**
 * Stop every process runProcess started: SIGTERM to its group (run.mjs cleans up on it), SIGKILL
 * `graceMs` later to whatever is left. Resolves when they have all closed.
 */
export function stopActive({ graceMs = 20_000 } = {}) {
  return Promise.all(
    [...ACTIVE].map(
      (entry) =>
        new Promise((done) => {
          entry.stopping = true;
          signalGroup(entry.child, "SIGTERM");
          const timer = setTimeout(
            () => signalGroup(entry.child, "SIGKILL"),
            graceMs,
          );
          entry.closed.then(() => {
            clearTimeout(timer);
            done();
          });
        }),
    ),
  );
}

/** SIGKILL every group at once: the last word, from an `exit` handler or a second signal. */
export function killActiveNow() {
  for (const entry of ACTIVE) signalGroup(entry.child, "SIGKILL");
}

/** The pids of the processes runProcess has running. */
export const activePids = () => [...ACTIVE].map((entry) => entry.child.pid);

/**
 * Run one process to its end or to the time limit. It gets its own process group, so a limit stops
 * the dev server and the browser under it too: SIGTERM first (run.mjs cleans up on it), SIGKILL
 * `graceMs` later. Whatever is left in the group when the process closes is killed, every time.
 * Resolves `{ code, signal, timedOut, stopped, output, durationMs, pid }`; never rejects.
 */
export function runProcess(
  args,
  { cwd = PRODUCT, timeoutMs, env = process.env, graceMs = 10_000 } = {},
) {
  return new Promise((done) => {
    const t0 = Date.now();
    let output = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      return void done({
        code: null,
        signal: null,
        timedOut: false,
        stopped: false,
        output: String(err.message ?? err),
        durationMs: 0,
        pid: null,
      });
    }
    let markClosed;
    const entry = {
      child,
      stopping: false,
      closed: new Promise((r) => (markClosed = r)),
    };
    ACTIVE.add(entry);
    const keep = (chunk) => {
      output = (output + chunk).slice(-200_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let killTimer;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          signalGroup(child, "SIGTERM");
          killTimer = setTimeout(() => signalGroup(child, "SIGKILL"), graceMs);
        }, timeoutMs)
      : null;
    let finished = false;
    const finish = (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      // Whatever the process left in its group goes with it.
      signalGroup(child, "SIGKILL");
      ACTIVE.delete(entry);
      markClosed();
      done({
        code,
        signal,
        timedOut,
        stopped: entry.stopping,
        output,
        durationMs: Date.now() - t0,
        pid: child.pid,
      });
    };
    child.on("error", (err) => {
      keep(`\n${err.message}`);
      finish(null, null);
    });
    child.on("close", finish);
  });
}

/** After a cell: stop the groups it wrote down and left running, and take back a lock its process left behind. */
export function sweepAfterCell({
  groupsDir,
  pid,
  env = process.env,
  log = () => {},
}) {
  const left = killRegisteredGroups(groupsDir);
  if (left.length)
    log(
      `stopped ${left.length} process group(s) the cell left running (${left.join(", ")})`,
    );
  const lock = join(cacheRoot(env), "run.lock");
  try {
    if (pid && JSON.parse(readFileSync(lock, "utf8")).pid === pid) {
      rmSync(lock, { force: true });
      log(`removed the lock the cell (pid ${pid}) left behind`);
    }
  } catch {
    // no lock, or another run's
  }
}

function environment() {
  let commit = null;
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: PRODUCT,
      encoding: "utf8",
    }).trim();
  } catch {
    // not a checkout
  }
  return {
    commit,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
  };
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

export async function main(
  argv,
  {
    log = (line) => console.log(`[matrix] ${line}`),
    run = runProcess,
    root = PRODUCT,
    graceMs = 20_000,
    handleSignals = true,
    // The clock the time budget reads, so a test can spend the budget without depending on how fast the runner is.
    now = Date.now,
  } = {},
) {
  const opts = parseArgs(argv);
  if (opts.realWorld) return realWorldMain(opts, { log, root, handleSignals });
  let plan;
  let budgets;
  let fixtures;
  try {
    budgets = loadBudgets(join(root, "scripts", "compat", "budgets.json"));
    fixtures = findFixtures(root);
    const changedPaths = opts.changedFile
      ? readFileSync(opts.changedFile, "utf8").split("\n")
      : null;
    plan = planMatrix({
      fixtures,
      budgets,
      only: opts.fixtures,
      changedPaths,
      browsers: opts.browsers,
      root,
    });
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (!opts.checks) plan = { ...plan, checks: [], full: false };
  if (opts.listBrowsers) {
    process.stdout.write(
      `${[...new Set(plan.cells.map((c) => c.browser))]
        .filter((b) => b !== DEFAULT_BROWSER)
        .sort()
        .join(" ")}\n`,
    );
    return 0;
  }
  if (opts.dryRun) {
    process.stdout.write(`${renderPlan(plan, budgets)}\n`);
    return 0;
  }
  if (
    plan.cells.length + plan.checks.length > 0 &&
    !existsSync(join(root, "packages", "cli", "dist", "index.js"))
  )
    throw new UsageError(
      "packages/cli/dist/index.js is not built: run `npm run build` in product/ first",
    );

  const outDir = resolve(
    opts.out ?? join(root, "scripts", "compat", ".results"),
  );
  const env = environment();
  const startedAt = new Date(now());
  const matrix = {
    schemaVersion: MATRIX_SCHEMA_VERSION,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    environment: env,
    full: plan.full,
    notes: plan.notes,
    plan: { cells: plan.cells, checks: plan.checks },
    ran: [],
    stopped: null,
  };
  mkdirSync(outDir, { recursive: true });
  const writeMatrix = () =>
    writeFileSync(
      join(outDir, "matrix.json"),
      `${JSON.stringify(matrix, null, 2)}\n`,
    );
  writeMatrix();
  for (const note of plan.notes) log(note);
  log(
    `${plan.cells.length} cell(s) and ${plan.checks.filter((c) => !c.skip).length} check(s), one at a time; results in ${outDir}`,
  );

  const labels = new Map(
    fixtures.map((f) => [f.name, f.manifest.labels ?? {}]),
  );
  const outOfTime = () =>
    opts.budgetMs != null && now() - startedAt.getTime() > opts.budgetMs;
  const limit = `${Math.round(opts.cellTimeoutMs / 1000)}s`;
  // Where each cell writes down the process groups it starts (lib/prepare.mjs registerGroup).
  const groupsDir = mkdtempSync(join(tmpdir(), "inspa-compat-groups-"));
  const cellEnv = { ...process.env, INSPA_COMPAT_GROUPS: groupsDir };
  const runCell = async (args, extraEnv = {}) => {
    const r = await run(args, {
      cwd: root,
      timeoutMs: opts.cellTimeoutMs,
      env: { ...cellEnv, ...extraEnv },
      graceMs: Math.min(graceMs, 10_000),
    });
    sweepAfterCell({ groupsDir, pid: r.pid, env: cellEnv, log });
    return r;
  };

  let stoppedBy = null;
  /** Kill everything at once, and take back the lock a killed cell held. Synchronous: it runs from `exit` too. */
  const killAll = () => {
    const pids = activePids();
    killActiveNow();
    for (const pid of pids) sweepAfterCell({ groupsDir, pid, env: cellEnv });
    killRegisteredGroups(groupsDir);
  };
  const onSignal = (sig) => {
    if (stoppedBy) {
      // A second signal: no more waiting for clean-ups.
      killAll();
      process.exit(128 + SIGNAL_NUMBERS[sig]);
    }
    stoppedBy = sig;
    log(`${sig}: stopping the running cell, then nothing more`);
    void stopActive({ graceMs });
  };
  const onExit = () => killAll();
  if (handleSignals) {
    for (const sig of Object.keys(SIGNAL_NUMBERS)) process.on(sig, onSignal);
    process.on("exit", onExit);
  }
  const stopNote = () => `stopped by ${stoppedBy}`;

  try {
    for (const cell of plan.cells) {
      if (stoppedBy) {
        matrix.stopped ??= `${stopNote()} before ${cell.id}`;
        break;
      }
      if (outOfTime()) {
        matrix.stopped = `the time budget of ${Math.round(opts.budgetMs / 60_000)} min ran out before ${cell.id}`;
        break;
      }
      const dir = join(outDir, cellDir(cell.fixture, cell.mode, cell.browser));
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      // The fixture's folder, not its name: run.mjs finds a name only under scripts/compat/test/fixtures/.
      const args = [
        join(root, "scripts", "compat", "run.mjs"),
        cell.path,
        "--mode",
        cell.mode,
        "--out",
        dir,
      ];
      if (cell.browser !== DEFAULT_BROWSER)
        args.push("--browser", cell.browser);
      const cellStart = new Date();
      const r = await runCell(args);
      writeFileSync(join(dir, "log.txt"), r.output);
      let result = readJson(join(dir, "result.json"));
      if (!result || r.timedOut || r.stopped) {
        const reason = r.stopped
          ? `the matrix was stopped (${stoppedBy}) while this cell ran`
          : r.timedOut
            ? `the run did not finish in ${limit} and was stopped`
            : r.code === 2
              ? `run.mjs refused the run: ${r.output.trim().split("\n").pop() ?? "usage error"}`
              : `run.mjs ${r.signal ? `was killed (${r.signal})` : `exited ${r.code}`} without a result`;
        result = crashResult(cell, {
          reason,
          startedAt: cellStart.toISOString(),
          durationMs: r.durationMs,
          log: r.output,
          labels: labels.get(cell.fixture),
          environment: env,
        });
        writeFileSync(
          join(dir, "result.json"),
          `${JSON.stringify(result, null, 2)}\n`,
        );
      }
      matrix.ran.push({
        id: cell.id,
        outcome: result.outcome,
        exitCode: r.code,
        durationMs: r.durationMs,
      });
      log(
        `${cell.id}: ${result.outcome} in ${(r.durationMs / 1000).toFixed(0)}s`,
      );
      if (stoppedBy && !matrix.stopped)
        matrix.stopped = `${stopNote()} during ${cell.id}`;
      writeMatrix();
    }

    for (const check of matrix.stopped ? [] : plan.checks) {
      if (stoppedBy) {
        matrix.stopped ??= `${stopNote()} before ${check.id}`;
        break;
      }
      if (outOfTime()) {
        matrix.stopped = `the time budget of ${Math.round(opts.budgetMs / 60_000)} min ran out before ${check.id}`;
        break;
      }
      const dir = join(outDir, "_checks", check.id.replace("/", "__"));
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const base = {
        id: check.id,
        kind: check.kind,
        fixtures: check.fixtures,
        run: check.run,
        required: check.required,
        startedAt: new Date().toISOString(),
        environment: env,
      };
      let record;
      if (check.skip)
        record = {
          ...base,
          ok: false,
          skipped: check.skip,
          exitCode: null,
          timedOut: false,
          durationMs: 0,
          tail: "",
        };
      else {
        // A check that writes files of its own (render-diff's screenshots) writes them next to its check.json.
        const r = await runCell(
          [join(root, check.run[0]), ...check.run.slice(1)],
          { INSPA_COMPAT_CHECK_DIR: dir },
        );
        writeFileSync(join(dir, "log.txt"), r.output);
        record = {
          ...base,
          ok: r.code === 0 && !r.timedOut && !r.stopped,
          skipped: null,
          exitCode: r.code,
          timedOut: r.timedOut,
          stopped: r.stopped,
          durationMs: r.durationMs,
          tail: r.output.slice(-3000),
        };
      }
      writeFileSync(
        join(dir, "check.json"),
        `${JSON.stringify(record, null, 2)}\n`,
      );
      matrix.ran.push({
        id: check.id,
        outcome: record.skipped ? "skipped" : record.ok ? "ok" : "failed",
        exitCode: record.exitCode,
        durationMs: record.durationMs,
      });
      log(
        `check ${check.id}: ${record.skipped ? `skipped (${record.skipped})` : record.ok ? "ok" : "FAILED"}${record.skipped ? "" : ` in ${(record.durationMs / 1000).toFixed(0)}s`}`,
      );
      if (stoppedBy && !matrix.stopped)
        matrix.stopped = `${stopNote()} during ${check.id}`;
      writeMatrix();
    }
  } finally {
    if (handleSignals) {
      for (const sig of Object.keys(SIGNAL_NUMBERS)) process.off(sig, onSignal);
      process.off("exit", onExit);
    }
    killRegisteredGroups(groupsDir);
    rmSync(groupsDir, { recursive: true, force: true });
  }

  if (matrix.stopped) log(matrix.stopped);
  matrix.finishedAt = new Date().toISOString();
  writeMatrix();
  log(
    `done in ${((now() - startedAt.getTime()) / 60_000).toFixed(1)} min: node scripts/compat/report.mjs ${outDir} --trend`,
  );
  return stoppedBy ? 128 + SIGNAL_NUMBERS[stoppedBy] : 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof UsageError ? err.message : err);
      process.exit(err instanceof UsageError ? 2 : 1);
    },
  );
}
