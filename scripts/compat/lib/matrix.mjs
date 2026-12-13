// The compat matrix (#1459): which cells a run is made of, found from the fixtures themselves.
//
// A cell is one fixture in one mode in one browser (`vite-react19/zero-config/chromium`). The plan is
// data: every `compat.json` under a `test/fixtures` folder, each mode it declares, each browser its
// `browsers` key lists (Chromium when it lists none). Next to the cells run the checks that look at a
// fixture another way: the standalone check (#1613) for every lockfile fixture with a plugin mode,
// and what `budgets.json` lists under `checks` (a Turbopack run of a Next fixture, ...).
// Nothing here starts a process: scripts/compat/matrix.mjs runs a plan, report.mjs judges the results.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_VIA, MODES, screensOf } from "./manifest.mjs";

export const PRODUCT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const BUDGETS_FILE = join(PRODUCT, "scripts", "compat", "budgets.json");
export const BUDGETS_SCHEMA_VERSION = 1;
export const DEFAULT_BROWSER = "chromium";
export const BROWSERS = ["chromium", "firefox", "webkit"];
/** A check's script: one of the harness's own, never a path a config could point elsewhere. */
export const CHECK_SCRIPT_RE = /^scripts\/compat\/[a-z0-9-]+\.mjs$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", "test-results", "playwright-report"]);

/** The kinds of check the harness adds by itself, which a `checks` entry of only `id` and `required` overrides. */
const HARNESS_CHECK_KINDS = ["standalone", "render-diff"];
/** The render-diff check compares this engine to Chromium. */
export const RENDER_DIFF_BROWSER = "webkit";

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const posix = (p) => p.split("\\").join("/");

export const cellId = (fixture, mode, browser = DEFAULT_BROWSER) => `${fixture}/${mode}/${browser}`;
/** Where a cell's result goes under the results folder: the folders run.mjs itself uses. */
export const cellDir = (fixture, mode, browser = DEFAULT_BROWSER) => join(fixture, browser === DEFAULT_BROWSER ? mode : `${mode}.${browser}`);
/** The cell a `result.json` belongs to. A result made before browsers existed names none: Chromium. */
export const resultCellId = (r) => cellId(r.fixture, r.mode, r.browser ?? DEFAULT_BROWSER);

/**
 * Every fixture under `root`: a folder below some `test/fixtures` with a `compat.json` and, in it or
 * in the app folder it names, a `package.json`. Sorted by name. A manifest that is not JSON, or two
 * fixtures with one name, is an error here: a matrix that silently skips a fixture reports nothing
 * about it.
 */
export function findFixtures(root = PRODUCT) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const sub = join(dir, entry.name);
      const file = join(sub, "compat.json");
      if (posix(sub).includes("/test/fixtures/") && existsSync(file)) {
        let manifest;
        try {
          manifest = JSON.parse(readFileSync(file, "utf8"));
        } catch (err) {
          throw new Error(`${posix(relative(root, file))} is not valid JSON: ${err.message}`, { cause: err });
        }
        if (!isObject(manifest) || typeof manifest.name !== "string" || !NAME_RE.test(manifest.name))
          throw new Error(`${posix(relative(root, file))} has no usable "name"`);
        const readPkg = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
        // `pkg` is the app's (a monorepo fixture names its folder in `app`), `rootPkg` the fixture's own.
        const pkg = readPkg(join(sub, typeof manifest.app === "string" ? manifest.app : "", "package.json"));
        found.push({
          name: manifest.name,
          dir: sub,
          path: posix(relative(root, sub)),
          manifest,
          pkg,
          rootPkg: readPkg(join(sub, "package.json")),
          lockfile: existsSync(join(sub, "package-lock.json")),
        });
        continue; // a fixture's own folders are an app, not more fixtures
      }
      walk(sub);
    }
  };
  walk(root);
  found.sort((a, b) => a.name.localeCompare(b.name));
  for (let i = 1; i < found.length; i++)
    if (found[i].name === found[i - 1].name) throw new Error(`two fixtures are named "${found[i].name}": ${found[i - 1].path} and ${found[i].path}`);
  return found;
}

