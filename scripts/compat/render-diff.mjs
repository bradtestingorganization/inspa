#!/usr/bin/env node
// The render-diff check of the compat matrix (#225, master doc P0-5: "the compat matrix tracks
// WebKit-only differences"): does a fixture's page look the same in WebKit as in Chromium?
//
//   node scripts/compat/render-diff.mjs <fixture> [--out <dir>] [--tolerance <share>] [--timeout <s>]
//
// It prepares the fixture as run.mjs does in zero-config mode, starts the built `inspa` with the fake
// agent, finds the app's URL through the proxy (the editor's app frame), and opens each screen there
// in Chromium and in WebKit at 1280x800, with reduced motion, animations stopped and fonts loaded.
// Each pair of screenshots is compared (lib/render-diff.mjs); over the tolerance the screen is a
// WebKit-only difference. The screens are the manifest's `screens`, else its `route` (else the app's
// start page): lib/manifest.mjs screensOf.
//
// It writes to --out (default: the folder matrix.mjs gives a check, INSPA_COMPAT_CHECK_DIR, else
// scripts/compat/.results/<fixture>/render-diff/):
//   render-diff.json                       per screen: the ratio, over or not, and the PNGs' paths
//   <screen>.chromium.png, <screen>.webkit.png, <screen>.diff.png
// report.mjs lists the screens over the tolerance as WebKit-only differences.
//
// Exit code: 0 when every screen was shot in both browsers, whatever they differ by (the report
// counts the differences), 1 when a screen could not be shot (the others still are), 2 for a usage or manifest error.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RENDER_DIFF_BROWSER } from "./lib/matrix.mjs";
import { resolveMode, screensOf } from "./lib/manifest.mjs";
import { CLI_BIN, launchHelp, loadPlaywright, startInspa, stopInspa } from "./lib/measure.mjs";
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
import { DEFAULT_TOLERANCE, percent, renderDiff } from "./lib/render-diff.mjs";
import { loadManifest, UsageError } from "./run.mjs";

export { screensOf };

export const RENDER_DIFF_SCHEMA_VERSION = 1;
export const VIEWPORT = { width: 1280, height: 800 };
const BASE_BROWSER = "chromium";
const MODE = "zero-config";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv, env = process.env) {
  const opts = { fixture: null, out: env.INSPA_COMPAT_CHECK_DIR || null, tolerance: DEFAULT_TOLERANCE, timeoutMs: 180_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined) throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--out") opts.out = value();
    else if (arg === "--tolerance") {
      const t = Number(value());
      if (!(t >= 0 && t < 1)) throw new UsageError("--tolerance takes a share of pixels under 1, e.g. --tolerance 0.005 (0.5%)");
      opts.tolerance = t;
    } else if (arg === "--timeout") {
      const s = Number(value());
      if (!(s > 0)) throw new UsageError("--timeout takes seconds, e.g. --timeout 180");
      opts.timeoutMs = s * 1000;
    } else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else if (opts.fixture) throw new UsageError(`one fixture per run (got "${opts.fixture}" and "${arg}")`);
    else opts.fixture = arg;
  }
  if (!opts.fixture) throw new UsageError("usage: node scripts/compat/render-diff.mjs <fixture> [--out <dir>] [--tolerance <share>] [--timeout <s>]");
  return opts;
}

/** The app's own URL through the proxy: what the editor's app frame shows once it has loaded. */
async function proxiedAppUrl(playwright, inspaUrl, timeoutMs) {
  const browser = await playwright[BASE_BROWSER].launch();
  try {
    const page = await browser.newPage();
    await page.goto(new URL("/?view=editor", inspaUrl).toString(), { waitUntil: "domcontentloaded", timeout: timeoutMs });
    const deadline = Date.now() + timeoutMs;
    for (; Date.now() < deadline; await sleep(200)) {
      // Any frame that shows the app: editor 2 (#1007) loads each screen in a frame of its own, live or for its snapshot.
      const frame = page.frames().find((f) => f !== page.mainFrame() && /^https?:/.test(f.url()));
      if (frame) {
        const href = await frame.evaluate(() => (document.readyState === "complete" ? window.location.href : "")).catch(() => "");
        if (href) return new URL(href).origin + new URL(href).pathname.replace(/\/[^/]*$/, "/");
      }
    }
    throw new Error(`the editor did not load the app in any of its frames in ${Math.round(timeoutMs / 1000)}s`);
  } finally {
    await browser.close().catch(() => {});
  }
}

