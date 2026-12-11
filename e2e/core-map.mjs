#!/usr/bin/env node
// The measured cli/core map (#1135, item "cli/core in shared"; plan in the ticket's 04:22 comment): which
// packages/cli and packages/core source files each e2e project reaches when it runs under the fake agent.
//
//   node e2e/core-map.mjs run <project>[,<project>...] [--out <dir>]   run each project once with V8 coverage on
//   node e2e/core-map.mjs reduce [--out <dir>] [--write <map.json>]     turn <dir>/raw/<project>/ into the map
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
//   - known gap: that check is per project, not per daemon. A spec that starts several `inspa`s, one of which is
//     SIGKILLed after killTree's grace, still passes with a partial set. Before `select` trusts the map, count the
//     daemons a project started against the coverage files that hold the daemon entry.
// `ran` also counts callbacks that run while a module loads (a table built with .map at the top level, as in
// core/figma-import.ts): that is top-level work, so counting it is the safe direction.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

/** The whole map from `<out>/raw/<project>/*.json`. Projects without the daemon entry go to `unmapped`. */
export function reduce(out, root = product, exists = existsSync) {
  const rawDir = join(out, "raw");
  const projects = {};
  const unmapped = [];
  for (const project of readdirSync(rawDir).sort()) {
    const dir = join(rawDir, project);
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
    const sets = reduceProject(files, root, exists);
    if (!sets.loaded.includes(DAEMON_ENTRY)) unmapped.push(project);
    else projects[project] = sets;
  }
  return { generated: new Date().toISOString(), projects, unmapped };
}

function arg(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

function main(argv) {
  const [cmd, ...args] = argv;
  // Not under test-results/: Playwright empties that at the start of every run, so project 2 would wipe project 1.
  const out = arg(args, "--out", join(tmpdir(), "inspa-core-map"));
  if (cmd === "run" && args[0] && !args[0].startsWith("--")) {
    let failed = 0;
    for (const project of args[0].split(",")) {
      const dir = join(out, "raw", project);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const r = spawnSync("npx", ["playwright", "test", "--project", project, "--retries", "0"], {
        cwd: product,
        stdio: "inherit",
        env: { ...process.env, INSPA_AGENT: "fake", NODE_V8_COVERAGE: dir },
      });
      // A red spec still reached what it reached; say so, the map is kept.
      if (r.status !== 0) {
        failed++;
        console.error(`core-map: ${project} exited ${r.status}; its coverage is kept`);
      }
    }
    return failed ? 1 : 0;
  }
  if (cmd === "reduce") {
    const map = reduce(out);
    const write = arg(args, "--write", join(out, "core-map.json"));
    writeFileSync(write, `${JSON.stringify(map, null, 2)}\n`);
    for (const [p, s] of Object.entries(map.projects)) console.log(`${p}: ran ${s.ran.length}, loaded ${s.loaded.length}`);
    if (map.unmapped.length) console.log(`unmapped (no daemon coverage): ${map.unmapped.join(", ")}`);
    console.log(`wrote ${write}`);
    return map.unmapped.length ? 1 : 0;
  }
  console.error("usage: node e2e/core-map.mjs run <project>[,<project>...] [--out dir] | reduce [--out dir] [--write file]");
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
