#!/usr/bin/env node
// ci.yml's `plan` job (#1687): one runner plans every e2e shard and perf, so a job with nothing to run never starts.
//
//   node e2e/ci-plan.mjs <file of changed paths, one per line>   key=value lines for $GITHUB_OUTPUT
//
// The selection is e2e/affected.mjs's, unchanged: `ciPlan` (which projects, on how many of the CI_SHARDS shards) and
// `perfPlan` (whether perf runs). This file only turns the two into the job outputs ci.yml reads:
//   shards    how many shards run (0-CI_SHARDS, 0-6); `matrix` is the e2e job's shard list, [1..shards] (JSON)
//   all       the whole suite (`projects` is then empty: one project, oneProjectRun in e2e/projects.mjs)
//   projects  `--project=<name>` arguments for the shards
//   perf      true when the perf job runs
//   summary / perf_summary   one line each, for the job summary
// Before #1687 every shard and perf ran its own plan on its own runner, and a shard the plan did not need skipped its
// steps: 31% of e2e/perf job slots on main's last 211 pushes did only that.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CI_SHARDS, ciPlan, ciPlanOutput, perfPlan } from "./affected.mjs";

/** The e2e shards that run for a plan of `shards`: [1, ..., shards] ([] for 0). */
export function shardMatrix(shards) {
  if (!Number.isInteger(shards) || shards < 0 || shards > CI_SHARDS) throw new Error(`shards must be 0-${CI_SHARDS}, got ${shards}`);
  return Array.from({ length: shards }, (_, i) => i + 1);
}

/** The plan job's outputs for these changed paths: { e2e: ciPlan, perf: perfPlan, matrix }. */
export function ciJobPlan(files, map) {
  const e2e = ciPlan(files, map);
  const perf = perfPlan(files, map);
  return { e2e, perf, matrix: shardMatrix(e2e.shards) };
}

/** ciJobPlan as `key=value` lines for $GITHUB_OUTPUT (ciPlanOutput's keys, then matrix, perf and perf_summary). */
export function ciJobPlanOutput(plan) {
  const perfSummary = plan.perf.summary.replace(/[\r\n]+/g, " ");
  return [ciPlanOutput(plan.e2e), `matrix=${JSON.stringify(plan.matrix)}`, `perf=${plan.perf.run === true}`, `perf_summary=${perfSummary}`].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // A failure exits non-zero; ci.yml then runs every shard and perf (its `plan` step's fallback).
  console.log(ciJobPlanOutput(ciJobPlan(readFileSync(process.argv[2], "utf8").split("\n"))));
}
