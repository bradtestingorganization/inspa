#!/usr/bin/env node
// Duration-balanced e2e shards (#1522). Playwright's `--shard=i/n` splits by test count, so one shard carried the
// slow specs (a full run's shards took 6.9, 9.2, 9.8 and 11.4 min: the slowest 1.65x the fastest). Each of ci.yml's
// e2e shards instead runs the spec files this module gives it: the planned specs (every spec for the whole suite, or
// the `--project` ones ciPlan chose, minus CI_SKIP) put greedily into `shards` bins, longest first, by the seconds in
// e2e/durations.json. Every planned spec lands in exactly one bin, and every shard computes the same bins (same
// inputs, deterministic order), so each test runs exactly once across the shards. A spec with no recorded duration
// (new, or renamed) counts as the mean of the recorded ones; a missing or unreadable durations file makes every spec
// count the same, so the split is by file count and still covers each spec once.
//
//   node e2e/shards.mjs <shard> <shards> [--project=<name> ...]   this shard's spec files, one Playwright file filter
//                                                                 per line (`/(?:^|\/)e2e\/x\.spec\.ts$/`: that file)
//
// Refresh the durations from a green full-suite run (all 4 shards did work):
//   python3 tools/ci_metrics.py --spec-durations <run id> > e2e/durations.json
// The file drifts as specs are added (9 of 127 had none five hours after it landed), so shard 1 notes on stderr which
// planned specs have no duration, as a CI ::warning:: once STALE_AT or more do (stdout stays the file filters only).
// No workflow refreshes it on its own: a PR opened with a workflow's token starts no `check` run, so it never goes
// green (compat-real-world-bump.yml); the platform lane refreshes it with the command above.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CI_SKIP } from "./affected.mjs";
import { specProjects } from "./projects.mjs";

const e2eDir = dirname(fileURLToPath(import.meta.url));

/** e2e/durations.json ({ "e2e/x.spec.ts": seconds }), or {} when it is missing or not an object of numbers. */
export function loadDurations(path = join(e2eDir, "durations.json")) {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0));
  } catch {
    return {};
  }
}

/**
 * The specs into `n` bins, longest first, each into the bin with the least seconds so far (ties: the lower bin;
 * equal durations: file name order). Returns [{ specs, seconds }] for bins 1..n. A spec missing from `durations`
 * weighs the mean of the recorded ones (1 when none is recorded).
 */
export function balance(specs, durations, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`shards must be a positive integer, got ${n}`);
  const known = Object.values(durations);
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const weight = (s) => durations[s] ?? fallback;
  const order = [...new Set(specs)].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  const bins = Array.from({ length: n }, () => ({ specs: [], seconds: 0 }));
  for (const spec of order) {
    let best = bins[0];
    for (const bin of bins) if (bin.seconds < best.seconds) best = bin;
    best.specs.push(spec);
    best.seconds += weight(spec);
  }
  for (const bin of bins) bin.specs.sort();
  return bins;
}

/** The spec files a plan runs: those of the named projects, or every spec (minus CI_SKIP) when none is named. */
export function plannedSpecs(projects, all = specProjects()) {
  const runnable = all.filter((p) => !CI_SKIP.includes(p.name));
  if (!projects.length) return runnable.map((p) => p.spec);
  const byName = new Map(all.map((p) => [p.name, p.spec]));
  const unknown = projects.filter((p) => !byName.has(p));
  if (unknown.length) throw new Error(`no spec for project ${unknown.join(", ")}`);
  return projects.map((p) => byName.get(p));
}

/** A Playwright file filter that matches this one spec file only (positional args are regular expressions). */
export const fileFilter = (spec) => `/(?:^|\\/)${spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`;

/** The planned specs with no recorded duration (each weighs the mean), sorted. */
export function unrecorded(specs, durations) {
  return [...new Set(specs)].filter((s) => !Object.hasOwn(durations, s)).sort();
}

/** At this many unrecorded specs the balance can drift visibly, so the note becomes a CI warning. */
export const STALE_AT = 5;

/** The stderr note for unrecorded specs: "" for none, a plain line below STALE_AT, a `::warning::` from it. */
export function stalenessNote(missing) {
  if (!missing.length) return "";
  const msg =
    `${missing.length} planned spec(s) have no duration in e2e/durations.json, so each counts as the mean: ` +
    `${missing.join(", ")}. Refresh: python3 tools/ci_metrics.py --spec-durations <green full-suite run id> > e2e/durations.json`;
  return missing.length >= STALE_AT ? `::warning::${msg}` : msg;
}

/** Shard `shard` of `shards` (1-based): its spec files. */
export function shardSpecs(shard, shards, projects = [], { durations = loadDurations(), all } = {}) {
  if (!Number.isInteger(shard) || shard < 1 || shard > shards) throw new Error(`shard ${shard} is not in 1..${shards}`);
  return balance(plannedSpecs(projects, all), durations, shards)[shard - 1].specs;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [shard, shards, ...rest] = process.argv.slice(2);
  const projects = rest.map((a) => {
    const m = /^--project=([\w.-]+)$/.exec(a);
    if (!m) throw new Error(`unexpected argument ${a}`);
    return m[1];
  });
  const durations = loadDurations();
  const specs = shardSpecs(Number(shard), Number(shards), projects, { durations });
  const note = Number(shard) === 1 ? stalenessNote(unrecorded(plannedSpecs(projects), durations)) : "";
  if (note) console.error(note);
  if (specs.length) console.log(specs.map(fileFilter).join("\n"));
}
