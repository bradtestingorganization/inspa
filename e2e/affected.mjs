#!/usr/bin/env node
// Affected-only CI (#526): which Playwright projects and unit tests a change needs.
//
//   node e2e/affected.mjs <changed files...>  print the selection as JSON (paths relative to product/ or
//                                             the repo root; files outside product/ are ignored)
//   node e2e/affected.mjs --projects         print the computed project -> globs map (for debugging)
//   node e2e/affected.mjs --ci-plan <file>   the pull request's e2e plan for ci.yml (`ciPlan`, #322) from a file
//                                             of changed paths, as key=value lines for $GITHUB_OUTPUT
//   node e2e/affected.mjs --perf-plan <file> whether ci.yml's `perf` job runs (`perfPlan`, #674), the same way
//   node e2e/affected.mjs --unit-plan <changed files...>  the unit plan as JSON (`unitPlan`, #674, for debugging)
//   node e2e/affected.mjs --vitest           ci.yml's `check` (and merge-check.yml): `npx vitest run` for only the
//                                             workspaces the change (HEAD^1..HEAD) touches and their dependents
//                                             (`unitPlan`, #674); INSPA_UNIT_ALL=1 or any planning error runs it all
//
// `--write` / `--check` are no-ops since #680: nothing is generated or committed any more.
//
// The hand-written map (`e2e/affected.json`) has:
//   always   projects that run on every PR that changes product/ (check-pass: a real `inspa` lands a fake-agent edit)
//   shared   globs that make every project run (main.tsx, helpers.ts, core, cli, the config, the lockfile ...)
//            Not this file or affected.json (#1135): no spec, helper or playwright.config.ts loads them, so the suite
//            can't break with them; they only choose what a PR runs, and their unit tests (affected.test.mjs, in
//            `UNIT_ALL`: the whole unit suite) are what check them. e2e/projects.mjs stays shared: playwright.config.ts
//            builds its projects from it.
// `SHARED_CARVE_OUTS` and `SHARED_UNIT_TESTS` (below, #1135) take some cli/core files out of `shared`.
//   unitAll  globs that make the whole unit suite run instead of `vitest related`
//   manual   project -> globs for what the name rule can't see (e.g. a spec that exercises a file whose name
//            doesn't match the project); a key may be a project glob (`editor-*`: every editor spec, #514)
// `loadMap` adds to `shared` the @inspa/kit sheets the editor's sources import (`editorKitSheets`, #514): they reach
// every spec's bundle through the @inspa/editor root.
// The project -> globs map is computed at selection time (#680), never stored: each project (one per
// e2e/*.spec.ts, from e2e/projects.mjs, the same list playwright.config.ts uses; #544) gets its spec, plus every
// non-test source file in packages/ui/src and apps/ whose kebab-cased name is the project name or starts with it
// (BoxModel.tsx -> box-model, LibraryPanel.tsx -> library).
// So adding a spec (or a matching source file) needs no edit to affected.json.
// Inspa Cloud and the website (with the docs) are outside product/ (cloud/), with their own specs and tests.
// See the testing docs (Affected-only CI).
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { specProjects } from "./projects.mjs";

const product = join(dirname(fileURLToPath(import.meta.url)), "..");
const mapPath = join(product, "e2e", "affected.json");

const DEFAULTS = {
  always: ["check-pass"],
  shared: [
    "packages/ui/src/main.tsx",
    "packages/ui/index.html",
    "packages/ui/vite.config.*",
    "packages/ui/package.json",
    "packages/core/**",
    "packages/cli/**",
    "packages/vite-plugin/**",
    "examples/ledgerly/**",
    "e2e/helpers.ts",
    "e2e/tsconfig.json",
    "e2e/projects.mjs",
    "playwright.config.ts",
    "package.json",
    "package-lock.json",
    "tsconfig.base.json",
  ],
  smoke: ["check-pass", "dev", "prod"],
  unitAll: [
    "packages/core/**",
    "packages/cli/**",
    "package.json",
    "package-lock.json",
    "vitest.config.ts",
    "**/vitest.config.*",
    "**/test-setup.*",
    "tsconfig.base.json",
  ],
  manual: {
    // Editor 2 is the only editor (#312), hosted by packages/ui: its sources run every editor spec.
    "editor-*": ["packages/editor/**", "packages/kit/**", "packages/ui/src/**"],
    "launcher-*": ["packages/ui/src/launcher/**", "packages/ui/launcher.html"],
    perf: ["packages/ui/**", "packages/vite-plugin/**", "e2e/perf-budgets.json"],
  },
  perfPaths: [
    "packages/**",
    "examples/**",
    "e2e/perf*",
    "scripts/**",
    "playwright.config.ts",
    "**/vite.config.*",
    "turbo.json",
    "package.json",
    "package-lock.json",
  ],
  perfIgnore: ["**/*.test.*", "**/__snapshots__/**", "**/*.md", "scripts/compat/**", "e2e/fixtures/**"],
};

