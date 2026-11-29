#!/usr/bin/env node
// Format-on-touch with Biome (#228, #8): format and check only the files a branch changes, never the whole repo.
//
// The founder's call on #8: Biome formats the files a PR touches; there is no repo-wide reformat PR, because the code
// isn't formatted consistently today and one big reformat would conflict with every PR in flight. ESLint stays the
// linter (boundary and raw-hex rules); biome.json turns Biome's linter off.
//
//   npm run format                        format the files this branch changes
//   npm run format:check                  fail when any of them is not formatted (CI's `check` job runs it)
//   npm run format:check -- --base <rev>  compare with <rev> instead of origin/main (CI: the PR's or the queue's base)
//
// "Changed" means added, copied, modified or renamed since the merge base of <rev> and HEAD, in the working tree (so
// an edit that isn't committed yet counts), plus untracked files that aren't git-ignored. Deleted files are skipped,
// and so is everything Biome doesn't format here: only JS/TS/JSON (FORMATTED below), and biome.json leaves out
// fixtures, snapshots, templates and the example apps, whose exact source text tests depend on.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DEFAULT_BASE = "origin/main";

/** The extensions Biome formats here: .js .jsx .mjs .cjs .ts .tsx .mts .cts .json .jsonc. */
export const FORMATTED = /\.(?:[cm]?js|jsx|[cm]?ts|tsx|jsonc?)$/;

/** Biome's launcher (a Node script that runs the platform binary), from this repo's node_modules. */
const BIOME = join(ROOT, "node_modules", "@biomejs", "biome", "bin", "biome");

/** Files per Biome call, so a large PR stays under the OS's argument-length limit. */
const CHUNK = 200;

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { ok: r.status === 0, out: r.stdout, err: r.stderr.trim() };
}

function gitOrThrow(args, cwd) {
  const r = git(args, cwd);
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
  return r.out;
}

const nulList = (out) => out.split("\0").filter(Boolean);

/**
 * The commit the branch is compared with: the merge base of `base` and HEAD. In a shallow clone (CI fetches the base
 * on its own, with no history between it and HEAD) there is no merge base, and the base itself is used: there it is
 * an ancestor of HEAD, so it is the merge base anyway. A base that isn't there at all is an error, never "no files".
 */
export function resolveBase(base, cwd) {
  if (!git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`], cwd).ok) {
    throw new Error(`base ${JSON.stringify(base)} is not a commit here (run \`git fetch origin\`, or pass --base <rev>)`);
  }
  const mb = git(["merge-base", base, "HEAD"], cwd);
  if (mb.ok) return mb.out.trim();
  return gitOrThrow(["rev-parse", `${base}^{commit}`], cwd).trim();
}

/** Repo-relative paths of the JS/TS/JSON files changed since `base` (see the header), sorted. */
export function changedFiles({ cwd = process.cwd(), base = DEFAULT_BASE } = {}) {
  const top = gitOrThrow(["rev-parse", "--show-toplevel"], cwd).trim();
  const from = resolveBase(base, top);
  const changed = nulList(gitOrThrow(["diff", "--name-only", "--diff-filter=ACMR", "-z", from], top));
  const untracked = nulList(gitOrThrow(["ls-files", "--others", "--exclude-standard", "-z"], top));
  const files = [...new Set([...changed, ...untracked])].filter((f) => FORMATTED.test(f) && existsSync(join(top, f)));
  return { top, base: from, files: files.sort() };
}

/**
 * Runs Biome over `files` (relative to `top`, whose biome.json applies) and returns the files it would change, or
 * with `write`, how many it changed (`written`). Files biome.json ignores are skipped silently. Anything else Biome reports (a file it can't
 * parse) is returned in `errors`.
 */
export function runBiome({ top, files, write = false }) {
  const unformatted = [];
  const errors = [];
  let written = 0;
  for (let i = 0; i < files.length; i += CHUNK) {
    const chunk = files.slice(i, i + CHUNK);
    const args = [BIOME, "format", "--reporter=json", "--max-diagnostics=none", "--no-errors-on-unmatched", "--files-ignore-unknown=true"];
    if (write) args.push("--write");
    const r = spawnSync(process.execPath, [...args, "--", ...chunk], { cwd: top, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw r.error;
    let report;
    try {
      report = JSON.parse(r.stdout);
    } catch {
      throw new Error(`biome format exited ${r.status} without a report:\n${r.stdout}${r.stderr}`);
    }
    for (const d of report.diagnostics ?? []) {
      const path = d.location?.path;
      if (d.category === "format" && path) unformatted.push(path);
      else if (d.severity === "error" || d.severity === "fatal") errors.push(`${path ?? "biome"}: ${d.message}`);
    }
    // With --write Biome reports the files it changed only as a count.
    written += report.summary?.changed ?? 0;
  }
  return { unformatted: unformatted.sort(), written, errors };
}

function parseArgs(argv) {
  const opts = { check: false, base: process.env.FORMAT_BASE || DEFAULT_BASE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") opts.check = true;
    else if (a === "--base") opts.base = argv[++i];
    else if (a.startsWith("--base=")) opts.base = a.slice("--base=".length);
    else throw new Error(`unknown argument ${JSON.stringify(a)} (usage: format-changed.mjs [--check] [--base <rev>])`);
  }
  if (!opts.base) throw new Error("--base needs a revision");
  return opts;
}

function main() {
  const name = "format-changed";
  try {
    const opts = parseArgs(process.argv.slice(2));
    const { top, files } = changedFiles({ base: opts.base });
    if (files.length === 0) {
      console.log(`${name}: no JS/TS/JSON files changed since ${opts.base}`);
      return 0;
    }
    const { unformatted, written, errors } = runBiome({ top, files, write: !opts.check });
    for (const e of errors) console.error(`${name}: ${e}`);
    if (opts.check) {
      if (unformatted.length) {
        const s = unformatted.length === 1 ? "file this branch changes is" : "files this branch changes are";
        console.error(`${name}: ${unformatted.length} ${s} not formatted (Biome, biome.json):`);
        for (const f of unformatted) console.error(`  ${f}`);
        console.error("Run `npm run format` to format them.");
        return 1;
      }
      if (errors.length) return 1;
      console.log(`${name}: ${files.length} changed file(s) checked, all formatted`);
      return 0;
    }
    console.log(`${name}: ${files.length} changed file(s) checked, ${written} reformatted`);
    return errors.length ? 1 : 0;
  } catch (e) {
    console.error(`${name}: ${e.message}`);
    return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main());
