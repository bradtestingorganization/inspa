#!/usr/bin/env node
// The pre-push check (#1998): ESLint and the Biome format check on the files this branch changes, in seconds, so a PR's
// own lint and format errors fail on the engineer's machine instead of in CI's `check` job (55 of 84 check reds on
// 13 Dec were exactly those).
//
//   node scripts/pre-push.mjs                  what .githooks/pre-push runs
//   node scripts/pre-push.mjs --base <rev>     compare with <rev> instead of origin/main
//   node scripts/pre-push.mjs --install        point git's core.hooksPath at .githooks (`npm ci` runs it as `prepare`)
//
// The changed files come from format-changed.mjs's `changedFiles`, the same selection CI's "format check (touched
// files)" step uses, so the hook and CI can't drift. ESLint runs with the repo's eslint.config.js on the JS/TS ones;
// Biome checks the JS/TS/JSON ones exactly as `npm run format:check` does. The rest of `npm run lint`, the raw-colour
// and e2e-sleep counts, runs too (repo-wide, ~1.5 s), so the hook covers all of CI's lint step. Skip the hook with
// `git push --no-verify`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { changedFiles, DEFAULT_BASE, ROOT, runBiome } from "./format-changed.mjs";

/** The extensions ESLint lints here (format-changed's set without JSON). */
export const LINTED = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;

const ESLINT = join(ROOT, "node_modules", "eslint", "bin", "eslint.js");
const NAME = "pre-push";

/** The non-ESLint half of `npm run lint` (package.json): repo-wide count checks, fast enough to run every push. */
export const COUNT_LINTS = ["scripts/lint-raw-hex.mjs", "scripts/lint-e2e-sleeps.mjs"];

/** Splits the branch's changed files into what ESLint lints and what Biome formats. */
export function selectFiles(files) {
  return { lint: files.filter((f) => LINTED.test(f)), format: files };
}

/** Runs ESLint (with the same content cache `npm run lint` uses) on `files`; returns its exit status and report. */
export function runEslint({ top, files }) {
  const args = [ESLINT, "--cache", "--cache-location", "node_modules/.cache/eslint/", "--cache-strategy", "content", "--no-warn-ignored", "--", ...files];
  const r = spawnSync(process.execPath, args, { cwd: top, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

function install() {
  // `prepare` also runs where there is no git checkout (a tarball install): never fail there.
  const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: ROOT, encoding: "utf8" });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return 0;
  const r = spawnSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0) console.warn(`${NAME}: could not set core.hooksPath: ${r.stderr.trim()}`);
  return 0;
}

function parseArgs(argv) {
  const opts = { install: false, base: process.env.FORMAT_BASE || DEFAULT_BASE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--install") opts.install = true;
    else if (a === "--base") opts.base = argv[++i];
    else if (a.startsWith("--base=")) opts.base = a.slice("--base=".length);
    else throw new Error(`unknown argument ${JSON.stringify(a)} (usage: pre-push.mjs [--install] [--base <rev>])`);
  }
  if (!opts.base) throw new Error("--base needs a revision");
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${NAME}: ${e.message}`);
    return 2;
  }
  if (opts.install) return install();
  if (!existsSync(ESLINT)) {
    console.warn(`${NAME}: node_modules is not installed here, skipping lint and format (run \`npm ci\`)`);
    return 0;
  }
  const started = Date.now();
  let top;
  let files;
  try {
    ({ top, files } = changedFiles({ base: opts.base }));
  } catch (e) {
    // No origin/main to compare with (a fresh clone that never fetched): don't block the push on that.
    console.warn(`${NAME}: ${e.message}; skipping lint and format`);
    return 0;
  }
  const { lint, format } = selectFiles(files);
  if (format.length === 0) {
    console.log(`${NAME}: no JS/TS/JSON files changed since ${opts.base}`);
    return 0;
  }
  let failed = false;
  if (lint.length) {
    const r = runEslint({ top, files: lint });
    if (r.status !== 0) {
      failed = true;
      console.error(`${NAME}: ESLint found problems in the files this branch changes:`);
      console.error(r.out);
      console.error(`Fix what can be fixed with:\n  npx eslint --fix ${lint.join(" ")}\n`);
    } else if (r.out) {
      console.log(r.out);
    }
  }
  for (const script of COUNT_LINTS) {
    const r = spawnSync(process.execPath, [join(ROOT, script)], { cwd: ROOT, encoding: "utf8" });
    if (r.error) throw r.error;
    if (r.status !== 0) {
      failed = true;
      console.error(`${NAME}: node ${script} failed:`);
      console.error(`${r.stdout}${r.stderr}`.trim());
      console.error("");
    }
  }
  const { unformatted, errors } = runBiome({ top, files: format });
  for (const e of errors) console.error(`${NAME}: ${e}`);
  if (unformatted.length) {
    failed = true;
    console.error(`${NAME}: ${unformatted.length} changed file(s) not formatted (Biome, biome.json):`);
    for (const f of unformatted) console.error(`  ${f}`);
    console.error("Format them with:\n  npm run format\n");
  }
  if (errors.length) failed = true;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (failed) {
    console.error(`${NAME}: push refused (${secs}s). Fix the above, commit, and push again; \`git push --no-verify\` skips this check.`);
    return 1;
  }
  console.log(`${NAME}: ${lint.length} file(s) linted, ${format.length} format-checked, all clean (${secs}s)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main());
