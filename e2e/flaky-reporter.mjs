// Flake ledger, part 1 (#749): a Playwright reporter that lists every test whose final outcome is `flaky` (it failed,
// then passed on its retry; CI runs with `retries: 1`), green runs included. It writes them to flaky.json (or
// $INSPA_FLAKY_JSON) and, on GitHub Actions, adds a "Flaky (passed on retry)" section to the job summary. It only
// reports: it never skips, quarantines or retries anything. Used on CI beside `list`:
//   npx playwright test --reporter=list,./e2e/flaky-reporter.mjs
// tools/flake_ledger.py merges the flaky.json artifacts into the one ledger comment on the flaky-tests ticket.
import { appendFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";

/** First non-empty line of an error message, without ANSI colours, at most 200 characters. */
export function firstLine(message) {
  // Strips the ANSI colour codes Playwright puts in errors (built from a string: no control character in a regex literal).
  const plain = String(message ?? "").replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
  const line = plain.split("\n").find((l) => l.trim()) ?? "";
  return line.trim().slice(0, 200);
}

/** The flaky tests of a finished run, one entry each: file, line, title, project and each failed attempt's error. */
export function flakyEntries(suite, rootDir) {
  const out = [];
  for (const test of suite.allTests()) {
    if (test.outcome() !== "flaky") continue;
    const project = test.parent?.project?.()?.name ?? "";
    // titlePath() is ["", project, file, ...describes, title]; keep the describes and the title.
    const title = test.titlePath().slice(3).filter(Boolean).join(" › ");
    const errors = test.results
      .filter((r) => r.status !== "passed" && r.status !== "skipped")
      .map((r) => firstLine(r.error?.message ?? r.errors?.[0]?.message ?? r.status));
    out.push({
      file: relative(rootDir, test.location.file).split("\\").join("/"),
      line: test.location.line,
      title,
      project,
      errors,
    });
  }
  return out;
}

/** The job summary's section for these entries; it says "none" on a run without a flaky test. */
export function summaryMarkdown(entries) {
  const lines = ["### Flaky (passed on retry)", ""];
  if (entries.length === 0) return `${lines.join("\n")}None in this job.\n`;
  lines.push("| Test | Project | First attempt's error |", "| --- | --- | --- |");
  const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
  for (const e of entries) {
    lines.push(`| \`${cell(e.file)}:${e.line}\` › ${cell(e.title)} | ${cell(e.project)} | ${cell(e.errors[0] ?? "")} |`);
  }
  return `${lines.join("\n")}\n`;
}

export default class FlakyReporter {
  onBegin(config, suite) {
    // Paths relative to the config's folder (the repo root here), so `e2e/x.spec.ts` matches docs/ownership.md.
    this.rootDir = config.configFile ? dirname(config.configFile) : config.rootDir;
    this.suite = suite;
  }

  onEnd() {
    if (!this.suite) return;
    const entries = flakyEntries(this.suite, this.rootDir);
    const out = process.env.INSPA_FLAKY_JSON || "flaky.json";
    writeFileSync(out, `${JSON.stringify({ flaky: entries }, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(entries));
    if (entries.length) console.log(`\n${entries.length} flaky test(s) passed only on retry; listed in ${out}`);
  }

  printsToStdio() {
    return false;
  }
}
