#!/usr/bin/env node
// The measured cli/core map (#1135, item "cli/core in shared"; plan in the ticket's 04:22 comment): which
// packages/cli and packages/core source files each e2e project reaches when it runs under the fake agent.
//
//   node e2e/core-map.mjs run <project>[,<project>...] [--out <dir>]   run each project once with V8 coverage on
//   node e2e/core-map.mjs run --all [--part <i>/<n>] [--prune] [--out <dir>]
//                                                   every spec project but CI_SKIP, or every n-th from the i-th
//   node e2e/core-map.mjs reduce [--out <dir>] [--write <map.json>]     turn <dir>/raw/<project>/ into the map
//   node e2e/core-map.mjs merge <map.json>... [--sha <main sha>] [--write <map.json>]   union part maps into one
//
// The merged map is committed as e2e/core-map.json (#1679) and read by `select` in affected.mjs. It records the main
// sha it was built on (`sha`) and when (`generated`); affected.mjs stops trusting a map older than
// CORE_MAP_MAX_AGE_DAYS, and core-map.yml rebuilds it every week and files a platform ticket to land it when it changed.
//
// The full-suite map comes from .github/workflows/core-map.yml (dispatch only): each of its parts runs `run --all
// --part i/4 --prune`, which reduces each project right after its run into <out>/core-map.json and deletes the raw
// coverage (one file per exiting process, each listing every script it loaded: too big to keep for ~25 projects on
// a runner or to upload), and a last job `merge`s the parts. Unmapped projects are reported, not a failure: `dev`
// and `prod` never start `inspa`, so every full run has some.
//
// `run` sets NODE_V8_COVERAGE for the whole Playwright run of one project. startInspa spreads process.env into the
// `inspa` child, so the daemon writes coverage when it exits (attach/cleanup.ts exits on SIGTERM). The workers, npm
// and vite write some too; any packages/*/dist file they load only adds to a project's set, the safe direction.
//
// Per project the map holds two sets of source paths (repo-relative, e.g. packages/core/src/edit.ts):
//   ran     files with at least one function that ran past module load (the module wrapper is not counted);
//   loaded  every cli/core file the processes loaded, ran or not.
// A barrel (core/index.ts), a constant table or top-level-only code shows up in `loaded` but not `ran`, and changing
// it changes what every spec that loaded it sees: a consumer must treat `loaded` as reached unless it knows the file's
// top level does no work.
//
// Rules for whoever wires this into `select` (affected.mjs):
//   - a cli/core file that is in no project's `loaded` set means the full suite, as an unmapped file does today;
//   - a project listed under `unmapped` (no daemon coverage was written: its `inspa` was SIGKILLed before it could
//     write the file, or the spec never starts `inspa`, like `dev`) is not known to reach nothing: treat it as
//     reaching every cli/core file, as today;
//   - the check is per daemon: `run` preloads core-map-mark.mjs, which marks every `inspa` process a spec starts, and
//     a project with a marked daemon whose pid wrote no coverage (SIGKILLed after killTree's grace) is listed under
//     `lost` and `unmapped`, never mapped with a partial set;
//   - a project whose run stayed red after one retry stopped at its failure, so it is listed under `red` and
//     `unmapped` too. Every project under `unmapped` (no daemon, lost daemon, red) reaches every cli/core file.
// `ran` also counts callbacks that run while a module loads (a table built with .map at the top level, as in
// core/figma-import.ts): that is top-level work, so counting it is the safe direction.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CI_SKIP } from "./affected.mjs";
import { specProjects } from "./projects.mjs";

export const product = fileURLToPath(new URL("..", import.meta.url));
const PACKAGES = ["cli", "core"];
/** The daemon's entry: a project whose coverage never loaded it has no daemon coverage. */
export const DAEMON_ENTRY = "packages/cli/src/index.ts";

/**
 * The source file a built cli/core file came from (tsc, `rootDir: src`, `outDir: dist`), or null for anything else:
 * other packages, node_modules, and dist files with no source of their own (cli's build copies overlay and kit files
 * into dist). `exists` is injectable for tests.
 */
export function sourceOf(url, root = product, exists = existsSync) {
  if (!url.startsWith("file://")) return null;
  const rel = relative(root, fileURLToPath(url)).split(sep).join("/");
  const m = /^packages\/([^/]+)\/dist\/(.+)\.js$/.exec(rel);
  if (!m || !PACKAGES.includes(m[1])) return null;
  for (const ext of [".ts", ".tsx"]) {
    const src = `packages/${m[1]}/src/${m[2]}${ext}`;
    if (exists(join(root, src))) return src;
  }
  return null;
}

/**
 * V8 gives every script a function for the module itself: the first entry, with no name and a range that starts at
 * 0. Anything else with a count above 0 ran after (or during) load.
 */