/**
 * cli/core modules that are in `shared` (core/** and cli/** run every spec) but that only a few specs reach at run
 * time (#1135): project -> globs. A changed file here runs those projects plus `smoke` (check-pass, dev and prod boot a
 * real inspa, so a module that throws when the daemon loads it still fails the PR), not the whole suite. Any other
 * cli/core file in the same change still runs everything. Add a module only when grep shows every importer of it:
 *   cli/src/mcp       the daemon imports mcp/presence.ts (routes/mcp-status.ts, `/api/mcp/status`, which only
 *                     the Connections sheet calls: editor-sheets, editor-composer-core and data-gaps open it) and
 *                     mcp/coordination.ts, which is NOT carved out: scheduler-routes.ts builds a ScopeCoordinator on
 *                     every daemon start (#1273), and V8 coverage of check-pass shows it run (e2e/core-map.mjs);
 *                     mcp/server.ts loads only for `inspa mcp` (a dynamic import in index.ts), which no spec starts:
 *                     e2e runs the fake agent, which uses no MCP server.
 *   (core figma-*     carved out to flow-options until #1830: dropped, because the measured map shows every mapped
 *                     daemon runs figma-import.ts's top-level table and loads figma-tokens.ts, so a change that breaks
 *                     either at load breaks every spec that starts inspa. Both now go through the map like any source.)
 * The agent, edit, session, router (command-check), launcher and handoff modules stay shared: most specs reach them.
 * `SHARED_UNIT_TESTS` are cli/core's unit tests and snapshots: vitest runs them (core and cli still run the whole unit
 * suite), no spec loads them, so on their own they select only the always-run projects.
 * perf is unchanged: a carved-out file still runs it, as every cli/core file did before (`perfPlan`).
 */
// Listed one by one, not mcp/**: coordination.ts runs in every daemon (above), and a new mcp file runs everything
// until someone checks who reaches it.
const MCP_DAEMON = [
  "packages/cli/src/mcp/coordination-tools.ts",
  "packages/cli/src/mcp/locks.ts",
  "packages/cli/src/mcp/presence.ts",
  "packages/cli/src/mcp/protocol-tool.ts",
  "packages/cli/src/mcp/quote.ts",
  "packages/cli/src/mcp/server.ts",
  "packages/cli/src/mcp/types.ts",
  "packages/cli/src/mcp/tools/**",
  "packages/cli/src/routes/mcp-status.ts",
];
export const SHARED_CARVE_OUTS = {
  "editor-sheets": MCP_DAEMON,
  "editor-composer-core": MCP_DAEMON,
  "data-gaps": MCP_DAEMON,
};
export const SHARED_UNIT_TESTS = [
  "packages/cli/**/*.test.*",
  "packages/core/**/*.test.*",
  "packages/cli/**/__snapshots__/**",
  "packages/core/**/__snapshots__/**",
];

/**
 * The measured cli/core map (#1679): e2e/core-map.json, built by .github/workflows/core-map.yml (e2e/core-map.mjs says
 * how and what its sets mean). `select` uses it for a changed cli/core source that is in `shared` and not carved out
 * above, following the "Rules for whoever wires this into select" in e2e/core-map.mjs:
 *   - `loaded` counts as reached (a barrel or a constant table loads without running and still changes what a spec sees);
 *   - a file in no project's `loaded` set (a new file, or one no mapped project loads) still runs the full suite;
 *   - a project that is not mapped (`unmapped`, `lost`, `red`, or a spec added after the map was built) reaches every
 *     cli/core file, so it runs whenever the map places a file;
 *   - `smoke` always runs next to a placed file (it boots a real inspa);
 *   - a map older than CORE_MAP_MAX_AGE_DAYS (by its `generated` time), or one that is missing or unreadable, places
 *     nothing: every cli/core file runs the full suite again, as before #1679. core-map.yml refreshes it weekly.
 * perf is unchanged: a placed file still runs it (`perfPlan`; perf is not in the map, CI_SKIP).
 * The map can miss a project that reaches an existing file through an import added after the map was built: the weekly
 * refresh and main-e2e.yml (every spec every 2 hours) catch those.
 */
export const CORE_MAP_PATH = join(product, "e2e", "core-map.json");
export const CORE_MAP_MAX_AGE_DAYS = 14;
const CORE_SOURCE = /^packages\/(?:cli|core)\/src\/.+\.tsx?$/;

/**
 * e2e/core-map.json (or the file INSPA_CORE_MAP names: affected.test.mjs points it at nothing, so its tests of the
 * hand-written rules don't depend on the committed map), or null when it is missing or unreadable (then `select`
 * places no cli/core file).
 */
export function loadCoreMap(path = process.env.INSPA_CORE_MAP || CORE_MAP_PATH) {
  try {
    const map = JSON.parse(readFileSync(path, "utf8"));
    return map && typeof map === "object" && map.projects && typeof map.projects === "object" ? map : null;
  } catch {
    return null;
  }
}

/**
 * The projects (of `names`) a changed cli/core source reaches by the measured map, or null when the map can't place
 * it (not a cli/core source, a test, no map, a stale map, or a file in no project's `loaded` set): the caller then
 * runs the full suite. Projects the map does not hold as mapped reach every file and are always in the result.
 */
export function coreMapReach(file, coreMap, names, now = Date.now()) {
  if (!coreMap?.projects || !CORE_SOURCE.test(file) || isTest(file)) return null;
  const generated = Date.parse(coreMap.generated ?? "");
  if (!(now - generated <= CORE_MAP_MAX_AGE_DAYS * 86_400_000)) return null;
  const notMapped = new Set([...(coreMap.unmapped ?? []), ...(coreMap.red ?? []), ...Object.keys(coreMap.lost ?? {})]);
  const mapped = (p) => Object.hasOwn(coreMap.projects, p) && !notMapped.has(p) && Array.isArray(coreMap.projects[p]?.loaded);
  const loadedBy = names.filter((p) => mapped(p) && coreMap.projects[p].loaded.includes(file));
  if (!loadedBy.length) return null;
  return names.filter((p) => !mapped(p) || loadedBy.includes(p));
}

/** "BoxModel" -> "box-model", "a11yModel" -> "a11y-model", "swap-api" -> "swap-api". */
export function kebab(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[_.\s]+/g, "-")
    .toLowerCase();
}