const deps = (fixture) => ({ ...fixture.pkg?.dependencies, ...fixture.pkg?.devDependencies });
/** standalone.mjs starts the dev server the app's package.json names (the manifest's `app` folder in a monorepo): Next or Vite. */
const standaloneCanStart = (fixture) => Boolean(deps(fixture).next || deps(fixture).vite);
/** What the app is built with, as the affected-paths rules need it: "next", "vite" or "other". */
export const frameworkOf = (fixture) => (deps(fixture).next ? "next" : deps(fixture).vite ? "vite" : "other");
const reactOf = (fixture) => fixture.manifest.labels?.react ?? String(deps(fixture).react ?? "?");

/** Every problem with a parsed `budgets.json`, as readable lines; empty when it is valid. */
export function validateBudgets(cfg) {
  const errors = [];
  if (!isObject(cfg)) return ["budgets.json must be a JSON object"];
  for (const key of Object.keys(cfg))
    if (!["$comment", "schemaVersion", "defaults", "cells", "checks", "renderDiff"].includes(key)) errors.push(`budgets.json: unknown key "${key}"`);
  if (cfg.schemaVersion !== BUDGETS_SCHEMA_VERSION) errors.push(`schemaVersion must be ${BUDGETS_SCHEMA_VERSION}`);
  const budget = (b, where) => {
    if (!isObject(b)) return void errors.push(`${where} must be an object`);
    for (const key of Object.keys(b))
      if (!["$comment", "firstSelectableMs", "accuracy", "maxSlowdown", "slowdownFloorMs", "required"].includes(key))
        errors.push(`${where}: unknown key "${key}"`);
    if (b.maxSlowdown !== undefined && !(Number.isFinite(b.maxSlowdown) && b.maxSlowdown > 1))
      errors.push(`${where}.maxSlowdown must be a factor above 1 (times the last run's first-selectable time)`);
    if (b.slowdownFloorMs !== undefined && !(Number.isFinite(b.slowdownFloorMs) && b.slowdownFloorMs >= 0))
      errors.push(`${where}.slowdownFloorMs must be a number of milliseconds, 0 or more`);
    if (b.firstSelectableMs !== undefined && !(Number.isFinite(b.firstSelectableMs) && b.firstSelectableMs > 0))
      errors.push(`${where}.firstSelectableMs must be a number of milliseconds above 0`);
    if (b.accuracy !== undefined && !(Number.isFinite(b.accuracy) && b.accuracy > 0 && b.accuracy <= 1))
      errors.push(`${where}.accuracy must be a share between 0 and 1 (1 = every element exact)`);
    if (b.required !== undefined && typeof b.required !== "boolean") errors.push(`${where}.required must be true or false`);
  };
  if (cfg.defaults !== undefined) budget(cfg.defaults, "defaults");
  if (cfg.renderDiff !== undefined) {
    if (!isObject(cfg.renderDiff)) errors.push("renderDiff must be an object");
    else {
      for (const key of Object.keys(cfg.renderDiff)) if (!["$comment", "tolerance"].includes(key)) errors.push(`renderDiff: unknown key "${key}"`);
      const t = cfg.renderDiff.tolerance;
      if (t !== undefined && !(Number.isFinite(t) && t >= 0 && t < 1))
        errors.push("renderDiff.tolerance must be a share of pixels, 0 or more and under 1 (0.005 = 0.5%)");
    }
  }
  if (cfg.cells !== undefined) {
    if (!isObject(cfg.cells)) errors.push("cells must map a cell (fixture/mode or fixture/mode/browser) to its budget");
    else
      for (const [key, b] of Object.entries(cfg.cells)) {
        const parts = key.split("/");
        if (
          parts.length < 2 ||
          parts.length > 3 ||
          !NAME_RE.test(parts[0]) ||
          !MODES.includes(parts[1]) ||
          (parts[2] !== undefined && !BROWSERS.includes(parts[2]))
        )
          errors.push(`cells["${key}"]: a cell is fixture/mode or fixture/mode/browser (modes: ${MODES.join(", ")}; browsers: ${BROWSERS.join(", ")})`);
        budget(b, `cells["${key}"]`);
      }
  }
  if (cfg.checks !== undefined) {
    if (!Array.isArray(cfg.checks)) errors.push("checks must be a list");
    else {
      const ids = new Set();
      cfg.checks.forEach((c, i) => {
        const where = `checks[${i}]`;
        if (!isObject(c)) return void errors.push(`${where} must be an object`);
        for (const key of Object.keys(c)) if (!["$comment", "id", "run", "fixtures", "required"].includes(key)) errors.push(`${where}: unknown key "${key}"`);
        if (typeof c.id !== "string" || !/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)?$/.test(c.id))
          errors.push(`${where}.id must be lower-case letters, digits and "-", with at most one "/"`);
        else if (ids.has(c.id)) errors.push(`${where}.id "${c.id}" is used twice`);
        else ids.add(c.id);
        if (c.required !== undefined && typeof c.required !== "boolean") errors.push(`${where}.required must be true or false`);
        // With only `id` and `required` an entry is not a new check: it says whether a check the harness adds by itself (`<fixture>/standalone`, `<fixture>/render-diff`) is required.
        if (c.run === undefined && c.fixtures === undefined && typeof c.required === "boolean") return;
        if (!Array.isArray(c.run) || c.run.length === 0 || !c.run.every((a) => typeof a === "string"))
          errors.push(`${where}.run must be a list: a script under scripts/compat/ and its arguments`);
        else if (!CHECK_SCRIPT_RE.test(c.run[0]))
          errors.push(`${where}.run must start with a script of the harness (scripts/compat/<name>.mjs), got "${c.run[0]}"`);
        if (!Array.isArray(c.fixtures) || c.fixtures.length === 0 || !c.fixtures.every((f) => typeof f === "string" && NAME_RE.test(f)))
          errors.push(`${where}.fixtures must name the fixture(s) the check runs on (it follows them in a filtered run)`);
      });
    }
  }
  return errors;
}

