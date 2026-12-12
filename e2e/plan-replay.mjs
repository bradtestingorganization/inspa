#!/usr/bin/env node
// Replays the pull request e2e plan (#1679) over main's recent commits, with and without the measured cli/core map
// (e2e/core-map.json), so a change to selection shows what it does to real pushes. Local git only, no API.
//
//   node e2e/plan-replay.mjs [--since "24 hours ago"] [--until <date>] [--map e2e/core-map.json] [--red p1,p2] [--json]
//
// Each first-parent commit on origin/main in the window is one push: its changed paths (`git diff --no-renames
// --name-only <c>^ <c>`, as ci.yml plans a PR) go through `ciPlan` once with the map left out and once with it. It
// prints how many pushes plan all 4 shards each way and why, and checks the safety rule: for every project in `--red`
// (main-e2e projects that were red), a commit that touched a cli/core file that project loaded still selects it.
// The map's age guard is measured from the map's own `generated` time here, so an old map still replays.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CI_SHARDS, CORE_MAP_PATH, ciPlan, loadMap, select } from "./affected.mjs";
import { product } from "./core-map.mjs";

const git = (...args) =>
  execFileSync("git", args, {
    cwd: product,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

/** The first-parent commits of `ref` in the window, oldest first: [{ sha, subject, files }]. */
export function commits(since, until, ref = "origin/main") {
  const range = ["log", "--first-parent", "--format=%H%x09%s", `--since=${since}`, ...(until ? [`--until=${until}`] : []), ref];
  return git(...range)
    .trim()
    .split("\n")
    .filter(Boolean)
    .reverse()
    .map((line) => {
      const [sha, subject] = line.split("\t");
      const files = git("diff", "--no-renames", "--name-only", `${sha}^`, sha).split("\n").filter(Boolean);
      return { sha, subject, files };
    });
}

/**
 * The replay of `pushes` against `map` with and without `coreMap`. `red` are project names whose loss would be a
 * miss. Returns { pushes, fullBefore, fullAfter, causes: {file: count} (after), misses: [{ sha, project, files }] }.
 */
export function replay(pushes, coreMap, red = [], map = loadMap()) {
  const before = { ...map, coreMap: null };
  const after = {
    ...map,
    coreMap: coreMap ? { ...coreMap, generated: new Date().toISOString() } : null,
  };
  let fullBefore = 0;
  let fullAfter = 0;
  const causes = {};
  const misses = [];
  const rows = [];
  for (const push of pushes) {
    const a = ciPlan(push.files, before);
    const b = ciPlan(push.files, after);
    if (a.all) fullBefore++;
    if (b.all) {
      fullAfter++;
      const sel = select(push.files, after);
      for (const f of sel.because) causes[f] = (causes[f] ?? 0) + 1;
    }
    rows.push({
      sha: push.sha.slice(0, 9),
      subject: push.subject,
      before: a.all ? CI_SHARDS : a.shards,
      after: b.all ? CI_SHARDS : b.shards,
      summary: b.summary,
    });
    for (const project of red) {
      const loaded = coreMap?.projects?.[project]?.loaded;
      const touched = loaded ? push.files.filter((f) => loaded.includes(f)) : [];
      if (touched.length && !b.all && !b.projects.includes(project)) misses.push({ sha: push.sha.slice(0, 9), project, files: touched });
    }
  }
  return { pushes: pushes.length, fullBefore, fullAfter, causes, misses, rows };
}

function arg(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

function main(argv) {
  const mapFile = arg(argv, "--map", CORE_MAP_PATH);
  const coreMap = JSON.parse(readFileSync(mapFile, "utf8"));
  const red = (arg(argv, "--red", "") || "").split(",").filter(Boolean);
  const pushes = commits(arg(argv, "--since", "24 hours ago"), arg(argv, "--until"));
  const r = replay(pushes, coreMap, red);
  if (argv.includes("--json")) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    for (const row of r.rows) console.log(`${row.sha} ${row.before}->${row.after} shards  ${row.summary}`);
    console.log(`\nmap: ${mapFile} (sha ${coreMap.sha ?? "?"}, generated ${coreMap.generated ?? "?"})`);
    console.log(`pushes: ${r.pushes}; all ${CI_SHARDS} shards without the map: ${r.fullBefore}; with it: ${r.fullAfter}`);
    const top = Object.entries(r.causes)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 15);
    if (top.length) console.log(`still shared (pushes): ${top.map(([f, n]) => `${f} ${n}`).join(", ")}`);
    console.log(red.length ? `red projects checked: ${red.join(", ")}; misses: ${r.misses.length}` : "no --red projects given");
    for (const m of r.misses) console.log(`MISS ${m.sha} ${m.project}: ${m.files.join(", ")}`);
  }
  return r.misses.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