/** A tiny glob: `**` any path (incl. none), `*` within one segment, `?` one char. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

const matches = (globs, file) => globs.some((g) => globToRegExp(g).test(file));

/**
 * Project names and spec files, in order, derived from the e2e/*.spec.ts files by e2e/projects.mjs (#544),
 * the same list playwright.config.ts uses. `files` (spec file names) is for tests.
 */
export function configProjects(files) {
  return specProjects(files).map(({ name, spec }) => ({ name, spec }));
}

function walk(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "dist" || e.startsWith(".")) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, files);
    else files.push(relative(product, p).split(sep).join("/"));
  }
  return files;
}

const isTest = (f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || f.includes("/__snapshots__/") || /\/test\//.test(f);

/** Source files a project's name points at (see the header). */
function sourcesFor(name, sources) {
  return sources.filter((f) => {
    const base = kebab(
      f
        .split("/")
        .pop()
        .replace(/\.[^.]+$/, ""),
    );
    return base === name || base.startsWith(`${name}-`);
  });
}

/** Non-test sources the name rule looks at, product-relative and sorted. */
export function sourceFiles() {
  return [...walk(join(product, "packages", "ui", "src")), ...walk(join(product, "apps"))].filter((f) => /\.(tsx?|css)$/.test(f) && !isTest(f)).sort();
}

/** The computed project -> globs map (#680): each project's spec plus the sources its name points at. */
export function computeProjects(projects = configProjects(), sources = sourceFiles()) {
  const out = {};
  for (const p of projects) out[p.name] = [p.spec, ...sourcesFor(p.name, sources)];
  return out;
}

/** The hand-written parts of e2e/affected.json, with defaults for anything missing. */
export function loadHandWritten() {
  const raw = existsSync(mapPath) ? JSON.parse(readFileSync(mapPath, "utf8")) : {};
  return {
    always: raw.always ?? DEFAULTS.always,
    shared: raw.shared ?? DEFAULTS.shared,
    smoke: raw.smoke ?? DEFAULTS.smoke,
    unitAll: raw.unitAll ?? DEFAULTS.unitAll,
    manual: raw.manual ?? DEFAULTS.manual,
    perfPaths: raw.perfPaths ?? DEFAULTS.perfPaths,
    perfIgnore: raw.perfIgnore ?? DEFAULTS.perfIgnore,
  };
}

const CONFIG_JSON = /(^|\/)(package|tsconfig)\.json$/;
/** A workspace's own package.json / tsconfig.json (packages/*, apps/*, examples/*, e2e). */
const WORKSPACE_CONFIG = /^(?:(?:packages|apps|examples)\/[^/]+\/|e2e\/)(?:package|tsconfig)\.json$/;
const isUnitTest = (f) => /\.test\.[cm]?[jt]sx?$/.test(f);

/** The unit test files under a workspace directory (product-relative, sorted). */
export function workspaceTests(dir) {
  return walk(join(product, dir)).filter(isUnitTest).sort();
}

const KIT_IMPORT = [
  // `import "@inspa/kit/x.css"`, `import a from ...`, a multi-line `import {...} from ...`, `export ... from ...`
  // at the start of a line (a comment that names a sheet is not an import).
  /^\s*(?:import|export)\b[^;'"`]*?["']@inspa\/kit\/([\w.-]+\.css)["']/gm,
  // CSS `@import "@inspa/kit/x.css"` / `@import url("...")`.
  /^\s*@import\s+(?:url\(\s*)?["']@inspa\/kit\/([\w.-]+\.css)["']/gm,
];
/** A kit sheet's own `@import "./y.css"` or `@import "@inspa/kit/y.css"`. */
const KIT_SHEET_IMPORT = /^\s*@import\s+(?:url\(\s*)?["'](?:\.\/|@inspa\/kit\/)([\w.-]+\.css)["']/gm;

/**
 * The @inspa/kit sheets that reach every spec through the @inspa/editor root (#514): packages/ui imports it
 * (editor2/EditorHost.tsx), so every kit sheet a non-test editor source imports, and each sheet
 * those @import in turn, lands in packages/ui's built CSS that every spec loads. Derived at
 * selection time by scanning the editor's sources, so a new import needs no edit to affected.json. Product-relative,
 * sorted. `editorSrc` and `kitDir` are for tests.
 */
export function editorKitSheets(editorSrc = join(product, "packages", "editor", "src"), kitDir = join(product, "packages", "kit")) {
  const found = new Set();
  const scan = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "dist" && !e.name.startsWith(".")) scan(p);
      } else if (/\.(tsx?|css)$/.test(e.name) && !isTest(relative(product, p).split(sep).join("/")) && !isTest(e.name)) {
        const text = readFileSync(p, "utf8");
        for (const re of KIT_IMPORT) for (const m of text.matchAll(re)) found.add(m[1]);
      }
    }
  };
  scan(editorSrc);
  const queue = [...found];
  while (queue.length) {
    const sheet = join(kitDir, queue.pop());
    if (!existsSync(sheet)) continue;
    for (const m of readFileSync(sheet, "utf8").matchAll(KIT_SHEET_IMPORT)) {
      if (!found.has(m[1])) {
        found.add(m[1]);
        queue.push(m[1]);
      }
    }
  }
  return [...found].map((s) => `packages/kit/${s}`).sort();
}

/**
 * The full map `select` uses: the hand-written parts of affected.json plus the computed `projects`, with the kit
 * sheets the editor imports (`editorKitSheets`) added to `shared`.
 */
export function loadMap() {
  const hand = loadHandWritten();
  const kit = editorKitSheets().filter((s) => !hand.shared.includes(s));
  return { ...hand, shared: [...hand.shared, ...kit], projects: computeProjects(), coreMap: loadCoreMap() };
}

/**
 * What a change needs. `files` are paths relative to product/ (a leading `product/` is stripped,
 * other repo paths are dropped). Returns
 *   { all, total, projects, reasons: {project: [files]}, because: [files that forced all],
 *     unmapped: [source files only the always-run projects cover], unitAll, unitFiles, productFiles }
 */
export function select(files, map = loadMap(), carveOuts = SHARED_CARVE_OUTS, now = Date.now()) {
  const names = Object.keys(map.projects);
  const productFiles = [];
  for (const raw of files) {
    const f = raw.trim().replace(/\\/g, "/");
    if (!f) continue;
    if (f.startsWith("product/")) productFiles.push(f.slice("product/".length));
    else if (!/^(tools|\.github|\.claude)\//.test(f) && !/^[A-Z_]+.md$/.test(f)) productFiles.push(f); // product-relative
  }
  // SHARED_CARVE_OUTS and SHARED_UNIT_TESTS (#1135): cli/core files that only some specs reach, selected below.
  const carved = [...Object.values(carveOuts).flat(), ...SHARED_UNIT_TESTS];
  const excepted = productFiles.filter((f) => matches(map.shared, f) && matches(carved, f));
  // The measured map (#1679): a shared cli/core source it places runs the projects that loaded it, not everything.
  const reach = new Map();
  for (const f of productFiles) {
    if (!matches(map.shared, f) || excepted.includes(f)) continue;
    const r = coreMapReach(f, map.coreMap, names, now);
    if (r) reach.set(f, r);
  }
  const because = productFiles.filter((f) => matches(map.shared, f) && !excepted.includes(f) && !reach.has(f));
  // A package.json / tsconfig.json is imported by no test, so `vitest related` can't see it (#872). At a workspace
  // root it runs that workspace's own tests; anywhere else (a fixture, a new nesting) it still runs the whole suite.
  // Root package.json, the lockfile and tsconfig.base.json are in `unitAll` (they serve every workspace).
  const configs = productFiles.filter((f) => CONFIG_JSON.test(f) && !matches(map.unitAll, f));
  const unitAll = productFiles.some((f) => matches(map.unitAll, f)) || configs.some((f) => !WORKSPACE_CONFIG.test(f));
  const unitFiles = productFiles.filter(
    (f) => /\.(m?[jt]sx?|css|json)$/.test(f) && !CONFIG_JSON.test(f) && !f.startsWith("e2e/") && existsSync(join(product, f)),
  );
  for (const f of configs) for (const t of workspaceTests(dirname(f))) if (!unitFiles.includes(t)) unitFiles.push(t);
  const base = { total: names.length, unitAll, unitFiles, productFiles, carved: [...excepted, ...reach.keys()], measured: [...reach.keys()] };
  if (because.length) {
    return { ...base, all: true, projects: names, reasons: {}, because, unmapped: [] };
  }
  const reasons = {};
  const add = (p, f) => {
    if (!names.includes(p)) return;
    reasons[p] ??= [];
    if (f && !reasons[p].includes(f)) reasons[p].push(f);
  };
  if (productFiles.length) for (const p of map.always) add(p);
  // A carved-out source still loads with the daemon (the daemon imports mcp/presence.ts): smoke boots a real inspa.
  // No reason file, so a carved-out file whose project is gone from the map stays `unmapped` and runs everything.
  if (excepted.some((f) => !matches(SHARED_UNIT_TESTS, f))) for (const p of map.smoke ?? DEFAULTS.smoke) add(p);
  for (const f of excepted) for (const [p, globs] of Object.entries(carveOuts)) if (matches(globs, f)) add(p, f);
  if (reach.size) for (const p of map.smoke ?? DEFAULTS.smoke) add(p);
  for (const [f, projects] of reach) for (const p of projects) add(p, f);
  for (const f of productFiles) {
    for (const [p, globs] of Object.entries(map.projects)) if (matches(globs, f)) add(p, f);
    // A `manual` key may be a project glob (`editor-*`, #514): it names every project it matches, so a new spec needs
    // no edit.
    for (const [key, globs] of Object.entries(map.manual ?? {})) {
      if (!matches(globs, f)) continue;
      if (/[*?]/.test(key)) for (const p of names.filter((n) => globToRegExp(key).test(n))) add(p, f);
      else add(key, f);
    }
  }
  const projects = names.filter((p) => p in reasons);
  // Source files no project claims: only the always-run projects cover them. Listed in the PR comment.
  const claimed = new Set(Object.values(reasons).flat());
  const unmapped = productFiles.filter((f) => !claimed.has(f) && !f.startsWith("e2e/") && !isTest(f) && /\.(tsx?|css)$/.test(f));
  return { ...base, all: false, projects, reasons, because: [], unmapped };
}

/** "e2e: 3 of 75 projects (affected by packages/ui/src/BoxModel.tsx)" for the PR comment. */
export function describe(sel) {
  if (sel.all) return `e2e: all ${sel.total} projects (shared file changed: ${sel.because.slice(0, 5).join(", ")}${sel.because.length > 5 ? ", ..." : ""})`;
  const files = [...new Set(Object.values(sel.reasons).flat())];
  const by = files.length ? `affected by ${files.slice(0, 5).join(", ")}${files.length > 5 ? ", ..." : ""}` : "always-run only";
  return `e2e: ${sel.projects.length} of ${sel.total} projects (${by})`;
}

/**
 * The e2e shards ci.yml runs on a pull request (`e2e (1)` .. `e2e (6)`; tools/board.py requires those the plan starts).
 * The whole suite runs on all of them. 6, not 4 (#1522 part 4): a shard's test step takes its spec seconds over its 2
 * workers, plus about 1 min of setup (run 49034051089: 53 s from checkout to the first test). e2e/durations.json plus
 * the mean for its unrecorded specs comes to about 5,300 test-s: 11 min of test step per shard on 4, 8.8 on 5 (about
 * 10 min with setup) and 7.3 on 6 (about 8.3 min), the only count under the 9 min target. Runner-minutes per full-suite
 * run grow by 2 setups (about 2 min of about 48); the runners stay busy for the same test-seconds.
 */
export const CI_SHARDS = 6;
/**
 * Selected projects per shard before the plan adds a shard (#1135). Each working shard costs about 1.5 min of setup
 * and a runner from the shared pool, and queue wait grows once the pool is busy. 20 keeps a selective shard under the
 * ~25 projects a full-suite shard already carries (101 specs on 4), so it stays inside the full run's slowest green
 * shard (8 min) and its 15 min timeout; the half-the-suite rule caps a selective plan at 3 shards. Editor PRs
 * (33-34 projects) take 2 shards, not 3: green 3-shard editor runs spent 15-18 runner-min, max shard 5.5-7 min,
 * while their perf job took 6.4-8.4 min, so the second shard ends near perf (1-10 Dec, 12 runs).
 */
export const CI_PER_SHARD = 20;
/**
 * Projects the e2e shards never run: `perf` has its own job in ci.yml (INSPA_E2E_SKIP_PERF ignores its spec), and
 * `draw-perf` its own workflow, draw-perf.yml (#1348; without INSPA_DRAW_PERF=1 its spec skips itself).
 */
export const CI_SKIP = ["perf", "draw-perf"];

/**
 * The .github/ paths a pull request's e2e shards and perf job run (#1135): ci.yml itself and what its steps call
 * (.github/scripts/, any local .github/actions/). A change there can break any shard, so it runs everything. Every
 * other workflow (main-e2e.yml, merge-check.yml, release.yml, compat*.yml, ...) runs on its own trigger and nothing
 * in a PR's shards or perf job reads it, so it selects no e2e project and no perf run: like tools/, `select` drops
 * it. Before this, a release.yml-only PR ran the whole suite on 4 shards plus perf (about 45 runner-minutes) while
 * the 20 hosted runners were full. check's vitest still runs the whole suite for any .github/ change (unitPlan):
 * scripts/ tests read the workflow files.
 */
export const CI_PR_PATHS = [".github/workflows/ci.yml", ".github/scripts/**", ".github/actions/**"];
const ciPrChanged = (changed) => changed.filter((f) => matches(CI_PR_PATHS, f));

/**
 * The pull request's e2e plan for .github/workflows/ci.yml (#322): which projects its e2e shards run, and on how
 * many of the CI_SHARDS. `files` are the PR's changed paths (`git diff --no-renames --name-only` of the merge commit, so a
 * rename lists its old and its new path). Returns { all, shards, projects, summary }:
 *   all       run the whole suite (no --project), on all CI_SHARDS shards. When a CI_PR_PATHS file changed (ci.yml or
 *             what it calls), a shared file changed, a changed source file maps to no project (`unmapped`: only the always-run loop
 *             would cover it, e.g. packages/overlay, packages/protocol), nothing was selected, or the
 *             selection is half the suite or more (one big project then beats 70 small ones, see oneProjectRun).
 *   shards    how many of the CI_SHARDS run tests: 1 per CI_PER_SHARD selected projects (under half the suite, so
 *             at most 5); the others never start.
 *             0 when no product file changed (only tools/, .claude/, another .github/ workflow or a root *.md:
 *             `select` drops those, and no e2e spec can see them).
 *   projects  the selected project names, without CI_SKIP (`--project` arguments for the shards).
 * main still runs every spec every 2 hours (main-e2e.yml).
 */
export function ciPlan(files, map = loadMap()) {
  const changed = files.map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean);
  const total = Object.keys(map.projects).length;
  const list = (fs) => `${fs.slice(0, 5).join(", ")}${fs.length > 5 ? ", ..." : ""}`;
  const full = (why) => ({ all: true, shards: CI_SHARDS, projects: [], summary: `e2e: all ${total} projects on ${CI_SHARDS} shards (${why})` });
  const ci = ciPrChanged(changed);
  if (ci.length) return full(`CI changed: ${list(ci)}`);
  const sel = select(changed, map);
  if (sel.all) return full(`shared file changed: ${list(sel.because)}`);
  if (sel.unmapped.length) return full(`no project maps ${list(sel.unmapped)}`);
  if (!sel.productFiles.length) return { all: false, shards: 0, projects: [], summary: "e2e: none (no product file changed)" };
  const projects = sel.projects.filter((p) => !CI_SKIP.includes(p));
  if (!projects.length) return full("nothing mapped");
  if (projects.length * 2 >= total) return full(`${projects.length} of ${total} projects affected`);
  const shards = Math.min(CI_SHARDS, Math.ceil(projects.length / CI_PER_SHARD));
  return { all: false, shards, projects, summary: `${describe({ ...sel, projects })} on ${shards} of ${CI_SHARDS} shards` };
}

/** ciPlan as `key=value` lines for $GITHUB_OUTPUT; `projects` is `--project=<name>` arguments, one space apart. */
export function ciPlanOutput(plan) {
  const safe = plan.projects.filter((p) => /^[\w.-]+$/.test(p));
  if (safe.length !== plan.projects.length) throw new Error(`unexpected project name in ${plan.projects.join(" ")}`);
  return [
    `all=${plan.all}`,
    `shards=${plan.shards}`,
    `projects=${safe.map((p) => `--project=${p}`).join(" ")}`,
    `summary=${plan.summary.replace(/[\r\n]+/g, " ")}`,
  ].join("\n");
}

/** perf's spec, whose own imports (`perfSpecFiles`) are part of what perf measures (#1872). */
const PERF_SPEC = "e2e/perf.spec.ts";
const RELATIVE_IMPORT = /^\s*(?:import|export)\b[^;'"`]*?["'](\.{1,2}\/[^"']+)["']|\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/gm;

/**
 * Every file e2e/perf.spec.ts runs, by its relative imports, followed transitively (#1872): perf-fitness.ts, helpers.ts
 * and what helpers.ts re-exports (inspa-process.ts, clock.ts), fake-presence-room.ts, long-task-attribution.mjs, ...
 * Before #1872 perfPaths listed some of them by hand and missed the rest, so a PR that changed only
 * e2e/inspa-process.ts (how perf starts inspa) skipped perf. Product-relative paths, sorted; a missing spec gives [].
 */
export function perfSpecFiles(root = product, spec = PERF_SPEC) {
  const seen = new Set();
  const queue = [spec];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    const abs = join(root, file);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    seen.add(file);
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const m of readFileSync(abs, "utf8").matchAll(RELATIVE_IMPORT)) {
      const target = join(dirname(file), m[1] ?? m[2])
        .split(sep)
        .join("/");
      const found = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"]
        .map((ext) => target + ext)
        .find((c) => existsSync(join(root, c)) && statSync(join(root, c)).isFile());
      if (found) queue.push(found);
    }
  }
  return [...seen].sort();
}

/**
 * Whether ci.yml's `perf` job runs on a pull request (#674), from the same changed paths and map as `ciPlan`.
 * Returns { run, summary }. Files perf neither builds nor runs (`perfIgnore` in affected.json: unit tests, snapshots,
 * Markdown, scripts/compat, e2e/fixtures) are dropped first, wherever they are (#1872: a cli/core unit test alone ran
 * perf before, though no perf build or spec loads it; check still runs it). Of the rest, perf runs when a CI_PR_PATHS
 * file changed, a shared file changed, a changed source maps to no e2e project (`unmapped`), or a changed product file
 * is one perf measures (`perfPaths` in affected.json, the `perf` project's own globs, and every file perf.spec.ts
 * imports, `perfSpecFiles`). It skips only when no product file changed or none of them is one of those.
 */
export function perfPlan(files, map = loadMap(), specFiles = perfSpecFiles()) {
  const changed = files.map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean);
  const list = (fs) => `${fs.slice(0, 5).join(", ")}${fs.length > 5 ? ", ..." : ""}`;
  const run = (why) => ({ run: true, summary: `perf: run (${why})` });
  const ci = ciPrChanged(changed);
  if (ci.length) return run(`CI changed: ${list(ci)}`);
  const productFiles = select(changed, map).productFiles;
  if (!productFiles.length) return { run: false, summary: "perf skipped: no product file changed" };
  const ignore = map.perfIgnore ?? DEFAULTS.perfIgnore;
  const kept = productFiles.filter((f) => specFiles.includes(f) || !matches(ignore, f));
  if (!kept.length) return { run: false, summary: "perf skipped: no path it measures changed" };
  const sel = select(kept, map);
  // A carved-out cli/core source (SHARED_CARVE_OUTS) runs perf as every cli/core file did before #1135.
  if (sel.carved.length) return run(`shared file changed: ${list(sel.all ? sel.because : sel.carved)}`);
  if (sel.all) return run(`shared file changed: ${list(sel.because)}`);
  if (sel.unmapped.length) return run(`no project maps ${list(sel.unmapped)}`);
  const globs = [...(map.perfPaths ?? DEFAULTS.perfPaths), ...(map.manual?.perf ?? []), ...specFiles];
  const measured = sel.productFiles.filter((f) => matches(globs, f));
  if (measured.length) return run(`it measures ${list(measured)}`);
  return { run: false, summary: "perf skipped: no path it measures changed" };
}

/** perfPlan as `key=value` lines for $GITHUB_OUTPUT. */
export function perfPlanOutput(plan) {
  return [`run=${plan.run}`, `summary=${plan.summary.replace(/[\r\n]+/g, " ")}`].join("\n");
}

/** The roots whose subfolders are unit-test workspaces (a folder, with or without a package.json: apps/desktop). */
const UNIT_ROOTS = ["packages", "apps", "examples"];
/** Folders whose tests check runs on every product change: they scan the whole tree (board.py's TREE_SCRIPTS). */
export const UNIT_ALWAYS = ["e2e/", "scripts/"];
/**
 * Product paths that run the whole unit suite (#674): what every workspace's tests are built, configured or run
 * with, and the selector itself. Unlike affected.json's `unitAll`, core and cli are not here: they run their own
 * tests and their dependents' like any other workspace.
 */
export const UNIT_ALL = [
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "tsconfig.base.json",
  "turbo.json",
  "vitest.config.*",
  "**/vitest.config.*",
  "**/vitest.workspace.*",
  "**/vitest.setup.*",
  "**/test-setup.*",
  "**/setupTests.*",
  "**/test-secrets.*",
  "scripts/**",
  "e2e/affected.*",
  "e2e/projects.*",
];

/** The unit-test workspaces: every non-dot folder of packages/, apps/ and examples/ (product-relative, sorted). */
export function unitDirs(root = product) {
  const out = [];
  for (const r of UNIT_ROOTS) {
    const dir = join(root, r);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".")) out.push(`${r}/${e.name}`);
  }
  return out.sort();
}

