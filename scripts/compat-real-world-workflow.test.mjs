// The real-world apps' workflow (.github/workflows/compat-real-world.yml, #229): its triggers, its
// permissions, the scripts its steps run (run under bash with a stand-in gh) and the matrix call.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { realWorldBugs } from "./compat/lib/real-world-run.mjs";
import { parseArgs } from "./compat/matrix.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-workflow-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const yml = readFileSync(join(PRODUCT, ".github", "workflows", "compat-real-world.yml"), "utf8").replaceAll("\r\n", "\n");
/** One job's text, from its id to the next job's (or the end). */
const job = (name) => {
  const start = yml.indexOf(`\n  ${name}:\n`, yml.indexOf("\njobs:\n"));
  expect(start, `no job "${name}"`).toBeGreaterThan(-1);
  const next = yml.slice(start + 1).search(/\n {2}[a-z_-]+:\n/);
  return next === -1 ? yml.slice(start) : yml.slice(start, start + 1 + next);
};

/** One step's script, as the runner gets it. */
const stepScript = (name) => {
  const lines = yml.split("\n");
  let i = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  expect(i, `no step "${name}"`).toBeGreaterThan(-1);
  while (!/^\s+run: \|$/.test(lines[i])) i++;
  const indent = lines[i].indexOf("run:") + 2;
  const out = [];
  for (i++; i < lines.length && (lines[i].trim() === "" || lines[i].search(/\S/) >= indent); i++) out.push(lines[i].slice(indent));
  return out.join("\n");
};

/**
 * Runs a step's script under bash, with a stand-in gh first on the PATH that logs its arguments and answers from `answers`,
 * and any other stand-in commands in `bins` (name: script body).
 */