/** The share of pixels a screen may differ by between Chromium and WebKit (budgets.json `renderDiff.tolerance`). */
export const renderDiffTolerance = (cfg) => cfg?.renderDiff?.tolerance ?? DEFAULT_RENDER_DIFF_TOLERANCE;
export const DEFAULT_RENDER_DIFF_TOLERANCE = 0.005;

/** Read and validate `budgets.json`. A missing file is an empty config: every cell judged by its outcome alone. */
export function loadBudgets(file = BUDGETS_FILE) {
  if (!existsSync(file)) return { schemaVersion: BUDGETS_SCHEMA_VERSION };
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`, { cause: err });
  }
  const errors = validateBudgets(cfg);
  if (errors.length) throw new Error(`${file} is invalid:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  return cfg;
}

/** The budget of one cell: `defaults`, then `fixture/mode`, then `fixture/mode/browser`. */
export function budgetFor(cfg, id) {
  const [fixture, mode] = id.split("/");
  return { ...cfg?.defaults, ...cfg?.cells?.[`${fixture}/${mode}`], ...cfg?.cells?.[id] };
}

/**
 * Which cells and checks a change touches, from the paths it changed (repo-relative, as
 * `git diff --name-only` prints them). The rules are the ticket's: the proxy and the runtime source
 * lookup are what a zero-config run goes through; the Next package is what the Next fixtures load.
 * A change to the harness itself re-runs everything. Returns null when nothing here is affected.
 */
export const AFFECTED_RULES = [
  { name: "the compat harness", test: (p) => p.startsWith("scripts/compat/"), cell: () => true },
  { name: "the proxy", test: (p) => p.startsWith("packages/cli/src/proxy/"), cell: (c) => c.via === "proxy" },
  // packages/overlay/src/runtime-source/ since #140; the old packages/vite-plugin/src/overlay/runtime-source/ still matches.
  {
    name: "the runtime source lookup",
    test: (p) => p.includes("/overlay/runtime-source/") || p.startsWith("packages/overlay/src/runtime-source/"),
    cell: (c) => c.via === "proxy",
  },
  { name: "the Next package", test: (p) => p.startsWith("packages/next/"), cell: (c) => c.framework === "next" },
];