function walkText(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name === "target" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkText(p, out);
    else if (/\.(m?[jt]sx?|cjs|json|css|html)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Source text without its block comments and its `//` line comments (not `://` in a URL). Rough on purpose. */
const uncomment = (text) => text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\w])\/\/.*$/gm, "$1");

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Module specifiers in source text: `from "x"`, `import "x"`, `import("x")`, `require("x")`, `vi.mock("x")`. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bvi\.mock\s*\(\s*|@import\s+(?:url\(\s*)?)["'`]([^"'`\n]+)["'`]/g;

/**
 * {workspace: { imports, reads }}, the workspaces it uses directly (#674). W *imports* V when W's package.json lists
 * V's package name, or a module specifier in W's code is V's package (`@inspa/<v>`, `@inspa/vite-plugin/overlay`
 * through vitest.config.ts's aliases) or a relative path that resolves into V (`../../core/src/x`). W *reads* V when
 * anything else in W's code names V's files: a relative path that resolves into V (`new URL("../../../cli/src/")`),
 * `packages/<v>`, `"..", "<v>"`, or V's package name in quotes (tests that read another package's sources or CSS as
 * text). Comments are dropped first ("see packages/ui" is not a use). Over-matching only runs more tests; a missed
 * edge would skip one, so the scan is wide on purpose.
 */
export function unitDeps(root = product, dirs = unitDirs(root)) {
  const names = {};
  const pkg = {};
  for (const d of dirs) {
    try {
      pkg[d] = JSON.parse(readFileSync(join(root, d, "package.json"), "utf8"));
      if (pkg[d].name) names[pkg[d].name] = d;
    } catch {
      pkg[d] = {};
    }
  }
  const byBase = Object.fromEntries(dirs.map((d) => [d.split("/").pop(), d]));
  const pkgOf = (spec) => {
    if (names[spec]) return names[spec];
    const scoped = spec.match(/^(@[\w.-]+\/[\w.-]+)/)?.[1];
    if (scoped && names[scoped]) return names[scoped];
    const inspa = spec.match(/^@inspa\/([\w.-]+)/)?.[1];
    if (inspa && byBase[inspa]) return byBase[inspa];
    const bare = spec.match(/^([\w.-]+)(?:\/|$)/)?.[1];
    return bare && names[bare] ? names[bare] : undefined;
  };
  const refs = Object.fromEntries(
    dirs.map((v) => {
      const base = escapeRe(v.split("/").pop());
      const name = pkg[v].name ? `|["']${escapeRe(pkg[v].name)}["'/]` : "";
      return [v, new RegExp(`(?:@inspa/${base}\\b|\\b${escapeRe(v)}\\b|["']\\.\\.["']\\s*,\\s*["']${base}["']${name})`)];
    }),
  );
  // e2e/ is a target too (not a workspace of its own: its tests always run): workspace tests read its fixtures, the
  // perf budgets and specs (packages/cli/test/edit-timing.integration.test.ts).
  const targets = [...dirs, "e2e"];
  refs.e2e = /\be2e\/[\w.-]/;
  const ownerOf = (abs) => {
    const rel = relative(root, abs).split(sep).join("/");
    return targets.find((d) => rel === d || rel.startsWith(`${d}/`));
  };
  const out = {};
  for (const w of dirs) {
    const m = pkg[w];
    const listed = Object.keys({ ...m.dependencies, ...m.devDependencies, ...m.peerDependencies, ...m.optionalDependencies });
    const imports = new Set(listed.map((n) => names[n]).filter((d) => d && d !== w));
    const reads = new Set();
    const texts = walkText(join(root, w))
      .filter((f) => !f.endsWith(`${sep}package.json`))
      .map((f) => [f, uncomment(readFileSync(f, "utf8"))]);
    texts.push([join(root, w, "package.json"), JSON.stringify(m.scripts ?? {})]);
    for (const [f, t] of texts) {
      for (const s of t.matchAll(SPECIFIER)) {
        const d = s[1].startsWith(".") ? ownerOf(join(dirname(f), s[1])) : pkgOf(s[1]);
        if (d && d !== w) imports.add(d);
      }
      for (const r of t.matchAll(/(?:\.\.\/)+[\w@.-]+/g)) {
        const d = ownerOf(join(dirname(f), r[0]));
        if (d && d !== w && !imports.has(d)) reads.add(d);
      }
      for (const v of targets) if (v !== w && !imports.has(v) && refs[v].test(t)) reads.add(v);
    }
    for (const d of imports) reads.delete(d);
    out[w] = { imports, reads };
  }
  return out;
}

