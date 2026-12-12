#!/usr/bin/env node
// Fixed sleeps of a second or more in the e2e specs fail lint when their count goes up (#1495).
// A fixed sleep is slow on a fast runner and flaky on a loaded one (#1131, #1147): wait for the thing itself
// (`expect(...).toBeVisible()`, `expect.poll`), and for "X is still there after N s" use the page clock helper
// `stillAfter` in e2e/clock.ts, which fast-forwards Playwright's `page.clock` instead of waiting N s of wall time.
//
// What counts: `waitForTimeout(<n>)` with a literal number n >= 1000, written plainly or with `_` separators
// (`1500`, `1_500`), in any `*.ts` file under `e2e/` (specs and helpers; not fixtures, snapshots or installed output).
// Known gaps, not counted: a computed argument (`waitForTimeout(MAX_FLIGHT_MS + 1000)`) and a hand-rolled promise
// sleep (`new Promise((r) => setTimeout(r, 1500))`). Both are a review smell all the same.
//
// The ratchet, the same rules as scripts/lint-raw-hex.mjs: `scripts/e2e-sleeps.allow.json` holds today's offenders as
// `{ "file": count }`. Lint fails when a file has more long sleeps than its count, when a file not in the list has
// any, and when a file has fewer than its count (so the list only goes down: run `node scripts/lint-e2e-sleeps.mjs
// --update` and commit the file; any lane may commit a lowered list). `--update` only lowers counts and drops files;
// it refuses while a file is over. `--update --force` writes the counts as they are: that raises a count, which only
// the platform lane does (say why on the PR).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder scanned, relative to the repo root. */
export const ROOT = "e2e";
export const ALLOW_FILE = "scripts/e2e-sleeps.allow.json";
/** A sleep this long or longer counts. */
export const MIN_MS = 1000;
const HELPER = "e2e/clock.ts";
const HINT = `wait for the state itself (expect(...).toBeVisible(), expect.poll), or for "X is still there after N s" use \`stillAfter\` from ${HELPER} (page.clock, no wall-time wait)`;

const SKIP_DIRS = new Set(["node_modules", "fixtures", "test-results", "playwright-report", "dist"]);

/** True for a file the check reads (`path` relative to the root, forward slashes). */
export function isScanned(path) {
  if (!/\.[cm]?tsx?$/.test(path) || /\.d\.ts$/.test(path)) return false;
  const parts = path.split("/");
  if (parts[0] !== ROOT) return false;
  return !parts.slice(1, -1).some((d) => d.startsWith(".") || SKIP_DIRS.has(d) || d.endsWith("-snapshots"));
}

/** Every file under `root` the check reads, sorted. */
export function scannedFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && !e.name.endsWith("-snapshots")) walk(full);
      } else if (e.isFile()) {
        const rel = relative(root, full).split(sep).join("/");
        if (isScanned(rel)) out.push(rel);
      }
    }
  };
  walk(join(root, ROOT));
  return out.sort();
}

const SLEEP = /\bwaitForTimeout\(\s*(\d[\d_]*)\s*\)/g;

/** The long sleeps in one file: `{ file, line, ms }` in reading order. */
export function scanText(file, text) {
  const out = [];
  for (const m of text.matchAll(SLEEP)) {
    const ms = Number(m[1].replaceAll("_", ""));
    if (!(ms >= MIN_MS)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    out.push({ file, line, ms });
  }
  return out;
}

/** Scans every file under `root` the check reads. */
export function scanTree(root) {
  return scannedFiles(root).flatMap((file) => scanText(file, readFileSync(join(root, file), "utf8")));
}

/** `{ file: count }` of the findings, sorted by file. */
export function countByFile(findings) {
  const out = {};
  for (const f of findings) out[f.file] = (out[f.file] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Compares the findings with the allowlist: `over` (more than allowed), `fresh` (not in the list), `under` (fewer
 * than allowed: the list must be lowered). */
export function compare(findings, allow) {
  const counts = countByFile(findings);
  const byFile = (file) => findings.filter((f) => f.file === file);
  const over = [];
  const fresh = [];
  const under = [];
  for (const [file, count] of Object.entries(counts)) {
    if (!(file in allow)) fresh.push({ file, count, findings: byFile(file) });
    else if (count > allow[file]) over.push({ file, count, allowed: allow[file], findings: byFile(file) });
  }
  for (const [file, allowed] of Object.entries(allow)) {
    const count = counts[file] ?? 0;
    if (count < allowed) under.push({ file, count, allowed });
  }
  return { counts, over, fresh, under, ok: !over.length && !fresh.length && !under.length };
}

const where = (f) => `${f.file}:${f.line}: waitForTimeout(${f.ms})`;

/** The lines a failing check prints. */
export function report({ over, fresh, under }) {
  const out = [];
  for (const { file, findings } of fresh) {
    out.push(`${file}: fixed sleeps of ${MIN_MS} ms or more in a file that had none (${HINT}):`);
    for (const f of findings) out.push(`  ${where(f)}`);
  }
  for (const { file, count, allowed, findings } of over) {
    out.push(`${file}: ${count} fixed sleeps of ${MIN_MS} ms or more, ${ALLOW_FILE} allows ${allowed} (${HINT}). The new one is among:`);
    for (const f of findings) out.push(`  ${where(f)}`);
  }
  for (const { file, count, allowed } of under) {
    out.push(
      `${file}: ${count} fixed sleeps of ${MIN_MS} ms or more, ${ALLOW_FILE} still says ${allowed}: good, now lower it with \`node scripts/lint-e2e-sleeps.mjs --update\` and commit the file (any lane may)`,
    );
  }
  return out;
}

export function readAllow(root) {
  const path = join(root, ALLOW_FILE);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

export function writeAllow(root, counts) {
  writeFileSync(join(root, ALLOW_FILE), `${JSON.stringify(counts, null, 2)}\n`);
}

/** The CLI. Returns the exit code. */
export function main(argv, { root, log = console.log, error = console.error } = {}) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  root ??= arg("--root") ?? join(dirname(fileURLToPath(import.meta.url)), "..");
  const result = compare(scanTree(root), readAllow(root));
  const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
  const summary = `${total} fixed sleeps of ${MIN_MS} ms or more in ${Object.keys(result.counts).length} files`;
  if (argv.includes("--update")) {
    if ((result.over.length || result.fresh.length) && !argv.includes("--force")) {
      for (const line of report({ ...result, under: [] })) error(line);
      error(`e2e-sleeps: not updating ${ALLOW_FILE}: --update only lowers counts. Wait for the state instead (${HELPER}).`);
      return 1;
    }
    writeAllow(root, result.counts);
    log(`e2e-sleeps: wrote ${ALLOW_FILE} (${summary})`);
    return 0;
  }
  if (!result.ok) {
    for (const line of report(result)) error(line);
    return 1;
  }
  log(`e2e-sleeps: ${summary}, none over ${ALLOW_FILE}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
