#!/usr/bin/env node
// Affected-only CI (#526): which Playwright projects and unit tests a change needs.
//
//   node e2e/affected.mjs <changed files...>  print the selection as JSON (paths relative to product/ or
//                                             the repo root; files outside product/ are ignored)
//   node e2e/affected.mjs --projects         print the computed project -> globs map (for debugging)
//   node e2e/affected.mjs --ci-plan <file>   the pull request's e2e plan for ci.yml (`ciPlan`, #322) from a file
//                                             of changed paths, as key=value lines for $GITHUB_OUTPUT
//
// `--write` / `--check` are no-ops since #680: nothing is generated or committed any more.
//
// The hand-written map (`e2e/affected.json`) has:
//   always   projects that run on every PR that changes product/ (the whole loop)
//   shared   globs that make every project run (App.tsx, helpers.ts, core, cli, the config, the lockfile ...)
//   unitAll  globs that make the whole unit suite run instead of `vitest related`
//   manual   project -> globs for what the name rule can't see (e.g. a spec that exercises a file whose name
//            doesn't match the project); a key may be a project glob (`editor-*`: every editor spec, #514)
// `loadMap` adds to `shared` the @inspa/kit sheets the editor's sources import (`editorKitSheets`, #514): they reach
// the classic shell through the @inspa/editor root.
// The project -> globs map is computed at selection time (#680), never stored: each project (one per
// e2e/*.spec.ts, from e2e/projects.mjs, the same list playwright.config.ts uses; #544) gets its spec, plus every
// non-test source file in packages/ui/src and apps/ whose kebab-cased name is the project name or starts with it
// (BoxModel.tsx -> box-model, LibraryPanel.tsx -> library).
// So adding a spec (or a matching source file) needs no edit to affected.json.
// Inspa Cloud and the website (with the docs) are outside product/ (cloud/), with their own specs and tests.
// See the testing docs (Affected-only CI).
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { specProjects } from "./projects.mjs";

const product = join(dirname(fileURLToPath(import.meta.url)), "..");
const mapPath = join(product, "e2e", "affected.json");

const DEFAULTS = {
  always: ["full-loop", "edit-loop"],
  shared: [
    "packages/ui/src/App.tsx",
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
    "e2e/affected.mjs",
    "e2e/affected.json",
    "e2e/projects.mjs",
    "playwright.config.ts",
    "package.json",
    "package-lock.json",
    "tsconfig.base.json",
  ],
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
    "box-model": ["packages/ui/src/boxSpacing.ts"],
    a11y: ["packages/ui/src/Accessibility.tsx"],
    // The UI's global CSS runs a fixed visual set, not everything (#867); see the testing docs (Affected-only CI).
    canvas: ["packages/ui/src/Workspace.tsx", "packages/ui/src/Home.tsx", "packages/ui/src/*.css"],
    theme: ["packages/ui/src/*.css"],
    "canvas-perf": ["packages/ui/src/*.css"],
    "startup-perf": ["e2e/startup-budget.json"],
    design: ["packages/ui/src/*.css"],
    present: ["packages/ui/src/*.css"],
    "command-palette": ["packages/ui/src/commands.ts"],
    "token-usage": ["packages/ui/src/TokensPanel.tsx"],
    "token-rename": ["packages/ui/src/TokensPanel.tsx"],
    "make-token": ["packages/ui/src/TokensPanel.tsx"],
    states: ["packages/ui/src/Inspector.tsx"],
    "aria-states": ["packages/ui/src/Inspector.tsx"],
    "inspector-handoff": ["packages/ui/src/Inspector.tsx", "packages/ui/src/HandoffCheck.tsx"],
    typography: ["packages/ui/src/Inspector.tsx", "packages/ui/src/FontLibrary.tsx"],
    appearance: ["packages/ui/src/Inspector.tsx"],
    "grid-controls": ["packages/ui/src/Inspector.tsx"],
    props: ["packages/ui/src/InstanceProps.tsx"],
    thread: ["packages/ui/src/History.tsx"],
    pages: ["packages/ui/src/History.tsx"],
    continue: ["packages/ui/src/Board.tsx", "packages/ui/src/VariantCompare.tsx", "packages/ui/src/VariantFullscreen.tsx"],
    "original-tile": ["packages/ui/src/Board.tsx"],
    "variant-retry": ["packages/ui/src/Board.tsx"],
    "variant-combine": ["packages/ui/src/Board.tsx", "packages/ui/src/CombineSheet.tsx", "packages/ui/src/combine.ts"],
    swap: ["packages/ui/src/components.ts"],
    "new-screen": ["packages/ui/src/PrototypeLink.tsx"],
    perf: ["packages/ui/**", "packages/vite-plugin/**", "e2e/perf-budgets.json"],
  },
};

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
    unitAll: raw.unitAll ?? DEFAULTS.unitAll,
    manual: raw.manual ?? DEFAULTS.manual,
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
 * The @inspa/kit sheets that reach the classic shell through the @inspa/editor root (#514): packages/ui imports it
 * (BlastRadiusStrip.tsx, editor2/EditorHost.tsx), so every kit sheet a non-test editor source imports, and each sheet
 * those @import in turn, lands in the classic shell's built CSS that every classic-shell spec loads. Derived at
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
  return { ...hand, shared: [...hand.shared, ...kit], projects: computeProjects() };
}