/**
 * {workspace V: the workspaces whose tests a change to V can break} (#674), from `unitDeps`: the workspaces that read
 * V's files, then everything that imports V or one of those, transitively. A reader's importers are included too (a
 * reader's source may read V at run time, like the CLI serving the UI's files). It has an `e2e` key too: the
 * workspaces whose tests read e2e/ files (fixtures, the perf budgets).
 */
export function unitGraph(root = product, dirs = unitDirs(root)) {
  const deps = unitDeps(root, dirs);
  const out = {};
  for (const v of [...dirs, "e2e"]) {
    const seen = new Set();
    const todo = dirs.filter((w) => deps[w].imports.has(v) || deps[w].reads.has(v));
    while (todo.length) {
      const x = todo.pop();
      if (seen.has(x) || x === v) continue;
      seen.add(x);
      todo.push(...dirs.filter((w) => deps[w].imports.has(x)));
    }
    out[v] = [...seen].sort();
  }
  return out;
}

/**
 * Which unit tests check runs on a pull request (#674). `files` are the changed paths (as for ciPlan). Returns
 * { run, all, dirs, summary }:
 *   run false  no product file changed (only tools/, .claude/): no vitest (the board tool's own
 *              Python tests are a step of their own and always run).
 *   all        the whole suite: a .github/ file, a UNIT_ALL path, or a path in no workspace (root configs, docs/, README.md)
 *              changed, or the selection is every workspace.
 *   dirs       otherwise the workspaces touched, the ones that depend on them (unitGraph), and UNIT_ALWAYS, each
 *              with a trailing slash (vitest's file filters match substrings of the path).
 * main runs the whole suite every 2 hours (main-e2e.yml's `unit` job), the net for an edge the graph misses.
 */
