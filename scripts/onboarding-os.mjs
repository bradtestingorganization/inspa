#!/usr/bin/env node
// Install to first change on macOS, Windows and Linux (#1611, ON-9; master doc › PM-Specs-ON). The helper of
// .github/workflows/onboarding-os.yml. It measures nothing itself: the phases, budgets and verdicts are ON-6's
// e2e/first-change.spec.ts (a direct edit) and ON-8's e2e/first-accepted.spec.ts (#1530: a fake-agent prompt landed
// and accepted). This reads what those specs report on each OS and puts it side by side.
//
//   node scripts/onboarding-os.mjs profile --root <dir> [--github-env <file>]
//       A fresh profile whose path has spaces and a non-ASCII user name (`<root>/Users/Zoë Ångström-Øster`), and the
//       environment that makes it the test step's own: TMPDIR/TEMP/TMP (the launcher's INSPA_CONFIG_DIR is made
//       under the temp folder, e2e/launcher-helpers.ts), and on Windows USERPROFILE, APPDATA and LOCALAPPDATA too.
//       PLAYWRIGHT_BROWSERS_PATH and INSPA_COMPAT_CACHE stay where the job installed them. Appended to
//       `--github-env` (GITHUB_ENV) when given, else printed.
//   node scripts/onboarding-os.mjs collect --report <playwright.json> --os <name> --runs-on <text> --out <file.json>
//       One OS's results from Playwright's JSON report: per spec and stack, the test's outcome and its phase times
//       (the `timing` annotation both specs write).
//   node scripts/onboarding-os.mjs summary --dir <folder of collect outputs> --out <file.md> [--bug <file.md>]
//       One table for every OS: outcome, phase times and total per stack. `--bug` writes the body of the lane bug
//       when any OS is red (nothing when all are green).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * ON-6 and ON-8's specs, by Playwright project (e2e/projects.mjs names a project after its file). Their phases are
 * not repeated here: a table's columns are the keys of the `timing` annotation the spec wrote, in its order.
 */
export const SPECS = {
  "first-change": { label: "direct edit (ON-6)" },
  "first-accepted": { label: "prompt accepted (ON-8)" },
};

/** A user name with a space and letters outside ASCII, the way a real Windows profile can be named. */
export const PROFILE_USER = "Zoë Ångström-Øster";

/** The environment for a profile under `root` on `os` (`process.platform`). */
export function profileEnv(root, os = platform(), keep = {}) {
  const sep = os === "win32" ? "\\" : "/";
  const home = [root, "Users", PROFILE_USER].join(sep);
  const temp = os === "win32" ? [home, "AppData", "Local", "Temp"].join(sep) : [home, "tmp"].join(sep);
  const env = { INSPA_E2E_PROFILE: home, TMPDIR: temp, TEMP: temp, TMP: temp };
  if (os === "win32") {
    Object.assign(env, { USERPROFILE: home, APPDATA: [home, "AppData", "Roaming"].join(sep), LOCALAPPDATA: [home, "AppData", "Local"].join(sep) });
  }
  // What the job installed before the profile changed: the browsers and the Next 16 fixture's install cache.
  if (keep.browsers) env.PLAYWRIGHT_BROWSERS_PATH = keep.browsers;
  if (keep.compatCache) env.INSPA_COMPAT_CACHE = keep.compatCache;
  return env;
}

/** Playwright's default browser folder on this machine (before the profile moves it). */
function browsersPath(os = platform()) {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (os === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright");
  if (os === "darwin") return join(homedir(), "Library", "Caches", "ms-playwright");
  return join(homedir(), ".cache", "ms-playwright");
}

/** Every test in a Playwright JSON report, with the titles of the suites around it. */
function* testsOf(suites, path = []) {
  for (const suite of suites ?? []) {
    const here = suite.title ? [...path, suite.title] : path;
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) yield { title: [...here, spec.title], spec, test };
    yield* testsOf(suite.suites, here);
  }
}

