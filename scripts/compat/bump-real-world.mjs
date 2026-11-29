#!/usr/bin/env node
// The monthly bump of the real-world apps' pins (#229, lib/real-world-bump.mjs).
//
//   node scripts/compat/bump-real-world.mjs [--apps <list>] [--write] [--report <file.md>] [--json <file>]
//
//   --apps <list>     app names of real-world.json separated by commas (`*` matches anything), or all
//                     (the default)
//   --write           rewrite real-world.json: each app that may move gets upstream's head as its `sha`
//                     and `verified: false`. Without it, only says what would move.
//   --report <file>   also write the table there (Markdown)
//   --json <file>     also write the results there: { bump, current, held, results: [...] }
//
// It reads each app's upstream with git (ls-remote and a shallow fetch of trees), never the GitHub API.
// A held app stays at its pin: the table says why. After --write, run the bumped apps with
// `node scripts/compat/matrix.mjs --real-world <apps>` before opening the bump PR.
//
// Exit codes: 0 when it ran (held apps included), 2 for a usage or configuration error.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { loadRealWorld, REAL_WORLD_FILE, selectApps } from "./lib/real-world.mjs";
import { applyBumps, inspectApp, renderBumpReport } from "./lib/real-world-bump.mjs";

export class UsageError extends Error {}
const USAGE = "usage: node scripts/compat/bump-real-world.mjs [--apps <names|all>] [--write] [--report <file.md>] [--json <file>]";
const LIST_RE = /^(all|[a-z0-9*-]+(,[a-z0-9*-]+)*)$/;

export function parseArgs(argv) {
  const opts = { apps: ["all"], write: false, report: null, json: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${arg} needs a value\n${USAGE}`);
      return v;
    };
    if (arg === "--apps") {
      const list = value();
      if (!LIST_RE.test(list))
        throw new UsageError(`--apps takes app names separated by commas (lower-case letters, digits, "-", "*" for anything, or all), got "${list}"`);
      opts.apps = list.split(",");
    } else if (arg === "--write") opts.write = true;
    else if (arg === "--report") opts.report = value();
    else if (arg === "--json") opts.json = value();
    else if (arg === "-h" || arg === "--help") throw new UsageError(USAGE);
    else throw new UsageError(`unknown argument ${arg}\n${USAGE}`);
  }
  return opts;
}

const writeOut = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

export async function main(
  argv,
  { file = REAL_WORLD_FILE, inspect = inspectApp, log = (line) => console.error(`[bump] ${line}`), print = (text) => process.stdout.write(text) } = {},
) {
  const opts = parseArgs(argv);
  let apps;
  try {
    apps = selectApps(loadRealWorld(file), opts.apps);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const results = apps.map((app) => inspect(app, { log }));
  const report = renderBumpReport(results);
  print(`${report}\n`);
  const count = (s) => results.filter((r) => r.status === s).length;
  if (opts.report) writeOut(opts.report, `${report}\n`);
  if (opts.json) writeOut(opts.json, `${JSON.stringify({ bump: count("bump"), current: count("current"), held: count("held"), results }, null, 2)}\n`);
  if (opts.write && count("bump")) {
    writeFileSync(file, applyBumps(readFileSync(file, "utf8"), results));
    const names = results.filter((r) => r.status === "bump").map((r) => r.name);
    log(`rewrote ${file}: ${names.join(", ")}. Next: node scripts/compat/matrix.mjs --real-world ${names.join(",")}`);
  } else if (opts.write) log("nothing to bump");
  return 0;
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
