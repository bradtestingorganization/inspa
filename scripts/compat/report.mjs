#!/usr/bin/env node
// One table from many runs: node scripts/compat/report.mjs [dir] (default scripts/compat/.results).
// Reads every result.json under the folder and prints a Markdown table, a row per fixture, mode and browser.
// Exit code 1 when any run's outcome was not the expected one.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderTable } from "./lib/result.mjs";
import { appendFileSync, writeFileSync } from "node:fs";
import { findFixtures, loadBudgets, planMatrix, renderPlan } from "./lib/matrix.mjs";
import { buildReport, flipMarker, HISTORY_FILE, historyFile, readHistory } from "./lib/trend.mjs";
import { staleIssueBody, webkitOnly } from "./lib/webkit-only.mjs";
import { collectRenderDiffs, webkitOnlyDifferences } from "./lib/render-diff.mjs";

/** Every result.json under `dir`, parsed, sorted by fixture then mode. */
export function collectResults(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(d, entry.name));
      else if (entry.name === "result.json") out.push(JSON.parse(readFileSync(join(d, entry.name), "utf8")));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort(
    (a, b) => a.fixture.localeCompare(b.fixture) || a.mode.localeCompare(b.mode) || (a.browser ?? "chromium").localeCompare(b.browser ?? "chromium"),
  );
}

// The matrix report (#1459): node scripts/compat/report.mjs [dir] --trend [--previous <dir>] [--budgets <file>]
//   [--summary <file>] [--regressions <file>] [--flips <file>] [--issues <file>] [--gate <file>]
//   [--history <file>], or --dry-run.
// One row per fixture, mode and browser: React version, first-selectable time, accuracy (n of 20),
// direct edit, outcome, and what changed since the run in --previous. With <dir>/matrix.json (written
// by matrix.mjs) a planned cell without a result is a row too. Exit code 1 when a required cell or
// check regressed past the budgets (--budgets, default scripts/compat/budgets.json); an expected
// failure that now passes, or a cell excused in the budgets that now passes, is listed so its mark can
// come off, and fails nothing; so is what the last full run had and this one has not. A file of
// either run that cannot be read is left out and named, never fatal. --dry-run starts nothing and
// writes nothing: it prints the plan of the full matrix, checks budgets.json against it, and the
// table of whatever results exist.
// Both end with the WebKit-only bugs (#223, lib/webkit-only.mjs): each open one with its age, and
// the verdict of gate 10 (none older than a week). Each WebKit-only difference of the render-diff
// checks (#225, the section above it) is one of them. --issues is the open `webview-rendering` issues as
// the GitHub REST API returns them (the workflow fetches them; the report itself never goes to the
// network); without it, or when it cannot be read, only the WebKit cells are counted and the section
// says so. A cell's age comes from the trend history: the last full run's `not-passing-since.json`
// in --previous (lib/trend.mjs); --history <file> writes this run's, for the next run. --gate <file>
// is written only when gate 10 is broken: the body of the issue that says so. The verdict never
// changes the exit code.

/**
 * Every result.json and check.json under a folder, read without trusting it: a file that is not JSON,
 * or not a result (no `fixture` and `mode` strings) or not a check (no `id`), is left out and named
 * in `unreadable`. A results folder is an artifact from another run; a bad one must cost a row, not
 * the report.
 */
export function readRun(dir) {
  const results = [];
  const checks = [];
  const unreadable = [];
  if (!dir || !existsSync(dir)) return { results, checks, unreadable, exists: false };
  const parse = (file) => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
  };
  const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const file = join(d, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name === "result.json") {
        const r = parse(file);
        if (isObject(r) && typeof r.fixture === "string" && typeof r.mode === "string" && (r.browser === undefined || typeof r.browser === "string"))
          results.push(r);
        else unreadable.push(relative(dir, file));
      } else if (entry.name === "check.json") {
        const c = parse(file);
        if (isObject(c) && typeof c.id === "string") checks.push(c);
        else unreadable.push(relative(dir, file));
      }
    }
  };
  walk(dir);
  results.sort((a, b) => a.fixture.localeCompare(b.fixture) || a.mode.localeCompare(b.mode));
  checks.sort((a, b) => a.id.localeCompare(b.id));
  return { results, checks, unreadable: unreadable.sort(), exists: true };
}

