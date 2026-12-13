#!/usr/bin/env node
// Pack-and-install proof (#1641): the packages in packages.mjs as npm would ship them, installed into a fresh
// project outside the repo with npm, pnpm and yarn, then measured by the compat harness.
//
//   node scripts/compat/from-tarballs.mjs                      build, pack, then npm, pnpm and yarn
//   node scripts/compat/from-tarballs.mjs --pm pnpm            one package manager (comma list allowed)
//   node scripts/compat/from-tarballs.mjs --no-build --keep    reuse dist/, keep the temp folder
//   node scripts/compat/from-tarballs.mjs --fixture vite-react19   another fixture (default vite-react19)
//
// For each package manager:
//   1. copy the fixture's sources (not its lockfile or node_modules) to <tmp>/<pm>, outside the repo,
//      with its plugin-mode config (`modes.plugin.files`: the vite.config that imports @inspa/vite-plugin);
//   2. add `inspa` and `@inspa/vite-plugin` as `file:` tarballs, and pin every package in PINNED (@inspa/core,
//      @inspa/protocol, @inspa/ui, the plugin and the CLI) to the tarballs too (npm `overrides`, pnpm-workspace.yaml
//      `overrides`, yarn `resolutions`), so nothing comes from the registry or a workspace link; install with that
//      package manager;
//   3. check the installed `inspa` is a real copy inside the project, at the packed version;
//   4. start the installed `inspa` (its own bin, not this repo's) with the fake agent, and run the
//      harness measurement: `inspa` starts, the Vite plugin loads (elements are selectable and located
//      exactly), and a direct text edit lands in the source file.
// Writes scripts/compat/.results/<fixture>/tarballs-<pm>/result.json and prints one table row per
// package manager. Exit code 0 when all pass. Needs network access for the fixture's own dependencies.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { PACKAGES, PINNED } from "./packages.mjs";
import { resolveMode, validateManifest } from "./lib/manifest.mjs";
import { measure, startInspa, stopInspa } from "./lib/measure.mjs";
import { acquireLock, cleanEnv, COPY_SKIP, FIXTURES, gitBaseline, PRODUCT } from "./lib/prepare.mjs";
import { renderTable, RESULT_SCHEMA_VERSION, verdict } from "./lib/result.mjs";

export const PMS = ["npm", "pnpm", "yarn"];

/** The package.json of the app for one package manager: the fixture's, plus the tarballs. */
export function tarballAppPackage(fixturePkg, tarballs, pm) {
  const spec = (name) => `file:${tarballs[name]}`;
  const pins = Object.fromEntries(PINNED.map((n) => [n, spec(n)]));
  const pkg = {
    ...fixturePkg,
    name: `inspa-tarballs-${pm}`,
    devDependencies: { ...fixturePkg.devDependencies, inspa: spec("inspa"), "@inspa/vite-plugin": spec("@inspa/vite-plugin") },
  };
  if (pm === "npm") pkg.overrides = pins;
  else if (pm === "yarn") pkg.resolutions = pins;
  // pnpm 10+ reads overrides from pnpm-workspace.yaml (pnpmWorkspaceYaml), not package.json.
  return pkg;
}

/** pnpm's settings file for the app: the same pins as npm's `overrides`. */
export function pnpmWorkspaceYaml(tarballs) {
  const pins = PINNED.map((n) => `  ${JSON.stringify(n)}: ${JSON.stringify(`file:${tarballs[n]}`)}`);
  return `overrides:\n${pins.join("\n")}\n`;
}