export function ranPastLoad(functions) {
  return functions.some((f, i) => !(i === 0 && f.functionName === "" && f.ranges[0]?.startOffset === 0) && f.ranges[0]?.count > 0);
}

/** One project's sets from its V8 coverage files (each `{ result: [{ url, functions }] }`). */
export function reduceProject(files, root = product, exists = existsSync) {
  const ran = new Set();
  const loaded = new Set();
  for (const file of files) {
    for (const script of file.result ?? []) {
      const src = sourceOf(script.url, root, exists);
      if (!src) continue;
      loaded.add(src);
      if (ranPastLoad(script.functions ?? [])) ran.add(src);
    }
  }
  return { ran: [...ran].sort(), loaded: [...loaded].sort() };
}

/**
 * One project's entry from the files in `dir`: V8 coverage (`coverage-<pid>-*.json`) and the `daemon-<pid>.started`
 * marks core-map-mark.mjs leaves. `sets` is null when no daemon wrote coverage. `lost` counts the marked daemons
 * whose pid has no coverage file holding the daemon entry (SIGKILLed before they could write it): the sets then miss
 * what those daemons reached, so the project is not mapped.
 */
export function reduceDir(dir, root = product, exists = existsSync) {
  const names = readdirSync(dir);
  const covered = new Set();
  const files = [];
  for (const f of names.filter((n) => n.endsWith(".json"))) {
    const file = JSON.parse(readFileSync(join(dir, f), "utf8"));
    files.push(file);
    const pid = /^coverage-(\d+)-/.exec(f)?.[1];
    if (pid && reduceProject([file], root, exists).loaded.includes(DAEMON_ENTRY)) covered.add(pid);
  }
  const started = names.map((n) => /^daemon-(\d+)\.started$/.exec(n)?.[1]).filter(Boolean);
  const lost = started.filter((pid) => !covered.has(pid)).length;
  const sets = reduceProject(files, root, exists);
  const red = names.includes(RED);
  return { sets: sets.loaded.includes(DAEMON_ENTRY) ? sets : null, started: started.length, lost, red };
}

/**
 * Adds one project's reduceDir result to `map`: mapped only with daemon coverage, no lost daemon and a green run. A
 * red run stopped at its failure and reached less than a green one, so it goes to `red` and `unmapped`.
 */
function place(map, project, { sets, started, lost, red }) {
  if (lost) map.lost[project] = { started, lost };
  if (red) map.red.push(project);
  if (sets && !lost && !red) map.projects[project] = sets;
  else map.unmapped.push(project);
}

/**
 * The whole map from `<out>/raw/<project>/`. Projects without the daemon entry, or with a daemon that wrote no
 * coverage (`lost`: { started, lost }), go to `unmapped`.
 */
export function reduce(out, root = product, exists = existsSync) {
  const rawDir = join(out, "raw");
  const map = { generated: new Date().toISOString(), projects: {}, unmapped: [], lost: {}, red: [] };
  for (const project of readdirSync(rawDir).sort()) place(map, project, reduceDir(join(rawDir, project), root, exists));
  return map;
}

/**
 * One map from several part maps (the workflow's parts). A project in more than one part gets the union of its sets;
 * a project unmapped in any part stays unmapped (the safe direction: unmapped means "reaches every cli/core file").
 */
export function merge(maps, sha = null) {
  const sets = {};
  const unmapped = new Set();
  const lost = {};
  const red = new Set();
  for (const map of maps) {
    for (const p of map.red ?? []) red.add(p);
    for (const p of map.unmapped ?? []) unmapped.add(p);
    for (const [p, l] of Object.entries(map.lost ?? {})) {
      lost[p] = { started: (lost[p]?.started ?? 0) + l.started, lost: (lost[p]?.lost ?? 0) + l.lost };
    }
    for (const [p, s] of Object.entries(map.projects ?? {})) {
      const into = (sets[p] ??= { ran: new Set(), loaded: new Set() });
      for (const f of s.ran) into.ran.add(f);
      for (const f of s.loaded) into.loaded.add(f);
    }
  }
  const projects = {};
  for (const p of Object.keys(sets).sort()) {
    if (unmapped.has(p)) continue;
    projects[p] = { ran: [...sets[p].ran].sort(), loaded: [...sets[p].loaded].sort() };
  }
  return { generated: new Date().toISOString(), sha, projects, unmapped: [...unmapped].sort(), lost, red: [...red].sort() };
}

/**
 * The projects `run` takes: a comma list as given, or with `--all` every spec project the e2e shards run (CI_SKIP's
 * perf projects measure time, not reach, and fail their budgets under coverage). `part` "i/n" keeps every n-th
 * project from the i-th (1-based), so n runners split the list evenly by count.
 */