/** The phase times a test reported (`timing` annotation: `<stack> {"launch":…,"total":…}`), or null. */
export function timingOf(test) {
  const all = [...(test.annotations ?? []), ...(test.results ?? []).flatMap((r) => r.annotations ?? [])];
  const a = all.find((x) => x.type === "timing" && typeof x.description === "string");
  if (!a) return null;
  const at = a.description.indexOf("{");
  try {
    return JSON.parse(a.description.slice(at));
  } catch {
    return null;
  }
}

/**
 * Outcome of one test, in words a summary can show: `passed`, `expected failure` (the spec marked it test.fail, e.g.
 * #1586), `skipped` (a busy machine: perf-fitness never passes a phase it could not judge), `failed` or `flaky`.
 */
export function outcomeOf(test) {
  const last = test.results?.at(-1);
  if (test.status === "skipped") return "skipped";
  if (test.status === "flaky") return "flaky";
  if (test.status === "unexpected") return "failed";
  if (test.expectedStatus === "failed") return "expected failure";
  return last?.status === "skipped" ? "skipped" : "passed";
}

/** The first error of a red test, one line. */
function errorOf(test) {
  const e = (test.results ?? []).flatMap((r) => r.errors ?? (r.error ? [r.error] : []))[0];
  return e?.message
    ? (stripVTControlCharacters(String(e.message))
        .split("\n")
        .find((l) => l.trim()) ?? "")
    : "";
}

/** Why a test is an expected failure: the description the spec gave `test.fail` (e.g. "#1586: …"). */
function expectedWhy(test) {
  const all = [...(test.annotations ?? []), ...(test.results ?? []).flatMap((r) => r.annotations ?? [])];
  return all.find((x) => x.type === "fail" && x.description)?.description ?? "";
}

/** One OS's rows from a Playwright JSON report. */
export function collect(report, os, runsOn) {
  const rows = [];
  for (const { title, test } of testsOf(report.suites)) {
    if (!SPECS[test.projectName]) continue;
    // The describe block is the stack's key (`vite`, `next16`), the title's last part the test.
    const stack = title.length >= 2 ? title[title.length - 2] : title[0];
    const outcome = outcomeOf(test);
    rows.push({
      spec: test.projectName,
      stack,
      outcome,
      ms: timingOf(test),
      error: outcome === "failed" ? errorOf(test) : outcome === "expected failure" ? expectedWhy(test) : "",
    });
  }
  return { os, runsOn, rows };
}

const RED = new Set(["failed", "flaky"]);

/** Whether an OS's results are red: a failed or flaky test, or no test of ON-6's and ON-8's specs ran at all. */
export function isRed(result) {
  return result.missing === true || result.rows.length === 0 || result.rows.some((r) => RED.has(r.outcome));
}

/** The run summary: one table per spec, a row per OS and stack, a column per phase. */
export function summaryMarkdown(results, { runUrl = "" } = {}) {
  const out = ["## Install to first change on every OS (#1611, ON-9)", ""];
  if (runUrl) out.push(`Run: ${runUrl}`, "");
  out.push("| OS | runs on | result |", "| --- | --- | --- |");
  for (const r of results)
    out.push(`| ${r.os} | ${r.runsOn ?? "-"} | ${r.missing ? "no results (the job ended before the report)" : isRed(r) ? "**red**" : "green"} |`);
  out.push("");
  for (const [spec, { label }] of Object.entries(SPECS)) {
    const rows = results.flatMap((r) => (r.rows ?? []).filter((x) => x.spec === spec).map((x) => ({ os: r.os, ...x })));
    if (rows.length === 0) continue;
    const phases = [...new Set(rows.flatMap((x) => Object.keys(x.ms ?? {})))].filter((p) => p !== "total");
    out.push(`### ${label}: e2e/${spec}.spec.ts, ms per phase`, "");
    const cols = [...phases, "total"];
    out.push(`| OS | stack | outcome | ${cols.join(" | ")} |`, `| --- | --- | --- | ${cols.map(() => "---:").join(" | ")} |`);
    for (const x of rows) out.push(`| ${x.os} | ${x.stack} | ${x.outcome} | ${cols.map((p) => x.ms?.[p] ?? "-").join(" | ")} |`);
    const why = rows.filter((x) => x.error);
    if (why.length) out.push("", ...why.map((x) => `- ${x.os} ${x.stack}: ${x.error.slice(0, 300)}`));
    out.push("");
  }
  out.push(
    "Budgets per phase: e2e/first-change-budget.json (ON-6) and e2e/first-accepted-budget.json (ON-8), held on Linux, where they were measured; macOS and Windows report them and are held to the total; " +
      "a phase over budget fails only on a machine that read fit (e2e/perf-fitness.ts), so a busy runner shows `skipped`, never green. " +
      "`expected failure` is a test the spec marks as waiting on a named ticket.",
  );
  return `${out.join("\n")}\n`;
}