/** The install command for a package manager, with no prompts and no lockfile from elsewhere. */
export function installCommand(pm) {
  if (pm === "npm") return ["npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"]];
  if (pm === "pnpm") return ["pnpm", ["install", "--no-frozen-lockfile", "--reporter=append-only"]];
  return ["yarn", ["install", "--non-interactive", "--no-progress"]];
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status}):\n${(r.stderr || r.stdout || "").slice(-3000)}`);
  return r.stdout;
}

function parseArgs(argv) {
  const opts = { pms: PMS, fixture: "vite-react19", build: true, keep: false, timeoutMs: 180_000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pm") opts.pms = String(argv[++i]).split(",").filter(Boolean);
    else if (a === "--fixture") opts.fixture = argv[++i];
    else if (a === "--no-build") opts.build = false;
    else if (a === "--keep") opts.keep = true;
    else throw new Error(`unknown option ${a}`);
  }
  for (const pm of opts.pms) if (!PMS.includes(pm)) throw new Error(`--pm takes ${PMS.join(", ")} (got ${pm})`);
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  const fixtureDir = join(FIXTURES, opts.fixture);
  const manifest = JSON.parse(readFileSync(join(fixtureDir, "compat.json"), "utf8"));
  const problems = validateManifest(manifest);
  if (problems.length) throw new Error(`compat.json: ${problems.join("; ")}`);
  const modeSpec = resolveMode(manifest, "plugin");
  const log = (m) => console.log(`[from-tarballs] ${m}`);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "inspa-tarballs-"));
  const results = [];
  const releaseLock = await acquireLock({ log });
  try {
    if (opts.build) {
      log(`building ${PACKAGES.length} packages`);
      run("npm", ["run", "build", ...PACKAGES.flatMap((p) => ["-w", p.name])], { cwd: PRODUCT, stdio: "inherit" });
    }
    const tarDir = join(root, "tarballs");
    mkdirSync(tarDir);
    const tarballs = {};
    let version = null;
    for (const p of PACKAGES) {
      const [info] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", tarDir], { cwd: join(PRODUCT, p.dir) }));
      tarballs[p.name] = join(tarDir, info.filename);
      version = info.version;
    }
    log(`packed ${Object.keys(tarballs).length} packages at ${version} into ${tarDir}`);

    for (const pm of opts.pms) {
      const app = join(root, pm);
      const started0 = Date.now();
      let measured = {
        error: null,
        sources: { total: 0, exact: 0, lineOnly: 0, skipped: 0, accuracy: null, entries: [] },
        edit: { attempted: false, success: false },
      };
      let installMs = null;
      let readyMs = null;
      let inspaLog = "";
      try {
        cpSync(fixtureDir, app, {
          recursive: true,
          filter: (src) => !COPY_SKIP.has(src.split(sep).pop()) && !/(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|compat\.json)$/.test(src),
        });
        for (const [to, from] of Object.entries(modeSpec.files)) cpSync(join(app, from), join(app, to));
        const fixturePkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
        writeFileSync(join(app, "package.json"), `${JSON.stringify(tarballAppPackage(fixturePkg, tarballs, pm), null, 2)}\n`);
        if (pm === "pnpm") writeFileSync(join(app, "pnpm-workspace.yaml"), pnpmWorkspaceYaml(tarballs));
        const [cmd, args] = installCommand(pm);
        const t = Date.now();
        log(`${pm}: ${cmd} ${args.join(" ")} in ${app}`);
        run(cmd, args, { cwd: app, env: cleanEnv({ COREPACK_ENABLE_STRICT: "0", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" }) });
        installMs = Date.now() - t;
        const installed = realpathSync(join(app, "node_modules", "inspa"));
        if (!installed.startsWith(app + sep)) throw new Error(`${pm}: inspa resolves to ${installed}, outside the project`);
        const got = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).version;
        if (got !== version) throw new Error(`${pm}: installed inspa ${got}, packed ${version}`);
        if (existsSync(join(installed, "src"))) throw new Error(`${pm}: the installed inspa has src/`);
        gitBaseline(app);
        const bin = join(app, "node_modules", "inspa", "bin", "inspa.js");
        let started;
        try {
          started = await startInspa(app, { bin, timeoutMs: opts.timeoutMs });
        } catch (err) {
          await stopInspa(err.child);
          throw err;
        }
        try {
          readyMs = started.readyMs;
          log(`${pm}: inspa ${version} is up after ${(readyMs / 1000).toFixed(1)}s`);
          measured = await measure({ url: started.url, t0: started.t0, manifest, workDir: app, timeoutMs: opts.timeoutMs, log: (m) => log(`${pm}: ${m}`) });
          inspaLog = started.log();
        } finally {
          await stopInspa(started.child);
        }
      } catch (err) {
        measured.error = String(err.message ?? err);
      }
      const v = verdict(measured, "pass");
      const result = {
        schemaVersion: RESULT_SCHEMA_VERSION,
        fixture: manifest.name,
        path: relative(PRODUCT, fixtureDir).split(sep).join("/"),
        labels: { ...(manifest.labels ?? {}), packageManager: pm, install: "tarballs" },
        mode: `tarballs-${pm}`,
        via: "plugin",
        expected: "pass",
        outcome: v.outcome,
        ok: v.ok,
        reasons: v.reasons,
        durationMs: Date.now() - started0,
        timings: {
          install: `tarballs (${pm})`,
          installMs,
          installCached: false,
          serverReadyMs: readyMs,
          firstSelectableMs: measured.firstSelectableMs ?? null,
          resolutionMs: measured.resolutionMs ?? null,
        },
        sources: measured.sources,
        edit: measured.edit,
        version,
        error: measured.error,
        ...(v.passed ? {} : { log: inspaLog.slice(-4000) }),
      };
      const out = join(PRODUCT, "scripts", "compat", ".results", manifest.name, `tarballs-${pm}`);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
      results.push(result);
      if (measured.error) log(`${pm}: ${measured.error.split("\n")[0]}`);
    }
  } finally {
    releaseLock();
    if (opts.keep) log(`kept ${root}`);
    else rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  console.log(`\n${renderTable(results)}`);
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length ? `[from-tarballs] FAILED: ${bad.map((r) => r.mode).join(", ")}` : `[from-tarballs] OK: ${results.map((r) => r.mode).join(", ")}`);
  return bad.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`[from-tarballs] ${err.message}`);
      process.exit(2);
    },
  );
}