const runStep = (name, { env = {}, answers = [], bins = {} } = {}) =>
  new Promise((done) => {
    const dir = fresh();
    mkdirSync(join(dir, "bin"));
    const log = join(dir, "gh.log");
    const cases = answers.map(([pattern, body]) => `  *${JSON.stringify(pattern)}*) ${body} ;;`).join("\n");
    writeFileSync(join(dir, "bin", "gh"), `#!/bin/bash\necho "gh $*" >> "${log}"\ncase "$*" in\n${cases}\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
    for (const [bin, body] of Object.entries(bins)) writeFileSync(join(dir, "bin", bin), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_ENV: join(dir, "env"), GITHUB_STEP_SUMMARY: join(dir, "summary.md") };
    const child = spawn("bash", ["-e", "-c", stepScript(name)], {
      env: {
        ...process.env,
        PATH: [join(dir, "bin"), process.env.PATH].join(delimiter),
        HOME: dir,
        RUNNER_TEMP: dir,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_RUN_ID: "5",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_SHA: "abcdef0123456789",
        ...files,
        ...env,
      },
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
    child.on("close", (code) =>
      done({ code, err, dir, log: read(log), out: read(files.GITHUB_OUTPUT), env: read(files.GITHUB_ENV), summary: read(files.GITHUB_STEP_SUMMARY) }),
    );
  });

describe("the real-world workflow", () => {
  it("runs on a schedule and on demand on GitHub's hosted runners, one run at a time, with time limits, and not in ci", () => {
    // Daily, with a comment line saying why; the `when` job keeps it weekly outside a release (#1523, docs/company.md, CI targets).
    expect(yml).toMatch(/schedule:\n(\s+#.*\n)+\s+- cron: "\d+ \d+ \* \* \*"\n/);
    expect(yml).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+apps:\n[\s\S]+?default: "all"/);
    expect(yml).not.toMatch(/\n\s+(push|pull_request|pull_request_target|merge_group):/);
    expect(yml).toMatch(/concurrency:\n\s+group: compat-real-world\n\s+cancel-in-progress: false/);
    expect(yml.match(/runs-on: ubuntu-latest/g)).toHaveLength(3);
    expect(yml).not.toMatch(/self-hosted|strategy:/);
    expect(Number(/timeout-minutes: (\d+)/.exec(job("when"))[1])).toBeLessThanOrEqual(5);
    expect(Number(/timeout-minutes: (\d+)/.exec(job("apps"))[1])).toBeLessThanOrEqual(360);
    expect(Number(/timeout-minutes: (\d+)/.exec(job("notify"))[1])).toBeLessThanOrEqual(15);
    // Never a check that a PR or the merge train waits on.
    const ci = readFileSync(join(PRODUCT, ".github", "workflows", "ci.yml"), "utf8");
    expect(ci).not.toMatch(/matrix\.mjs[^\n]*--real-world|compat-real-world/);
  });

  it("is plain YAML: two-space indents, no tabs, every job and step where the runner looks for it", () => {
    expect(yml).not.toMatch(/\t/);
    expect(
      yml
        .split("\n")
        .filter((l) => /^\S/.test(l) && !l.startsWith("#"))
        .map((l) => l.split(":")[0]),
    ).toEqual(["name", "run-name", "on", "permissions", "concurrency", "jobs"]);
    // The keys one level in that open a block: the two triggers, then the three jobs.
    expect([...yml.matchAll(/^ {2}([a-z_-]+):$/gm)].map((m) => m[1])).toEqual(["schedule", "workflow_dispatch", "when", "apps", "notify"]);
    for (const line of yml.split("\n")) if (line.trim() && !line.trim().startsWith("#")) expect(line.search(/\S/) % 2, line).toBe(0);
  });

  it("checks the whole input, and only every app on main opens an issue", async () => {
    const ok = await runStep("check the inputs", { env: { APPS: "all", GITHUB_REF: "refs/heads/main" } });
    expect(ok.code, ok.err).toBe(0);
    expect(ok.out).toBe("full=true\n");
    expect(ok.env).toMatch(/^OUT=.+[\\/]compat-real-world\nINSPA_COMPAT_CACHE=.+[\\/]\.cache\/inspa-compat\n$/);
    expect((await runStep("check the inputs", { env: { APPS: "excalidraw,next-*", GITHUB_REF: "refs/heads/main" } })).out).toBe("full=false\n");
    expect((await runStep("check the inputs", { env: { APPS: "all", GITHUB_REF: "refs/heads/agent/229-x" } })).out).toBe("full=false\n");
    for (const bad of ["", "a b", "excalidraw\nepic-stack", "x\n$(id)", "Excalidraw", "a,", "../x"]) {
      const r = await runStep("check the inputs", { env: { APPS: bad, GITHUB_REF: "refs/heads/main" } });
      expect(r.code, JSON.stringify(bad)).toBe(2);
      expect(r.err).toMatch(/apps must be all or app names/);
      expect(r.out).toBe("");
    }
  }, 30_000);

  it("never pastes an input into a script, and the job that runs the checkout's code cannot write anything", () => {
    const scripts = yml
      .split(/\n\s+run: \|\n/)
      .slice(1)
      // A script ends at the next step, or at the next job.
      .map((block) => block.split(/\n\s+- (?:name|uses):|\n {2}[a-z_-]+:\n/)[0]);
    expect(scripts.length).toBe(6);
    expect(yml.match(/\n\s+(?:- )?run: [^|\n].*/g)).toHaveLength(1);
    for (const script of scripts) expect(script).not.toMatch(/\$\{\{/);
    for (const line of yml.match(/\n\s+(?:- )?run: [^|\n].*/g) ?? []) expect(line).not.toMatch(/\$\{\{/);
    expect(yml.slice(0, yml.indexOf("\njobs:"))).toMatch(/\npermissions:\n {2}contents: read\n/);
    expect(yml.slice(0, yml.indexOf("\njobs:"))).not.toMatch(/:\s*write\b/);
    expect(job("apps")).toMatch(/permissions:\n\s+contents: read\n\s+outputs:/);
    expect(job("apps")).not.toMatch(/:\s*write\b|GH_TOKEN|github\.token/);
    expect(job("apps").match(/persist-credentials: false/g)).toHaveLength(1);
    expect(job("notify")).toMatch(/permissions:\n\s+actions: read\n\s+issues: write\n/);
    expect(job("notify")).not.toMatch(/actions\/checkout/);
    expect(job("notify")).not.toMatch(/^\s+(node|npm|npx|sh|bash) /m);
    expect(yml).not.toMatch(/secrets\.|gh (issue|pr) |graphql/);
    expect(job("notify").match(/repos\/(?!\$GITHUB_REPOSITORY\/)/g)).toBeNull();
    // `when` only reads issues, and runs nothing from the checkout.
    expect(job("when")).toMatch(/permissions:\n\s+issues: read\n\s+outputs:/);
    expect(job("when")).not.toMatch(/:\s*write\b|actions\/checkout|^\s+(node|npm|npx|sh|bash) /m);
    expect(job("when").match(/repos\/(?!\$GITHUB_REPOSITORY\/)/g)).toBeNull();
  });

  it("runs on Sundays, on demand, and on other days only while a release is being cut (#1523)", async () => {
    // The apps job waits on `when` and runs only on its yes.
    expect(job("apps")).toMatch(/^\n {2}apps:\n {4}needs: when\n {4}if: needs\.when\.outputs\.go == 'true'\n/);
    expect(job("when")).toMatch(/\n {6}go: \$\{\{ steps\.when\.outputs\.go \}\}\n/);
    expect(job("when")).toMatch(/RELEASE_LABEL: v1-push\n/);
    const step = "weekly, or daily while a release is being cut";
    const env = { EVENT: "schedule", RELEASE_LABEL: "v1-push" };
    const day = (n) => ({ date: `[ "$*" = "-u +%u" ] && echo ${n}` });
    const listed = (body) => [["issues?state=open&labels=v1-push&per_page=1 --jq length", body]];
    const cases = [
      ["on demand, any day", { env: { ...env, EVENT: "workflow_dispatch" }, bins: day(3) }, "true", /on demand/, 0],
      ["a Sunday", { env, bins: day(7) }, "true", /weekly run \(Sunday\)/, 0],
      ["a Wednesday in a release", { env, bins: day(3), answers: listed("echo 1") }, "true", /a release is being cut/, 1],
      ["a Wednesday with no release", { env, bins: day(3), answers: listed("echo 0") }, "false", /skipped: not Sunday, and no open `v1-push` issue/, 1],
      ["a Wednesday GitHub can't answer", { env, bins: day(3), answers: listed("exit 1") }, "true", /could not be read/, 1],
    ];
    for (const [what, opts, run, why, calls] of cases) {
      const r = await runStep(step, opts);
      expect(r.code, `${what}: ${r.err}`).toBe(0);
      expect(r.out, what).toBe(`go=${run}\n`);
      expect(r.summary, what).toMatch(why);
      expect(r.log.trim() ? r.log.trim().split("\n") : [], what).toHaveLength(calls);
      if (calls) expect(r.log, what).toMatch(/^gh api repos\/o\/r\/issues\?state=open&labels=v1-push&per_page=1 --jq length\n$/);
    }
  }, 30_000);

  it("calls the matrix the way it is written, and execs it so a cancel reaches it", () => {
    const apps = stepScript("the apps");
    expect(apps.trim().split("\n").at(-1)).toBe('exec node scripts/compat/matrix.mjs --real-world "$APPS" --out "$OUT"');
    expect(apps).toContain('node scripts/compat/matrix.mjs --real-world "$APPS" --out "$OUT" --dry-run\n');
    expect(parseArgs(["--real-world", "all", "--out", "o"])).toMatchObject({ realWorld: ["all"], out: "o", start: true, dryRun: false });
    expect(parseArgs(["--real-world", "excalidraw,next-*", "--out", "o", "--dry-run"])).toMatchObject({ realWorld: ["excalidraw", "next-*"], dryRun: true });
    // The canvas stage runs the built inspa in Chromium: build and install it before the run.
    const setup = stepScript("npm ci, build and Chromium");
    expect(setup).toMatch(/npm ci --no-audit --no-fund\n\s*npm run build\n\s*npx playwright install --with-deps chromium/);
    expect(job("apps").indexOf("- name: npm ci, build and Chromium")).toBeLessThan(job("apps").indexOf("- name: the apps"));
    // The table and the upload come after the run, whatever it did.
    for (const step of ["- name: the table\n", "- uses: actions/upload-artifact@"])
      expect(job("apps").slice(job("apps").indexOf(step))).toMatch(/^.+\n\s+if: always\(\) && steps\.plan\.outcome == 'success'\n/);
    expect(job("apps")).toMatch(/name: compat-real-world-results\n\s+path: \$\{\{ runner\.temp \}\}\/compat-real-world\n/);
    expect(job("notify")).toMatch(/name: compat-real-world-results\n\s+path: \$\{\{ runner\.temp \}\}\/compat-real-world\n/);
  });

  it("puts the table in the job summary, or says why there is none", async () => {
    const dir = fresh();
    mkdirSync(join(dir, "real-world"));
    writeFileSync(join(dir, "real-world", "report.md"), "Real-world apps: 1/1 started\n");
    const withTable = await runStep("the table", { env: { OUT: dir } });
    expect(withTable.code, withTable.err).toBe(0);
    expect(withTable.summary).toBe("Real-world apps: 1/1 started\n");
    const without = await runStep("the table", { env: { OUT: fresh() } });
    expect(without.code, without.err).toBe(0);
    expect(without.summary).toMatch(/No table: the run stopped before the last app/);
  });

  it("reports a red full run of main and a scheduled run that was cancelled, not a green one or an on-demand cancel", () => {
    const cond = /\n\s+if: (.+)\n/.exec(job("notify"))[1];
    const evaluate = (event, result, full) =>
      new Function("github", "needs", `return ${cond.replace("always() && ", "").replaceAll("==", "===").replaceAll("!=", "!==").replaceAll("'", '"')};`)(
        { event_name: event },
        { apps: { result, outputs: { full } } },
      );
    expect(evaluate("schedule", "failure", "true")).toBe(true);
    expect(evaluate("schedule", "cancelled", "")).toBe(true);
    expect(evaluate("schedule", "success", "true")).toBe(false);
    expect(evaluate("schedule", "skipped", "")).toBe(false);
    expect(evaluate("workflow_dispatch", "failure", "true")).toBe(true);
    expect(evaluate("workflow_dispatch", "failure", "false")).toBe(false);
    expect(evaluate("workflow_dispatch", "cancelled", "true")).toBe(false);
  });

  it("files one bug per failing app in the lane that owns it, and comments on an app's bug while it is open", async () => {
    const files = fresh();
    mkdirSync(join(files, "real-world"));
    // What matrix.mjs writes for a run with a deliberately broken canvas entry and a failed install.
    const bugs = realWorldBugs([
      {
        name: "broken-canvas",
        framework: "vite-react",
        sha: "a".repeat(40),
        ok: false,
        error: "canvas: none of the manifest's 1 elements showed up in the app frame",
        install: { ok: true, cached: false, ms: 1000 },
        dev: { ok: true, readyMs: 900 },
        routes: [{ route: "/", ok: true }],
        canvas: { ok: false, sources: { exact: 0, total: 1 } },
      },
      {
        name: "no-install",
        framework: "next-app",
        sha: "b".repeat(40),
        ok: false,
        error: "install `npm ci` exited 1",
        retried: { stage: "install", error: "install `npm ci` exited 1" },
        install: { ok: false, steps: [{}] },
        dev: null,
        routes: [],
        canvas: null,
      },
    ]);
    writeFileSync(join(files, "real-world", "bugs.json"), JSON.stringify(bugs));
    writeFileSync(join(files, "real-world", "report.md"), "the whole table\n");
    const run = await runStep("open or update the bug issues", {
      env: { FILES: files, RESULT: "failure", BUG_TITLE: "compat real-world apps failing on main" },
      answers: [
        [
          "issues?state=open",
          `echo '[{"number":44,"title":"compat real-world: no-install failing on main"},{"number":45,"title":"compat real-world apps failing on main"}]'`,
        ],
        ["-f title=compat real-world: broken-canvas", "echo https://github.com/o/r/issues/50"],
        ["issues/44/comments", "echo https://github.com/o/r/issues/44#c"],
      ],
    });
    expect(run.code, run.err).toBe(0);
    const calls = run.log.trim().split("\n");
    expect(calls).toHaveLength(3);
    expect(calls[1]).toMatch(
      /^gh api repos\/o\/r\/issues -f title=compat real-world: broken-canvas failing on main -F body=@.+ -f labels\[\]=bug -f labels\[\]=todo -f labels\[\]=P2 -f labels\[\]=lane:engine --jq \.html_url$/,
    );
    expect(calls[2]).toMatch(/^gh api repos\/o\/r\/issues\/44\/comments -F body=@/);
    expect(run.log).not.toMatch(/issues\/45|apps failing on main/);
    expect(run.summary).toBe(
      "compat real-world: broken-canvas failing on main: opened https://github.com/o/r/issues/50\ncompat real-world: no-install failing on main: still red, commented on #44\n",
    );
    const body = readFileSync(join(run.dir, "compat-real-world-bug.md"), "utf8");
    expect(body).toContain("**no-install is red on the real-world apps check on main** at `abcdef0` ([run](https://github.com/o/r/actions/runs/5))");
    expect(body).toContain("| App | Framework | Pinned |");
    expect(body).toContain("| no-install | next-app | `bbbbbbbbbbbb` | failed |");
    expect(body).toContain("Failure: infra, install");
    expect(body).not.toContain("the whole table");
  }, 30_000);

  it("refuses a bugs.json whose app name could reach the shell or the issue title", async () => {
    const files = fresh();
    mkdirSync(join(files, "real-world"));
    writeFileSync(
      join(files, "real-world", "bugs.json"),
      JSON.stringify([{ app: "x$(touch pwned)", lane: "engine", kind: "product", stage: "canvas", row: "" }]),
    );
    const run = await runStep("open or update the bug issues", {
      env: { FILES: files, RESULT: "failure", BUG_TITLE: "t" },
      answers: [["issues?state=open", "echo '[]'"]],
    });
    expect(run.code).not.toBe(0);
    expect(run.err).toContain("bad app name in bugs.json");
    expect(run.log).not.toMatch(/-f title=/);
  }, 30_000);

  it("opens one platform-lane ticket with the table when no app result was written, then comments on it while it is open", async () => {
    const files = fresh();
    mkdirSync(join(files, "real-world"));
    writeFileSync(join(files, "real-world", "report.md"), "| excalidraw | vite-react | **fail**: dev: timed out |\n");
    const env = { FILES: files, RESULT: "failure", BUG_TITLE: "compat real-world apps failing on main" };
    const opened = await runStep("open or update the bug issues", {
      env,
      answers: [
        ["issues?state=open", "exit 0"],
        ["-f title=", "echo https://github.com/o/r/issues/9"],
      ],
    });
    expect(opened.code, opened.err).toBe(0);
    expect(opened.log).toMatch(
      /gh api repos\/o\/r\/issues -f title=compat real-world apps failing on main -F body=@.+ -f labels\[\]=bug -f labels\[\]=todo -f labels\[\]=P2 -f labels\[\]=lane:platform --jq \.html_url/,
    );
    expect(opened.summary).toBe("compat real-world apps failing on main: opened https://github.com/o/r/issues/9\n");
    const body = readFileSync(join(opened.dir, "compat-real-world-bug.md"), "utf8");
    expect(body).toContain("at `abcdef0` ([run](https://github.com/o/r/actions/runs/5))");
    expect(body).toContain("| excalidraw | vite-react | **fail**: dev: timed out |");
    expect(body).not.toContain("cancelled");

    const commented = await runStep("open or update the bug issues", {
      env: { ...env, RESULT: "cancelled", FILES: fresh() },
      answers: [
        ["issues?state=open", `echo '[{"number":12,"title":"compat real-world apps failing on main"}]'`],
        ["issues/12/comments", "echo https://github.com/o/r/issues/12#c"],
      ],
    });
    expect(commented.code, commented.err).toBe(0);
    expect(commented.log).toMatch(/gh api repos\/o\/r\/issues\/12\/comments -F body=@/);
    expect(commented.log).not.toMatch(/-f title=/);
    expect(commented.summary).toBe("compat real-world apps failing on main: still red, commented on #12\n");
    const again = readFileSync(join(commented.dir, "compat-real-world-bug.md"), "utf8");
    expect(again).toContain("The job was **cancelled**");
    expect(again).toContain("before the table was written");
  }, 30_000);
});