/**
 * What a change needs. `files` are paths relative to product/ (a leading `product/` is stripped,
 * other repo paths are dropped). Returns
 *   { all, total, projects, reasons: {project: [files]}, because: [files that forced all],
 *     unmapped: [source files only the always-run projects cover], unitAll, unitFiles, productFiles }
 */
export function select(files, map = loadMap()) {
  const names = Object.keys(map.projects);
  const productFiles = [];
  for (const raw of files) {
    const f = raw.trim().replace(/\\/g, "/");
    if (!f) continue;
    if (f.startsWith("product/")) productFiles.push(f.slice("product/".length));
    else if (!/^(tools|\.github|\.claude)\//.test(f) && !/^[A-Z_]+.md$/.test(f)) productFiles.push(f); // product-relative
  }
  const because = productFiles.filter((f) => matches(map.shared, f));
  // A package.json / tsconfig.json is imported by no test, so `vitest related` can't see it (#872). At a workspace
  // root it runs that workspace's own tests; anywhere else (a fixture, a new nesting) it still runs the whole suite.
  // Root package.json, the lockfile and tsconfig.base.json are in `unitAll` (they serve every workspace).
  const configs = productFiles.filter((f) => CONFIG_JSON.test(f) && !matches(map.unitAll, f));
  const unitAll = productFiles.some((f) => matches(map.unitAll, f)) || configs.some((f) => !WORKSPACE_CONFIG.test(f));
  const unitFiles = productFiles.filter(
    (f) => /\.(m?[jt]sx?|css|json)$/.test(f) && !CONFIG_JSON.test(f) && !f.startsWith("e2e/") && existsSync(join(product, f)),
  );
  for (const f of configs) for (const t of workspaceTests(dirname(f))) if (!unitFiles.includes(t)) unitFiles.push(t);
  const base = { total: names.length, unitAll, unitFiles, productFiles };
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

/** The e2e shards ci.yml runs on a pull request (`e2e (1)` .. `e2e (4)`, all required checks in tools/board.py). */
export const CI_SHARDS = 4;
/** Selected projects per shard before the plan adds a shard: a shard's own setup is about a minute. */
export const CI_PER_SHARD = 10;
/** Projects the e2e shards never run: `perf` has its own job in ci.yml (INSPA_E2E_SKIP_PERF ignores its spec). */
export const CI_SKIP = ["perf"];

/**
 * The pull request's e2e plan for .github/workflows/ci.yml (#322): which projects its e2e shards run, and on how
 * many of the 4. `files` are the PR's changed paths (`git diff --no-renames --name-only` of the merge commit, so a
 * rename lists its old and its new path). Returns { all, shards, projects, summary }:
 *   all       run the whole suite (no --project), on all 4 shards. When a .github/ file changed (the CI itself), a
 *             shared file changed, a changed source file maps to no project (`unmapped`: only the always-run loop
 *             would cover it, e.g. packages/overlay, packages/protocol), nothing was selected, or the
 *             selection is half the suite or more (one big project then beats 70 small ones, see oneProjectRun).
 *   shards    how many of the 4 shards run tests: 1 per CI_PER_SHARD selected projects; the others pass at once.
 *             0 when no product file changed (only tools/, .claude/ or a root *.md: `select` drops those, and no
 *             e2e spec can see them).
 *   projects  the selected project names, without CI_SKIP (`--project` arguments for the shards).
 * main still runs every spec every 2 hours (main-e2e.yml).
 */
export function ciPlan(files, map = loadMap()) {
  const changed = files.map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean);
  const total = Object.keys(map.projects).length;
  const list = (fs) => `${fs.slice(0, 5).join(", ")}${fs.length > 5 ? ", ..." : ""}`;
  const full = (why) => ({ all: true, shards: CI_SHARDS, projects: [], summary: `e2e: all ${total} projects on ${CI_SHARDS} shards (${why})` });
  const ci = changed.filter((f) => f.startsWith(".github/"));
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args[0] === "--ci-plan") {
    // node e2e/affected.mjs --ci-plan <file with one changed path per line>   (each of ci.yml's e2e shards, in its `plan e2e` step)
    console.log(ciPlanOutput(ciPlan(readFileSync(args[1], "utf8").split("\n"))));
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