/** The lane bug's body when any OS is red, else "". */
export function bugMarkdown(results, { runUrl = "", sha = "" } = {}) {
  const red = results.filter(isRed);
  if (red.length === 0) return "";
  const lines = [
    `**Install to first change is red on ${red.map((r) => r.os).join(", ")}**${sha ? ` at \`${sha.slice(0, 7)}\`` : ""}${runUrl ? ` ([run](${runUrl}))` : ""}.`,
    "",
    "The failing tests' logs are in the run's `onboarding-os-<os>` artifacts (Playwright report, test-results with traces) and in each job's log.",
    "",
    summaryMarkdown(results),
    "Reproduce on that OS: `INSPA_AGENT=fake npx playwright test --project first-change --project first-accepted` " +
      "(macOS and Windows with `INSPA_E2E_DESKTOP_RESOURCES=<resources built by apps/desktop/scripts/bundle-runtime.mjs>`).",
    "Close this when a run of `onboarding-os` is green on every OS: `gh workflow run onboarding-os.yml`.",
  ];
  return `${lines.join("\n")}\n`;
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
  return out;
}

function main([cmd, ...rest]) {
  const a = args(rest);
  if (cmd === "profile") {
    const env = profileEnv(a.root, platform(), {
      browsers: browsersPath(),
      compatCache: process.env.INSPA_COMPAT_CACHE || join(homedir(), ".cache", "inspa-compat"),
    });
    for (const dir of [env.INSPA_E2E_PROFILE, env.TEMP, env.APPDATA, env.LOCALAPPDATA]) if (dir) mkdirSync(dir, { recursive: true });
    const text = Object.entries(env)
      .map(([k, v]) => `${k}=${v}\n`)
      .join("");
    if (a["github-env"]) appendFileSync(a["github-env"], text, "utf8");
    else process.stdout.write(text);
    return 0;
  }
  if (cmd === "collect") {
    const result = existsSync(a.report)
      ? collect(JSON.parse(readFileSync(a.report, "utf8")), a.os, a["runs-on"])
      : { os: a.os, runsOn: a["runs-on"], rows: [], missing: true };
    writeFileSync(a.out, `${JSON.stringify(result, null, 2)}\n`);
    process.stdout.write(summaryMarkdown([result]));
    return 0;
  }
  if (cmd === "summary") {
    const files = existsSync(a.dir) ? readdirSync(a.dir, { recursive: true }).filter((f) => String(f).endsWith(".json")) : [];
    // Only collect's outputs (an OS and its rows): a Playwright report beside them is not one.
    const results = files
      .map((f) => JSON.parse(readFileSync(join(a.dir, String(f)), "utf8")))
      .filter((r) => typeof r?.os === "string" && Array.isArray(r.rows))
      .sort((x, y) => x.os.localeCompare(y.os));
    for (const os of (a.expect ?? "").split(",").filter(Boolean)) if (!results.some((r) => r.os === os)) results.push({ os, rows: [], missing: true });
    const ctx = { runUrl: a["run-url"] ?? "", sha: a.sha ?? "" };
    writeFileSync(a.out, summaryMarkdown(results, ctx));
    if (a.bug) writeFileSync(a.bug, bugMarkdown(results, ctx));
    return 0;
  }
  process.stderr.write("usage: onboarding-os.mjs profile|collect|summary (see the top of this file)\n");
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
