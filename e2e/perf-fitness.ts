// How the speed-budget specs judge a metric (#1601): perf.spec.ts, canvas-perf.spec.ts, startup-perf.spec.ts.
//
// These specs hold wall-clock times to a budget on a machine that is often busy (one Mac that is also the
// CI runner and runs agents), and a busy machine made them fail on changes that slowed nothing. The rules:
//   - A budget is never scaled or loosened. A metric is judged by the MEDIAN of an odd number of rounds
//     (`rounds` in e2e/perf-budgets.json) against the budget as written plus `tolerance` (20%, #4: the noise
//     of a GitHub-hosted runner), and the perf projects get no retry: a pass is a pass of the median, not
//     the best of several tries. The table shows the budget as written and the line it fails at.
//   - Whether the machine is fit to measure on is decided outside the page and outside the product, before,
//     between and after a metric's rounds: the operating system's load average per core, and a fixed
//     pure-CPU benchmark in a Node worker, against a reference recorded on a quiet machine (`fitness` in
//     e2e/perf-budgets.json, with the date and the load at the time). A product regression cannot move either.
//   - Within budget is a pass (a busy machine only makes things slower). Over budget on a fit machine is a
//     failure. Over budget on a busy machine is "perf not measured: machine busy": the test is SKIPPED,
//     never passed, and that line is what the merge train reports.
// The rules themselves are pure functions in e2e/perf-stats.mjs, with unit tests.
import { appendFileSync, readFileSync } from "node:fs";
import os from "node:os";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import { test, type TestInfo } from "@playwright/test";
import { product } from "./helpers";
import { allowedMs, finalVerdict, type Fitness, fitness, type FitnessLimits, median, NOT_MEASURED, type Reading, roundsVerdict } from "./perf-stats.mjs";

interface Config {
  /** Rounds per metric (odd): the median of them is judged. */
  rounds: number;
  /** Share of a budget (0.2 = 20%) a metric may go over before it fails, for CI runner noise (#4). */
  tolerance?: number;
  fitness: FitnessLimits & { benchRuns: number };
}
export const config = JSON.parse(readFileSync(join(product, "e2e", "perf-budgets.json"), "utf8")) as Config;

// The benchmark: a fixed number of integer multiply-adds, nothing else. It runs in its own thread, so
// neither the page nor this process's event loop is part of what it times. The first run warms the JIT.
const BENCH = `
const { parentPort, workerData } = require("node:worker_threads");
const once = () => {
  const t = performance.now();
  let x = 1;
  for (let i = 0; i < 40000000; i++) x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  return [performance.now() - t, x][0];
};
once();
parentPort.postMessage(Array.from({ length: workerData }, once));
`;

/** The fixed CPU benchmark, ms: the median of `benchRuns` runs in a Node worker. */
export function benchmark(): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(BENCH, { eval: true, workerData: config.fitness.benchRuns });
    worker.once("message", (times: number[]) => resolve(Math.round(median(times) * 10) / 10));
    worker.once("error", reject);
  });
}

export type MachineReading = Reading & Fitness;

/** One reading of the machine, and whether it is fit to measure on. */
export async function readMachine(): Promise<MachineReading> {
  const reading = { loadPerCore: Math.round((os.loadavg()[0]! / os.cpus().length) * 100) / 100, benchMs: await benchmark() };
  return { ...reading, ...fitness(reading, config.fitness) };
}

export interface Metric {
  key: string;
  label: string;
  /** ms, as written in the budget file. Never scaled. */
  budget: number;
  slack?: number;
  /** false: reported in the table, never fails or skips the run. */
  enforce?: boolean;
  /** What the numbers count when it is not ms (`hoverFrames` counts animation frames, #416); shown after each one. */
  unit?: string;
}
/** What a round leaves besides its value (#416): `line` is printed after the table, `data` goes to perf-rounds.json. */
export interface RoundDetail {
  line: string;
  data?: unknown;
}
export interface Result extends Metric {
  /** Each round's statistic (a p95 or a median), ms. */
  rounds: number[];
  /** Per round, when a round's sample left one (the long-task rows: which script ran in the longest task); else null. */
  details?: (RoundDetail | null)[];
  /** The machine before the first round, between rounds and after the last. */
  machine: MachineReading[];
  verdict: "ok" | "over" | "unmeasured";
}

/** The most `metric` may read before it fails: budget + slack, plus the tolerance (#4). */
const limitOf = (metric: Metric) => allowedMs(metric.budget, metric.slack ?? 0, config.tolerance ?? 0);

/** A round with no samples can never be within budget. */
const roundValue = (r: { value: number; samples: number }) => (r.samples > 0 ? r.value : Infinity);

/** The verdict on rounds measured by the caller (startup-perf measures all its phases in one round). */
export function judge(metric: Metric, rounds: number[], machine: MachineReading[]): Result {
  const v = roundsVerdict(rounds, limitOf(metric), config.rounds);
  if (v === "again") throw new Error(`${metric.key}: ${rounds.length} round(s) do not decide the median of ${config.rounds}`);
  return { ...metric, rounds, machine, verdict: finalVerdict(v, machine) };
}