export function unitPlan(files, { graph, dirs } = {}) {
  const changed = files.map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean);
  const list = (fs) => `${fs.slice(0, 5).join(", ")}${fs.length > 5 ? ", ..." : ""}`;
  const all = (why) => ({ run: true, all: true, dirs: [], summary: `vitest: the whole suite (${why})` });
  const ci = changed.filter((f) => f.startsWith(".github/"));
  if (ci.length) return all(`CI changed: ${list(ci)}`);
  // Only tools/ and .claude/ are outside the product's tests. Unlike `select`, a root *.md stays: a scripts/ test reads
  // README.md (scripts/compat-real-world-readme.test.mjs), so it runs the whole suite below.
  const productFiles = changed.map((f) => f.replace(/^product\//, "")).filter((f) => !/^(tools|\.claude)\//.test(f));
  if (!productFiles.length) return { run: false, all: false, dirs: [], summary: "vitest: none (no product file changed)" };
  const forced = productFiles.filter((f) => matches(UNIT_ALL, f));
  if (forced.length) return all(`it covers every workspace: ${list(forced)}`);
  dirs ??= unitDirs();
  const owner = (f) => (f.startsWith("e2e/") ? "e2e" : dirs.find((d) => f.startsWith(`${d}/`)));
  const outside = productFiles.filter((f) => !owner(f) && !UNIT_ALWAYS.some((d) => f.startsWith(d)));
  if (outside.length) return all(`in no workspace: ${list(outside)}`);
  graph ??= unitGraph(product, dirs);
  const touched = [...new Set(productFiles.map(owner).filter(Boolean))].sort();
  const picked = new Set(touched);
  for (const d of touched) for (const x of graph[d] ?? []) picked.add(x);
  if (dirs.every((d) => picked.has(d))) return all(`every workspace is affected by ${list(touched)}`);
  const selected = [...picked].filter((d) => d !== "e2e").sort();
  return {
    run: true,
    all: false,
    dirs: [...selected.map((d) => `${d}/`), ...UNIT_ALWAYS],
    summary: `vitest: ${[...selected, ...UNIT_ALWAYS.map((d) => d.slice(0, -1))].join(", ")} (changed: ${list(touched.length ? touched : ["scripts"])})`,
  };
}

/** check's vitest step: plan from `git diff HEAD^1 HEAD`, write the job summary, run vitest. Any planning error runs it all. */
function runVitest() {
  let plan;
  let changed = "";
  if (process.env.INSPA_UNIT_ALL === "1") plan = { run: true, all: true, dirs: [], summary: "vitest: the whole suite (INSPA_UNIT_ALL=1)" };
  else {
    try {
      changed = execFileSync("git", ["diff", "--no-renames", "--name-only", "HEAD^1", "HEAD"], { cwd: product, encoding: "utf8" });
      plan = unitPlan(changed.split("\n"));
    } catch (e) {
      plan = { run: true, all: true, dirs: [], summary: `vitest: the whole suite (the plan failed: ${String(e?.message ?? e).split("\n")[0]})` };
    }
  }
  console.log(plan.summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const paths = changed.trim()
      ? changed
          .trim()
          .split("\n")
          .map((l) => `    ${l}`)
          .join("\n")
      : "    (not read)";
    try {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### unit plan\n${plan.summary}\n\n<details><summary>changed paths</summary>\n\n${paths}\n</details>\n\n`,
      );
    } catch (e) {
      console.warn(`could not write the job summary: ${e?.message ?? e}`); // the plan is in the log above
    }
  }
  if (!plan.run) return 0;
  const args = ["vitest", "run", ...(plan.all ? [] : ["--passWithNoTests", ...plan.dirs])];
  console.log(`npx ${args.join(" ")}`);
  return spawnSync("npx", args, { cwd: product, stdio: "inherit" }).status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args[0] === "--ci-plan") {
    // node e2e/affected.mjs --ci-plan <file with one changed path per line>   (each of ci.yml's e2e shards, in its `plan e2e` step)
    console.log(ciPlanOutput(ciPlan(readFileSync(args[1], "utf8").split("\n"))));
  } else if (args[0] === "--perf-plan") {
    // node e2e/affected.mjs --perf-plan <file with one changed path per line>   (ci.yml's perf job, its `plan perf` step)
    console.log(perfPlanOutput(perfPlan(readFileSync(args[1], "utf8").split("\n"))));
  } else if (args[0] === "--unit-plan") {
    console.log(JSON.stringify(unitPlan(args.slice(1)), null, 2));
  } else if (args[0] === "--vitest") {
    process.exitCode = runVitest();
  } else if (args[0] === "--write" || args[0] === "--check") {
    console.log(
      `${args[0]} is a no-op since #680: the projects map is computed from the e2e/*.spec.ts files at selection time, nothing to regenerate or commit.`,
    );
  } else if (args[0] === "--projects") {
    console.log(JSON.stringify(computeProjects(), null, 2));
  } else {
    const sel = select(args);
    console.log(JSON.stringify({ ...sel, summary: describe(sel) }, null, 2));
  }
}
