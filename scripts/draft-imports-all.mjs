#!/usr/bin/env node
// The draft import boundary on every project in this repo (#515), for CI's `check` job and `npm run lint:drafts`.
//
//   node scripts/draft-imports-all.mjs [repo root]
//
// Finds every project root with an `inspa/` folder (examples/, e2e fixtures, scripts/compat fixtures, ...) and runs
// drafts' command on each (#392, `node packages/core/dist/draft-imports-cli.js <root>`): a draft imports only what
// the app could, and the app never imports a draft (master doc › MODE-Drafts › "Rules that keep drafts honest":
// "lint enforces both directions"). Prints every finding as `file:line specifier (rule: why)`, the file relative to
// the repo root, and how many roots it checked (also when that is 0). Exits 0 clean, 1 on any finding, 2 when it
// can't run (no `packages/core/dist`: run `npm run build` first; the CLI refused a root or crashed).
//
// Roots come from git (tracked files plus untracked ones that aren't ignored, so a fixture you just added counts and
// a gitignored temp copy under test-results/ doesn't); outside a git checkout it walks the folder instead.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Drafts' command, relative to the repo root. */
export const CLI = "packages/core/dist/draft-imports-cli.js";
/** The design workspace folder a project root holds (`DESIGN_DIR` in packages/core/src/design-workspace.ts). */
const DESIGN_DIR = "inspa";

/**
 * Project roots (relative to the repo root, `/` separators) that are bad on purpose and never checked. Each entry
 * names the test that needs it. Empty today: the core tests (packages/core/src/draft-imports.test.ts,
 * draft-imports-cli.test.ts) and scripts/draft-imports-all.test.mjs build their bad projects in temp folders, so
 * nothing checked in is bad on purpose. A checked-in fixture that is goes here, with its test.
 */
export const IGNORED_ROOTS = [];

/** Folders the walk (outside git) never enters: dependencies, build output, other worktrees, scratch. */
const WALK_SKIP = new Set(["node_modules", ".git", ".claude", ".inspa", ".turbo", ".next", "dist", "coverage", "test-results", "playwright-report"]);

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Every folder under `repo` that has an `inspa/` folder, from git's file list; `undefined` outside a git checkout. */
function rootsFromGit(repo) {
  const r = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0 || r.error) return undefined;
  const roots = new Set();
  for (const file of r.stdout.split("\0")) {
    if (!file) continue;
    const parts = file.split("/");
    if (parts.includes("node_modules")) continue;
    // Every `inspa` segment that is a folder (not the file name) makes its parent a candidate root.
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i] === DESIGN_DIR) roots.add(parts.slice(0, i).join("/") || ".");
    }
  }
  return [...roots].filter((root) => isDir(path.join(repo, root, DESIGN_DIR)));
}

/** The same, by walking the folder (a temp project or an export with no `.git`). */
function rootsFromWalk(repo) {
  const roots = [];
  const visit = (rel) => {
    let entries;
    try {
      entries = readdirSync(path.join(repo, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name === DESIGN_DIR) {
        roots.push(rel || ".");
        continue;
      }
      if (WALK_SKIP.has(e.name)) continue;
      visit(rel ? `${rel}/${e.name}` : e.name);
    }
  };
  visit("");
  return roots;
}

/** Every project root under `repo` with an `inspa/` folder, sorted, minus {@link IGNORED_ROOTS}. */
export function findDraftRoots(repo, ignored = IGNORED_ROOTS) {
  const found = existsSync(path.join(repo, ".git")) ? (rootsFromGit(repo) ?? rootsFromWalk(repo)) : rootsFromWalk(repo);
  const skip = new Set(ignored);
  return [...new Set(found)].filter((root) => !skip.has(root)).sort();
}

/**
 * Runs the check and returns the exit code. `argv` is `[repo root]` (default: this repo). `io.cli` overrides the
 * command's path (tests), `io.log` / `io.error` the output.
 */
export function main(argv = [], io = {}) {
  const log = io.log ?? ((l) => console.log(l));
  const error = io.error ?? ((l) => console.error(l));
  if (argv.includes("-h") || argv.includes("--help")) {
    log("Usage: node scripts/draft-imports-all.mjs [repo root]\n\nRuns the draft import boundary on every project with an inspa/ folder.");
    return 0;
  }
  const repo = path.resolve(argv[0] ?? REPO);
  const cli = io.cli ?? path.join(REPO, CLI);
  if (!existsSync(cli)) {
    error(`draft imports: ${path.relative(process.cwd(), cli) || cli} is missing; run \`npm run build\` first`);
    return 2;
  }
  const roots = findDraftRoots(repo);
  let findings = 0;
  let broken = 0;
  for (const root of roots) {
    const r = spawnSync(process.execPath, [cli, path.join(repo, root)], { encoding: "utf8" });
    const lines = (r.stdout ?? "").split("\n").filter(Boolean);
    if (r.status === 1 && lines.length) {
      findings += lines.length;
      for (const line of lines) log(root === "." ? line : `${root}/${line}`);
    } else if (r.status !== 0) {
      broken++;
      error(`draft imports: the check failed on ${root} (exit ${r.status ?? r.signal}): ${(r.stderr || r.error?.message || "").trim()}`);
    }
  }
  const where = roots.length ? `: ${roots.join(", ")}` : " (none in this tree)";
  log(`draft imports: ${roots.length} root${roots.length === 1 ? "" : "s"} with inspa/ checked${where}; ${findings} finding${findings === 1 ? "" : "s"}`);
  if (broken) return 2;
  return findings ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