export function affectedRules(paths) {
  const clean = paths.map((p) => posix(p.trim())).filter(Boolean);
  return AFFECTED_RULES.filter((rule) => clean.some(rule.test));
}

const wildcard = (pattern) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  );

/**
 * The plan of a run.
 *   fixtures      what findFixtures() returned
 *   budgets       the parsed budgets.json (its `checks` join the plan)
 *   only          fixture names to keep (`*` matches any run of characters); null = all
 *   changedPaths  keep what these changed paths affect (see AFFECTED_RULES); null = no such filter
 *   browsers      run every fixture in these browsers too; a browser the fixture does not list is
 *                 run but not required
 *   root          the product folder (to see whether a check's script exists on this checkout)
 * Returns `{ cells, checks, full, notes, unknownOverrides }`: `full` when nothing was filtered out;
 * `unknownOverrides` are `checks` entries without a `run` that name no check of the harness.
 */
export function planMatrix({ fixtures, budgets = {}, only = null, changedPaths = null, browsers = null, root = PRODUCT }) {
  const notes = [];
  const cells = [];
  /** The fixtures that run in WebKit, and whether they list it: what the render-diff check follows. */
  const inWebkit = new Map();
  for (const fixture of fixtures) {
    const listed = Array.isArray(fixture.manifest.browsers) && fixture.manifest.browsers.length ? fixture.manifest.browsers : [DEFAULT_BROWSER];
    const unknown = listed.filter((b) => !BROWSERS.includes(b));
    if (unknown.length)
      throw new Error(`${fixture.path}/compat.json: browsers lists ${unknown.map((b) => JSON.stringify(b)).join(", ")}, not one of ${BROWSERS.join(", ")}`);
    const all = [...new Set([...listed, ...(browsers ?? [])])];
    if (all.includes(RENDER_DIFF_BROWSER)) inWebkit.set(fixture.name, listed.includes(RENDER_DIFF_BROWSER));
    for (const mode of MODES) {
      const spec = fixture.manifest.modes?.[mode];
      if (!spec) continue;
      for (const browser of all) {
        const id = cellId(fixture.name, mode, browser);
        cells.push({
          id,
          kind: "run",
          fixture: fixture.name,
          path: fixture.path,
          mode,
          browser,
          via: spec.via ?? DEFAULT_VIA[mode],
          framework: frameworkOf(fixture),
          react: reactOf(fixture),
          expected: spec.expected ?? "pass",
          ticket: spec.ticket ?? null,
          // `listed`: the fixture asks for this browser. `required` also folds in this checkout's budgets.json (for the plan's table).
          listed: listed.includes(browser),
          required: listed.includes(browser) && budgetFor(budgets, id).required !== false,
        });
      }
    }
  }
  const checks = [];
  for (const fixture of fixtures) {
    // The standalone check starts the app's own dev server: lockfile fixtures on Next or Vite (standalone.mjs devCommand).
    // It is given the fixture's folder, which also finds a fixture outside scripts/compat/test/fixtures/ (app-rsc).
    if (!fixture.lockfile || !fixture.manifest.modes?.plugin || !standaloneCanStart(fixture)) continue;
    checks.push({
      id: `${fixture.name}/standalone`,
      kind: "standalone",
      fixtures: [fixture.name],
      via: "plugin",
      run: ["scripts/compat/standalone.mjs", fixture.path, "--mode", "plugin"],
      required: true,
    });
  }
  const tolerance = renderDiffTolerance(budgets);
  for (const fixture of fixtures) {
    // The render-diff check (#225) shoots the app through the proxy, so it needs a mode that goes through it.
    if (!inWebkit.has(fixture.name) || !Object.entries(fixture.manifest.modes ?? {}).some(([mode, spec]) => (spec?.via ?? DEFAULT_VIA[mode]) === "proxy"))
      continue;
    checks.push({
      id: `${fixture.name}/render-diff`,
      kind: "render-diff",
      fixtures: [fixture.name],
      via: "proxy",
      run: ["scripts/compat/render-diff.mjs", fixture.path, "--tolerance", String(tolerance)],
      // What it shoots (compat.json `screens`, else its `route`): shown in the plan, read again by render-diff.mjs.
      screens: screensOf(fixture.manifest).map((screen) => screen.route),
      // Like a cell: required only where the fixture lists WebKit, not where --browsers added it.
      required: inWebkit.get(fixture.name),
    });
  }
  const byName = new Map(fixtures.map((f) => [f.name, f]));
  const unknownOverrides = [];
  for (const c of budgets.checks ?? []) {
    if (c.run === undefined) {
      const own = checks.find((check) => check.id === c.id && HARNESS_CHECK_KINDS.includes(check.kind));
      if (own) own.required = c.required;
      else unknownOverrides.push(c.id);
      continue;
    }
    const known = c.fixtures.filter((f) => byName.has(f));
    const check = { id: c.id, kind: "check", fixtures: c.fixtures, via: "plugin", run: c.run, required: c.required !== false };
    if (known.length !== c.fixtures.length) check.skip = `fixture ${c.fixtures.filter((f) => !byName.has(f)).join(", ")} is not on this checkout`;
    else if (!existsSync(join(root, c.run[0]))) check.skip = `${c.run[0]} is not on this checkout`;
    checks.push(check);
  }

  let keptCells = cells;
  let keptChecks = checks;
  if (only) {
    const res = only.map(wildcard);
    const unknown = only.filter((_, i) => !fixtures.some((f) => res[i].test(f.name)));
    if (unknown.length) throw new Error(`no fixture matches ${unknown.map((u) => `"${u}"`).join(", ")} (fixtures: ${fixtures.map((f) => f.name).join(", ")})`);
    keptCells = keptCells.filter((c) => res.some((re) => re.test(c.fixture)));
    keptChecks = keptChecks.filter((c) => c.fixtures.some((f) => res.some((re) => re.test(f))));
  }
  if (changedPaths) {
    const rules = affectedRules(changedPaths);
    if (rules.length === 0)
      notes.push("none of the changed paths is the proxy, the runtime source lookup, the Next package or the harness: no fixture is affected");
    else notes.push(`affected by a change to ${rules.map((r) => r.name).join(", ")}`);
    const hit = (c) => rules.some((rule) => rule.cell(c));
    keptCells = keptCells.filter(hit);
    // A check follows its fixtures: it runs when any of them is affected in the mode it looks at (the plugin's).
    keptChecks = keptChecks.filter((c) => c.fixtures.some((name) => byName.has(name) && hit({ framework: frameworkOf(byName.get(name)), via: c.via })));
  }
  return { cells: keptCells, checks: keptChecks, full: keptCells.length === cells.length && keptChecks.length === checks.length, notes, unknownOverrides };
}

