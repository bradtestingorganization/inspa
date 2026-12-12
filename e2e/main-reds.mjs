// main's reds, skipped on pull requests (#1362, the founder's call of 11 Dec): a PR's e2e shards skip only the tests
// that failed on main's latest completed main-e2e run, at most MAX_SKIPS of them, and list them in the job summary.
// main-e2e.yml still runs them and stays red (its P1 ticket) until they are fixed. Nothing else is ever skipped.
//
//   node e2e/main-reds.mjs --out <file> [--summary <file>] [--run <run id>]
//
// writes Playwright's test-list format (one `x.spec.ts › describe › title` per line, the file relative to the
// config's testDir, `e2e/`) for `npx playwright test --test-list-invert <file>`, which matches the file and the whole
// title path exactly (never a substring, as --grep-invert would). The project is left out: each spec has its own project under affected-only PR
// runs and shares `e2e` on main (e2e/projects.mjs), and a spec belongs to one project either way.
// Skips nothing (an empty file, and the summary says why) when there is no completed run, the run was not a failure,
// a red e2e shard's failing tests can't be read, the API fails, or more than MAX_SKIPS tests are red. It always exits 0.
// Reads the API through `gh api` (GH_TOKEN; the job needs `actions: read`).
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MAX_SKIPS = 10;
export const WORKFLOW = "main-e2e.yml";
// playwright.config.ts's testDir: the list reporter names a file from the repo root (`e2e/x.spec.ts`), a test list
// from the testDir (`x.spec.ts`).
export const TEST_DIR = "e2e/";

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, "g");
// The list reporter's footer: `  2 failed`, then one indented line per test, then `  1 flaky`, `  3 skipped`, ...
const COUNT = /^ {2}(\d+) (failed|flaky|interrupted|skipped|passed|did not run)\b/;

/** A job log's text without colour codes and without the runner's timestamp in front of each line. */
export function plainLog(text) {
  return String(text ?? "")
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[0-9:.]+Z /, ""));
}

/**
 * A footer line (`[e2e] › e2e/x.spec.ts:12:3 › describe › title`) as a test-list line (`x.spec.ts › describe ›
 * title`): no project, no line and column, the file from TEST_DIR. null when it isn't one.
 */
export function testListLine(header) {
  const parts = String(header)
    .trim()
    .split(" › ")
    .map((p) => p.trim());
  if (parts[0]?.startsWith("[") && parts[0].endsWith("]")) parts.shift();
  const path = parts[0]?.replace(/:\d+(:\d+)?$/, "") ?? "";
  if (!path.startsWith(TEST_DIR)) return null;
  const file = path.slice(TEST_DIR.length);
  if (!/^[^/].*\.spec\.[cm]?[jt]sx?$/.test(file) || parts.length < 2 || parts.slice(1).some((p) => !p)) return null;
  return [file, ...parts.slice(1)].join(" › ");
}

/**
 * The tests a shard's log lists as failed (its final outcome, so a test that passed on its retry is not one), as
 * test-list lines. null when the log has no complete `N failed` block (the shard died before the footer, or a line
 * could not be read): the caller must then skip nothing.
 */
export function failedTests(logText) {
  const lines = plainLog(logText);
  const start = lines.findIndex((l) => COUNT.exec(l)?.[2] === "failed");
  if (start < 0) return null;
  const want = Number(COUNT.exec(lines[start])[1]);
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (!/^ {4}\S/.test(line)) break;
    const t = testListLine(line);
    if (!t) return null;
    out.push(t);
  }
  return out.length === want ? out : null;
}