/**
 * Measure one metric: rounds of `sample` (which returns the statistic to judge and how many samples it is
 * made of) until the median of `rounds` is decided, with a reading of the machine before, between and
 * after them. A metric that is not enforced gets one round.
 */
export async function measureMetric(metric: Metric, sample: () => Promise<{ value: number; samples: number; detail?: RoundDetail }>): Promise<Result> {
  const total = metric.enforce === false ? 1 : config.rounds;
  const limit = limitOf(metric);
  const rounds: number[] = [];
  const details: (RoundDetail | null)[] = [];
  const machine = [await readMachine()];
  do {
    const r = await sample();
    rounds.push(roundValue(r));
    details.push(r.detail ?? null);
    machine.push(await readMachine());
  } while (roundsVerdict(rounds, limit, total) === "again");
  const verdict = finalVerdict(roundsVerdict(rounds, limit, total) as "ok" | "over", machine);
  return { ...metric, rounds, ...(details.some(Boolean) ? { details } : {}), machine, verdict };
}

/** The rounds' details, one line each, for after the table ("" when no round left one). */
export function detailsBlock(results: Result[]): string {
  const lines = results.flatMap((r) =>
    (r.details ?? []).flatMap((d, i) =>
      d ? [`- ${r.label}, round ${i + 1} (${Math.round(r.rounds[i]! * 10) / 10}${r.unit ? ` ${r.unit}` : " ms"}): ${d.line}`] : [],
    ),
  );
  return lines.length ? `Longest tasks, by round (#416):\n${lines.join("\n")}` : "";
}

export function resultsTable(results: Result[]): string {
  const word = (r: Result) => {
    if (r.verdict === "ok") return "ok";
    if (r.enforce === false) return r.verdict === "over" ? "over (not enforced)" : "not measured (not enforced)";
    return r.verdict === "over" ? "OVER" : "NOT MEASURED: machine busy";
  };
  const busy = (r: Result) => [...new Set(r.machine.flatMap((m) => m.why))];
  const n = (r: Result, v: number | string) => (r.unit ? `${v} ${r.unit}` : `${v}`);
  return [
    "| metric | rounds ms | median ms | budget ms | fails over ms | machine (load per core; CPU benchmark ms) | |",
    "|---|---|---|---|---|---|---|",
    ...results.map(
      (r) =>
        `| ${r.label} | ${n(r, r.rounds.join(", "))} | ${n(r, median(r.rounds))} | ${n(r, `${r.budget}${r.slack ? ` + ${r.slack}` : ""}`)} | ${n(r, limitOf(r))} | ${busy(r).length ? `BUSY: ${busy(r).join("; ")}` : "fit"} (${r.machine.map((m) => `${m.loadPerCore}; ${m.benchMs}`).join(" / ")}) | ${word(r)} |`,
    ),
  ].join("\n");
}

/**
 * Print and attach the table, then: fail when an enforced metric is over on a fit machine; otherwise,
 * when an enforced metric is over on a busy machine, print the "perf not measured: machine busy" line
 * and skip the test (a skip is not a pass, and the line is what the merge train reports); otherwise pass.
 */
export async function conclude(title: string, results: Result[], info: TestInfo): Promise<void> {
  const table = resultsTable(results);
  // The details go after the table, never in it: the baselines on #416 are pulled from the table's rows.
  const details = detailsBlock(results);
  console.log(`${title}\n${table}${details ? `\n\n${details}` : ""}`);
  // On GitHub Actions the table also goes to the job summary (#4), so the numbers are on the run's page.
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `### ${title} ${basename(info.file)}\n\n${table}\n\n${details ? `${details}\n\n` : ""}`);
  await info.attach("perf-budgets.md", { body: table, contentType: "text/markdown" });
  await info.attach("perf-rounds.json", { body: JSON.stringify(results, null, 2), contentType: "application/json" });
  const enforced = results.filter((r) => r.enforce !== false);
  const over = enforced.filter((r) => r.verdict === "over");
  if (over.length) throw new Error(`${title} over budget: ${over.map((r) => r.key).join(", ")}\n${table}`);
  const unmeasured = enforced.filter((r) => r.verdict === "unmeasured");
  if (!unmeasured.length) return;
  const line = `${NOT_MEASURED} (${basename(info.file, ".spec.ts")}: ${unmeasured.map((r) => `${r.key} ${median(r.rounds)} ${r.unit ?? "ms"} over ${r.budget}`).join(", ")})`;
  console.log(`\n!!!!!!!! SPEED BUDGETS NOT CHECKED !!!!!!!!\n${line}\n`);
  info.annotations.push({ type: "perf-not-measured", description: line });
  test.skip(true, line);
}
