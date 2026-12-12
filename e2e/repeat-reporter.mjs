// Repeat reporter (#1738): for `npx playwright test <specs> --repeat-each N --retries 0` (.github/workflows/e2e-stress.yml),
// how many of each test's N runs passed, and the CPU throttle that was really applied (e2e/cpu-throttle.mjs logs one
// line per throttled page to $INSPA_E2E_CPU_THROTTLE_LOG). Writes repeat.json (or $INSPA_REPEAT_JSON) and, on GitHub
// Actions, a "Repeat runs" table to the job summary. It only reports: it never skips or retries anything.
//   INSPA_E2E_CPU_THROTTLE=4 npx playwright test e2e/x.spec.ts --repeat-each 20 --retries 0 --reporter=list,./e2e/repeat-reporter.mjs
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { firstLine } from "./flaky-reporter.mjs";

/** One row per test (all its repeats together): file, line, title, project, runs, passed, skipped, first error. */
export function repeatRows(suite, rootDir) {
  const rows = new Map();
  for (const test of suite.allTests()) {
    const project = test.parent?.project?.()?.name ?? "";
    const title = test.titlePath().slice(3).filter(Boolean).join(" › ");
    const file = relative(rootDir, test.location.file).split("\\").join("/");
    const key = `${project}\0${file}\0${test.location.line}\0${title}`;
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { file, line: test.location.line, title, project, runs: 0, passed: 0, skipped: 0, error: "" }));
    const outcome = test.outcome();
    if (outcome === "skipped") {
      row.skipped++;
      continue;
    }
    row.runs++;
    if (outcome === "expected" || outcome === "flaky") row.passed++;
    else if (!row.error) {
      const failed = test.results.find((r) => r.status !== "passed" && r.status !== "skipped");
      row.error = firstLine(failed?.error?.message ?? failed?.errors?.[0]?.message ?? failed?.status ?? outcome);
    }
  }
  return [...rows.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.title.localeCompare(b.title));
}

/** What the throttle log says was applied: { pages, rates } (rates: the distinct rates seen), or null with no log. */
export function throttleApplied(log) {
  if (!log || !existsSync(log)) return null;
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const rates = [...new Set(lines.map((l) => JSON.parse(l).rate))].sort((a, b) => a - b);
  return { pages: lines.length, rates };
}

/** The job summary's section: the throttle line, then one row per test with passed/runs. */
export function summaryMarkdown(rows, { asked = null, applied = null } = {}) {
  const lines = ["### Repeat runs", ""];
  if (asked === null) lines.push("CPU throttle: off.");
  else if (!applied || applied.pages === 0) lines.push(`CPU throttle: ${asked}x asked, but **no page was throttled**.`);
  else lines.push(`CPU throttle: ${applied.rates.map((r) => `${r}x`).join(", ")} applied to ${applied.pages} page(s) (asked ${asked}x).`);
  lines.push("");
  if (rows.length === 0) return `${lines.join("\n")}No tests ran.\n`;
  const total = rows.reduce((n, r) => n + r.runs, 0);
  const passed = rows.reduce((n, r) => n + r.passed, 0);
  lines.push(`${passed}/${total} runs passed across ${rows.length} test(s).`, "");
  lines.push("| Test | Project | Passed | First failure |", "| --- | --- | --- | --- |");
  const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
  for (const r of rows) {
    const passedCell = `${r.passed}/${r.runs}${r.skipped ? ` (${r.skipped} skipped)` : ""}`;
    const mark = r.passed === r.runs ? passedCell : `**${passedCell}**`;
    lines.push(`| \`${cell(r.file)}:${r.line}\` › ${cell(r.title)} | ${cell(r.project)} | ${mark} | ${cell(r.error)} |`);
  }
  return `${lines.join("\n")}\n`;
}

export default class RepeatReporter {
  onBegin(config, suite) {
    this.rootDir = config.configFile ? dirname(config.configFile) : config.rootDir;
    this.suite = suite;
  }

  onEnd() {
    if (!this.suite) return;
    const rows = repeatRows(this.suite, this.rootDir);
    const raw = String(process.env.INSPA_E2E_CPU_THROTTLE ?? "").trim();
    const asked = raw && Number(raw) > 1 ? Number(raw) : null;
    const applied = throttleApplied(process.env.INSPA_E2E_CPU_THROTTLE_LOG);
    const out = process.env.INSPA_REPEAT_JSON || "repeat.json";
    writeFileSync(out, `${JSON.stringify({ throttle: { asked, applied }, tests: rows }, null, 2)}\n`);
    const md = summaryMarkdown(rows, { asked, applied });
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
    else console.log(`\n${md}`);
  }

  printsToStdio() {
    return false;
  }
}