/** Every check.json under `<dir>/_checks`, parsed, sorted by id. */
export function collectChecks(dir) {
  const root = join(dir, "_checks");
  if (!existsSync(root)) return [];
  const out = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = join(root, entry.name, "check.json");
    if (entry.isDirectory() && existsSync(file)) out.push(JSON.parse(readFileSync(file, "utf8")));
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** A parsed JSON file, or null when it is missing or not JSON. */
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
/** An ISO time from a value of another run's file, or null. */
const instantOf = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/** `<dir>/matrix.json` (what the run was meant to do), or null when the folder has none or it is unreadable. */
export function readMatrix(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "matrix.json"), "utf8"));
  } catch {
    return null;
  }
}

const TREND_FLAGS = ["--trend", "--dry-run", "--previous", "--budgets", "--summary", "--regressions", "--flips", "--issues", "--gate", "--history"];
export const isTrendRun = (argv) => argv.some((arg) => TREND_FLAGS.includes(arg));

export function parseTrendArgs(argv) {
  const opts = {
    dir: null,
    previous: null,
    budgets: null,
    summary: null,
    regressions: null,
    flips: null,
    issues: null,
    gate: null,
    history: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--trend") continue;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--previous") opts.previous = value();
    else if (arg === "--budgets") opts.budgets = value();
    else if (arg === "--summary") opts.summary = value();
    else if (arg === "--regressions") opts.regressions = value();
    else if (arg === "--flips") opts.flips = value();
    else if (arg === "--issues") opts.issues = value();
    else if (arg === "--gate") opts.gate = value();
    else if (arg === "--history") opts.history = value();
    else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
    else if (opts.dir) throw new Error(`one results folder per report (got "${opts.dir}" and "${arg}")`);
    else opts.dir = arg;
  }
  return opts;
}

/** Budget keys that name no cell of the full matrix: a typo there would switch a budget off without a word. */
export function unknownBudgetCells(budgets, plan) {
  const ids = new Set(plan.cells.map((c) => c.id));
  const pairs = new Set(plan.cells.map((c) => `${c.fixture}/${c.mode}`));
  return Object.keys(budgets.cells ?? {}).filter((key) => !(key.split("/").length === 3 ? ids.has(key) : pairs.has(key)));
}

/**
 * The issue list of --issues: `{ issues }`, or `{ issues: null, unread }` saying why there is none. A
 * file that is missing (the fetch failed) or not a JSON list costs the issues' share of the count,
 * never the report.
 */
export function readIssues(file) {
  if (!file) return { issues: null, unread: "no issue list was given (--issues)" };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { issues: null, unread: `the issue list could not be read (${file})` };
  }
  return Array.isArray(parsed) ? { issues: parsed } : { issues: null, unread: `the issue list is not a JSON list (${file})` };
}

const fence = "```";
const tail = (text, lines) =>
  String(text ?? "")
    .trimEnd()
    .split("\n")
    .slice(-lines)
    .join("\n");