/** `gh api <path>`, as text. Retries a log read with --allow-escape-sequences when gh asks for it (main-e2e.yml's notify). */
export function ghApi(path) {
  const run = (extra) => execFileSync("gh", ["api", ...extra, path], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  try {
    return run([]);
  } catch (e) {
    if (String(e.stderr ?? "").includes("--allow-escape-sequences")) return run(["--allow-escape-sequences"]);
    throw e;
  }
}

const nothing = (reason, run) => ({ tests: [], reason, run });

/**
 * What to skip: `{ tests, reason, run }`. `api(path)` returns the body of a GET as text (ghApi in CI, a stub in the
 * tests). `runId` reads that run instead of the latest completed one (for a demo on an older red run).
 */
export async function mainReds({ api = ghApi, repo, runId, max = MAX_SKIPS } = {}) {
  if (!repo) return nothing("no repository named (GITHUB_REPOSITORY is unset)");
  let run;
  try {
    if (runId) run = JSON.parse(await api(`repos/${repo}/actions/runs/${runId}`));
    else {
      const list = JSON.parse(await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?branch=main&status=completed&per_page=1`));
      run = list.workflow_runs?.[0];
    }
  } catch (e) {
    return nothing(`the API failed reading main-e2e's runs (${firstLine(e)})`);
  }
  if (!run) return nothing("main has no completed main-e2e run");
  const ref = { id: run.id, url: run.html_url, sha: String(run.head_sha ?? "").slice(0, 7), conclusion: run.conclusion };
  if (run.conclusion === "success") return nothing("main's latest main-e2e run is green", ref);
  if (run.conclusion !== "failure")
    return nothing(`main's latest main-e2e run ended \`${run.conclusion}\`, not with a failure, so its failing tests can't be known`, ref);
  let jobs;
  try {
    jobs = JSON.parse(await api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs ?? [];
  } catch (e) {
    return nothing(`the API failed reading the run's jobs (${firstLine(e)})`, ref);
  }
  const red = jobs.filter((j) => /^e2e\b/.test(j.name) && j.conclusion && !["success", "skipped"].includes(j.conclusion));
  const tests = new Set();
  for (const job of red) {
    let log;
    try {
      log = await api(`repos/${repo}/actions/jobs/${job.id}/logs`);
    } catch (e) {
      return nothing(`the API failed reading the log of \`${job.name}\` (${firstLine(e)})`, ref);
    }
    const failed = failedTests(log);
    if (!failed?.length) return nothing(`the failing tests of \`${job.name}\` (${job.conclusion}) could not be read from its log`, ref);
    for (const t of failed) tests.add(t);
  }
  if (tests.size === 0) return nothing("main's latest main-e2e run has no red e2e test (its red jobs are not e2e shards)", ref);
  if (tests.size > max) return nothing(`${tests.size} tests are red on main, over the cap of ${max}`, ref);
  return { tests: [...tests].sort(), reason: `${tests.size} test${tests.size === 1 ? "" : "s"} failed on main's latest main-e2e run`, run: ref };
}

function firstLine(e) {
  const text = String(e?.stderr || e?.message || e).trim();
  return (text.split("\n").find((l) => l.trim()) ?? "unknown error").slice(0, 200);
}

/** The job summary's section. */
export function summaryMarkdown({ tests, reason, run }) {
  const at = run ? ` ([run ${run.id}](${run.url}) at \`${run.sha}\`)` : "";
  const out = ["### e2e: main's reds"];
  if (tests.length === 0) {
    out.push(`Skipping nothing: ${reason}${at}. Every planned test runs.`);
  } else {
    out.push(
      `Skipping ${tests.length} test${tests.length === 1 ? "" : "s"} that failed on main's latest completed main-e2e run${at} (#1362; at most ${MAX_SKIPS}). main-e2e still runs them and stays red until they are fixed; every other planned test runs here.`,
      "",
      ...tests.map((t) => `- \`${t}\``),
    );
  }
  return `${out.join("\n")}\n`;
}

/** The --test-list-invert file: empty when nothing is skipped. */
export function testListFile({ tests, run }) {
  if (tests.length === 0) return "";
  return `# main's reds from main-e2e run ${run?.id ?? "?"} (e2e/main-reds.mjs)\n${tests.join("\n")}\n`;
}

async function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const outFile = arg("--out");
  const summaryFile = arg("--summary");
  let plan;
  try {
    plan = await mainReds({ repo: process.env.GITHUB_REPOSITORY, runId: arg("--run") });
  } catch (e) {
    plan = nothing(`planning failed (${firstLine(e)})`);
  }
  if (outFile) writeFileSync(outFile, testListFile(plan));
  const md = summaryMarkdown(plan);
  if (summaryFile) appendFileSync(summaryFile, md);
  process.stdout.write(md);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv.slice(2));