export function pickProjects(list, part, all = specProjects().map((p) => p.name)) {
  let projects = list === "--all" ? all.filter((p) => !CI_SKIP.includes(p)) : list.split(",");
  if (part) {
    const m = /^(\d+)\/(\d+)$/.exec(part);
    const [i, n] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
    if (!(n >= 1 && i >= 1 && i <= n)) throw new Error(`--part wants i/n with 1 <= i <= n, got ${part}`);
    projects = projects.filter((_, k) => k % n === i - 1);
  }
  return projects;
}

/** Left in a project's raw folder when its Playwright run was red. */
const RED = "red.exit";

const MARK = `--import ${new URL("./core-map-mark.mjs", import.meta.url).href}`;
/** NODE_OPTIONS with core-map-mark.mjs preloaded, an existing value kept. */
export function withMark(options) {
  const existing = options?.trim();
  return existing ? (existing.includes(MARK) ? existing : `${existing} ${MARK}`) : MARK;
}

function printMap(map, write) {
  for (const [p, s] of Object.entries(map.projects)) console.log(`${p}: ran ${s.ran.length}, loaded ${s.loaded.length}`);
  // Reported, not a failure: `dev` and `prod` never start inspa. `select` treats them as reaching everything.
  if (map.unmapped.length) console.log(`unmapped (no daemon coverage, a lost daemon, or red): ${map.unmapped.join(", ")}`);
  for (const [p, l] of Object.entries(map.lost ?? {})) console.log(`${p}: ${l.lost} of ${l.started} daemons wrote no coverage`);
  if (map.red?.length) console.log(`red (a spec failed, so its run reached less): ${map.red.join(", ")}`);
  console.log(`wrote ${write}`);
}

function arg(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

function main(argv) {
  const [cmd, ...args] = argv;
  // Not under test-results/: Playwright empties that at the start of every run, so project 2 would wipe project 1.
  const out = arg(args, "--out", join(tmpdir(), "inspa-core-map"));
  if (cmd === "run" && args[0] && (args[0] === "--all" || !args[0].startsWith("--"))) {
    const prune = args.includes("--prune");
    const projects = pickProjects(args[0], arg(args, "--part"));
    // With --prune each project is reduced as soon as it ran and its raw coverage deleted; the part map is
    // rewritten after every project, so a job that times out still leaves what it finished.
    const partMap = { generated: "", projects: {}, unmapped: [], lost: {}, red: [] };
    let failed = 0;
    for (const project of projects) {
      const dir = join(out, "raw", project);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const r = spawnSync("npx", ["playwright", "test", "--project", project, "--retries", "1"], {
        cwd: product,
        stdio: "inherit",
        env: { ...process.env, INSPA_AGENT: "fake", NODE_V8_COVERAGE: dir, NODE_OPTIONS: withMark(process.env.NODE_OPTIONS) },
      });
      // One retry: a test that passes on it leaves the coverage of both attempts, a superset. A run still red stopped
      // at its failure and reached less than a green one: the mark keeps it out of `projects` (`red`, `unmapped`).
      if (r.status !== 0) {
        failed++;
        writeFileSync(join(dir, RED), `${r.status}\n`);
        console.error(`core-map: ${project} exited ${r.status}; it is listed as red and unmapped`);
      }
      if (prune) {
        place(partMap, project, reduceDir(dir));
        rmSync(dir, { recursive: true, force: true });
        partMap.generated = new Date().toISOString();
        writeFileSync(join(out, "core-map.json"), `${JSON.stringify(partMap, null, 2)}\n`);
      }
    }
    if (failed) console.error(`core-map: ${failed} of ${projects.length} projects had a red spec`);
    return failed ? 1 : 0;
  }
  if (cmd === "reduce") {
    const map = reduce(out);
    const write = arg(args, "--write", join(out, "core-map.json"));
    writeFileSync(write, `${JSON.stringify(map, null, 2)}\n`);
    printMap(map, write);
    return 0;
  }
  if (cmd === "merge") {
    const inputs = [];
    for (let k = 0; k < args.length; k++) {
      if (args[k] === "--write" || args[k] === "--sha") k++;
      else inputs.push(args[k]);
    }
    if (!inputs.length) return usage();
    const map = merge(
      inputs.map((f) => JSON.parse(readFileSync(f, "utf8"))),
      arg(args, "--sha", null),
    );
    const write = arg(args, "--write", join(out, "core-map.json"));
    writeFileSync(write, `${JSON.stringify(map, null, 2)}\n`);
    printMap(map, write);
    return 0;
  }
  return usage();
}

function usage() {
  console.error(
    "usage: node e2e/core-map.mjs run <project>[,<project>...] | --all [--part i/n] [--prune] [--out dir]\n" +
      "       node e2e/core-map.mjs reduce [--out dir] [--write file] | merge <map.json>... [--sha sha] [--write file]",
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