/** The matrix report. Returns the exit code: 0, 1 (a required cell regressed) or 2 (usage, or nothing to report). */
export function trendMain(
  argv,
  {
    out = (text) => console.log(text),
    err = (text) => console.error(text),
    defaultDir = join(dirname(fileURLToPath(import.meta.url)), ".results"),
    root = undefined,
    now = () => new Date(),
  } = {},
) {
  let opts;
  let budgets;
  try {
    opts = parseTrendArgs(argv);
    budgets = opts.budgets ? loadBudgets(opts.budgets) : root ? loadBudgets(join(root, "scripts", "compat", "budgets.json")) : loadBudgets();
  } catch (e) {
    err(e.message);
    return 2;
  }
  const dir = opts.dir ?? defaultDir;
  const current = readRun(dir);
  const results = current.results;
  const matrix = readMatrix(dir);

  if (opts.dryRun) {
    let plan;
    try {
      plan = planMatrix({ fixtures: root ? findFixtures(root) : findFixtures(), budgets, ...(root ? { root } : {}) });
    } catch (e) {
      err(e.message);
      return 2;
    }
    out(renderPlan(plan, budgets));
    const unknown = unknownBudgetCells(budgets, plan);
    if (unknown.length) {
      err(`budgets.json names ${unknown.length} cell(s) that no fixture has: ${unknown.join(", ")}`);
      return 2;
    }
    if (plan.unknownOverrides.length) {
      err(`budgets.json sets \`required\` for ${plan.unknownOverrides.length} check(s) the harness does not have: ${plan.unknownOverrides.join(", ")}`);
      return 2;
    }
    if (results.length)
      out(
        `\nThe results under ${dir}:\n\n${buildReport({ results, budgets, plan: matrix?.plan ?? null, checks: current.checks, hadPreviousRun: false }).markdown}`,
      );
    // The WebKit-only bugs over the full plan of this checkout and whatever results (and render-diffs) exist.
    const { differences, notShot } = webkitOnlyDifferences(collectRenderDiffs(dir));
    out(`\n${webkitOnly({ results, plan, budgets, at: now().toISOString(), differences, notShot, ...readIssues(opts.issues) }).markdown}`);
    out("\ndry run: nothing was started and nothing was written");
    return 0;
  }

  if (results.length === 0 && current.checks.length === 0 && !matrix) {
    err(`no result.json and no matrix.json under ${dir}${current.unreadable.length ? ` (${current.unreadable.length} file(s) unreadable)` : ""}`);
    return 2;
  }
  const before = opts.previous ? readRun(opts.previous) : { results: [], checks: [], unreadable: [], exists: false };
  const previous = before.results;
  const previousChecks = before.checks;
  const hadPreviousRun = previous.length > 0 || previousChecks.length > 0;
  // What the "Since last run" column compares with, said above the table.
  const compared = !opts.previous
    ? "Compared with: nothing (no previous run given)."
    : !before.exists || (!hadPreviousRun && !before.unreadable.length)
      ? "Compared with: nothing (no previous run)."
      : !hadPreviousRun
        ? `Compared with: nothing. The previous run could not be read (${before.unreadable.length} file(s) unreadable: ${before.unreadable.slice(0, 5).join(", ")}).`
        : `Compared with: the previous run (${previous.length} cell(s), ${previousChecks.length} check(s)${before.unreadable.length ? `; ${before.unreadable.length} file(s) of it unreadable and left out: ${before.unreadable.slice(0, 5).join(", ")}` : ""}).`;
  const headNotes = [
    compared,
    ...(current.unreadable.length
      ? [`This run: ${current.unreadable.length} file(s) unreadable and left out: ${current.unreadable.slice(0, 5).join(", ")}.`]
      : []),
  ];
  const report = buildReport({
    results,
    previous,
    hadPreviousRun,
    budgets,
    plan: matrix?.plan ?? null,
    full: Boolean(matrix?.full),
    checks: current.checks,
    previousChecks,
    notes: headNotes,
  });
  const commit = matrix?.environment?.commit ?? results[0]?.environment?.commit ?? "unknown";
  const notes = [
    ...(matrix?.notes ?? []),
    ...(matrix?.stopped ? [matrix.stopped] : []),
    ...(matrix && !matrix.full ? ["a part of the matrix, not all of it"] : []),
  ];
  const body = [report.markdown, ...(notes.length ? ["", ...notes.map((n) => `- ${n}`)] : [])].join("\n");
  const at = instantOf(matrix?.startedAt) ?? now().toISOString();
  // The render-diff checks' WebKit-only differences (#225): each counts as a WebKit-only bug of gate 10.
  const renderDiffs = webkitOnlyDifferences(collectRenderDiffs(dir));
  const gate = webkitOnly({
    results,
    plan: matrix?.plan ?? null,
    budgets,
    partial: Boolean(matrix && !matrix.full),
    at,
    history: opts.previous ? readHistory(readJson(join(opts.previous, HISTORY_FILE))) : {},
    previous,
    previousAt: opts.previous ? instantOf(readMatrix(opts.previous)?.startedAt) : null,
    differences: renderDiffs.differences,
    notShot: renderDiffs.notShot,
    previousDifferences: opts.previous ? webkitOnlyDifferences(collectRenderDiffs(opts.previous)).differences : [],
    ...readIssues(opts.issues),
  });
  out(`${body}\n\n${renderDiffs.markdown}\n\n${gate.markdown}`);

  if (opts.summary)
    appendFileSync(
      opts.summary,
      `## Compat matrix at \`${commit}\`: ${report.ok ? "no required cell regressed" : `${report.regressions.length} regressed`}\n\n${body}\n\n${renderDiffs.markdown}\n\n${gate.markdown}\n`,
    );
  if (opts.gate && !gate.holds) writeFileSync(opts.gate, staleIssueBody(gate, commit));
  if (opts.history) writeFileSync(opts.history, `${JSON.stringify(historyFile(gate.history, at), null, 2)}\n`);
  if (opts.regressions && !report.ok) {
    const lines = [body, ""];
    for (const r of report.regressions.filter((x) => x.log).slice(0, 3))
      lines.push(`<details><summary>${r.id}: the end of its output</summary>`, "", fence, tail(r.log, 25), fence, "", "</details>", "");
    writeFileSync(opts.regressions, lines.join("\n"));
  }
  if (opts.flips && (report.unexpectedPasses.length || report.waivedPasses.length)) {
    const lines = [
      flipMarker(report.unexpectedPasses, report.waivedPasses),
      `At \`${commit}\` these passed although they are marked as failing. Take each mark off, and close the ticket if nothing else holds it open.`,
    ];
    if (report.unexpectedPasses.length) {
      lines.push("", 'Marked `expected: "fail"` in the fixture\'s `compat.json` (take `expected` and `ticket` off the mode):');
      for (const u of report.unexpectedPasses)
        lines.push(`- \`${u.id}\`${u.ticket ? ` (#${u.ticket})` : ""}${u.path ? `: \`${u.path}/compat.json\`, \`modes.${u.mode}\`` : ""}`);
    }
    if (report.waivedPasses.length) {
      lines.push("", "Marked `required: false` in `scripts/compat/budgets.json` (delete the entry):");
      for (const w of report.waivedPasses) lines.push(`- \`${w.id}\`${w.ticket ? ` (#${w.ticket})` : ""}: \`${w.key}\``);
    }
    writeFileSync(opts.flips, `${lines.join("\n")}\n`);
  }
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (isTrendRun(process.argv.slice(2))) process.exit(trendMain(process.argv.slice(2)));
  const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".results");
  const results = collectResults(dir);
  if (results.length === 0 && collectRenderDiffs(dir).records.length === 0) {
    console.error(`no result.json under ${dir}`);
    process.exit(2);
  }
  console.log(renderTable(results));
  const diffs = collectRenderDiffs(dir);
  if (diffs.records.length || diffs.unreadable.length) console.log(`\n${webkitOnlyDifferences(diffs).markdown}`);
  // A run in a browser its fixture does not require (`required: false`) is in the table and fails nothing.
  process.exit(results.every((r) => r.ok || r.required === false) ? 0 : 1);
}