/** One screenshot of `url` in `browserName`, steady: reduced motion, animations stopped, fonts loaded, no caret. */
async function shoot(playwright, browserName, url, timeoutMs) {
  let browser;
  try {
    browser = await playwright[browserName].launch();
  } catch (err) {
    throw new Error(launchHelp(browserName, err), { cause: err });
  }
  try {
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light" });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    return await page.screenshot({ animations: "disabled", caret: "hide", scale: "css", timeout: timeoutMs });
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function main(argv, { log = (line) => console.log(`[render-diff] ${line}`) } = {}) {
  const opts = parseArgs(argv);
  let fixtureDir;
  try {
    fixtureDir = resolveFixture(opts.fixture);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const { manifest } = loadManifest(fixtureDir);
  let modeSpec;
  try {
    modeSpec = resolveMode(manifest, MODE);
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (!existsSync(join(PRODUCT, "packages", "cli", "dist", "index.js")))
    throw new UsageError(`${relative(PRODUCT, CLI_BIN)} is not built: run \`npm run build\` first`);
  const outDir = resolve(opts.out ?? join(PRODUCT, "scripts", "compat", ".results", manifest.name, "render-diff"));
  mkdirSync(outDir, { recursive: true });
  const install = installKind(fixtureDir, manifest);
  const record = {
    schemaVersion: RENDER_DIFF_SCHEMA_VERSION,
    fixture: manifest.name,
    base: BASE_BROWSER,
    browser: RENDER_DIFF_BROWSER,
    viewport: VIEWPORT,
    tolerance: opts.tolerance,
    startedAt: new Date().toISOString(),
    screens: [],
    error: null,
  };

  const cleanup = [];
  const runCleanup = async () => {
    while (cleanup.length) await Promise.resolve(cleanup.pop()()).catch(() => {});
  };
  const onStop = () => void runCleanup().then(() => process.exit(130));
  const STOP_ON = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const sig of STOP_ON) process.on(sig, onStop);
  try {
    cleanup.push(await acquireLock({ log }));
    let prepared;
    if (install === "workspace") {
      prepared = prepareWorkspaceFixture(fixtureDir);
      cleanup.push(() => rmSync(prepared.workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));
    } else prepared = prepareLockfileFixture(fixtureDir, manifest.name, { log });
    applyMode(prepared.workDir, modeSpec);
    if (install === "lockfile") cleanup.push(() => unlinkMode(prepared.workDir, modeSpec));
    gitBaseline(prepared.workDir);
    let started;
    try {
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
    const playwright = loadPlaywright();
    const appUrl = await proxiedAppUrl(playwright, started.url, opts.timeoutMs);
    log(`${manifest.name}: the app through the proxy at ${appUrl}`);
    for (const screen of screensOf(manifest)) {
      // One screen that cannot be shot (a route that does not load in one engine) is written down and the next is shot.
      try {
        const url = new URL(screen.route.replace(/^\//, ""), appUrl).toString();
        const shots = {};
        for (const b of [BASE_BROWSER, RENDER_DIFF_BROWSER]) shots[b] = await shoot(playwright, b, url, opts.timeoutMs);
        const d = renderDiff(shots[BASE_BROWSER], shots[RENDER_DIFF_BROWSER], { tolerance: opts.tolerance });
        const files = {
          [BASE_BROWSER]: `${screen.name}.${BASE_BROWSER}.png`,
          [RENDER_DIFF_BROWSER]: `${screen.name}.${RENDER_DIFF_BROWSER}.png`,
          diff: `${screen.name}.diff.png`,
        };
        writeFileSync(join(outDir, files[BASE_BROWSER]), shots[BASE_BROWSER]);
        writeFileSync(join(outDir, files[RENDER_DIFF_BROWSER]), shots[RENDER_DIFF_BROWSER]);
        writeFileSync(join(outDir, files.diff), d.diff);
        record.screens.push({
          screen: screen.name,
          route: screen.route,
          ratio: d.ratio,
          differing: d.differing,
          total: d.total,
          sizeMatch: d.sizeMatch,
          over: d.over,
          files,
        });
        log(
          `${screen.name} (${screen.route}): ${percent(d.ratio)} of pixels differ${d.over ? `, over the ${percent(opts.tolerance)} tolerance: a WebKit-only difference` : ""}`,
        );
      } catch (err) {
        const error = String(err?.message ?? err);
        record.screens.push({ screen: screen.name, route: screen.route, over: false, error });
        log(`${screen.name} (${screen.route}): could not shoot it: ${error}`);
      }
    }
  } catch (err) {
    if (err instanceof UsageError) throw err;
    record.error = String(err.message ?? err);
    log(`could not shoot ${manifest.name}: ${record.error}`);
  } finally {
    await runCleanup();
    for (const sig of STOP_ON) process.off(sig, onStop);
  }
  record.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, "render-diff.json"), `${JSON.stringify(record, null, 2)}\n`);
  log(`result: ${join(outDir, "render-diff.json")}`);
  return record.error || record.screens.some((s) => s.error) ? 1 : 0;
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