/** The plan as a table a person can read before anything runs. */
export function renderPlan(plan, budgets = {}) {
  const seconds = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(0)}s`);
  const head = ["Cell", "React", "Expected", "Required", "First-selectable budget"];
  const rows = plan.cells.map((c) => [
    c.id,
    c.react,
    c.expected === "fail" ? `fail (#${c.ticket})` : "pass",
    c.required ? "yes" : "no",
    c.expected === "fail" ? "-" : seconds(budgetFor(budgets, c.id).firstSelectableMs),
  ]);
  const widths = head.map((_, i) => Math.max(head[i].length, ...rows.map((r) => String(r[i]).length)));
  const line = (row) => `| ${row.map((cell, i) => String(cell).padEnd(widths[i])).join(" | ")} |`;
  const out = [line(head), `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`, ...rows.map(line), ""];
  for (const c of plan.checks)
    out.push(
      `- check ${c.id}: node ${c.run.join(" ")}${c.screens ? ` (screens: ${c.screens.join(", ")})` : ""}${c.skip ? ` (skipped: ${c.skip})` : ""}${c.required ? "" : " (not required)"}`,
    );
  for (const note of plan.notes) out.push(`- ${note}`);
  out.push(
    `- ${plan.cells.length} cell(s), ${plan.checks.filter((c) => !c.skip).length} check(s)${plan.full ? ", the full matrix" : ", a part of the matrix"}`,
  );
  return out.join("\n");
}
