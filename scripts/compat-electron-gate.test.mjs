// Unit tests of the Electron gate (#181): scripts/compat/lib/electron-gate.mjs (what counts), the
// section report.mjs prints and the issue body it writes, and the workflow steps that feed and post
// it. No network, no browser: the issue list is a file, gh is a stand-in on the PATH.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { electronGate, GATE_LABEL, GATE_THRESHOLD, gateCell, gateIssueBody, gateIssues } from "./compat/lib/electron-gate.mjs";
import { cellDir } from "./compat/lib/matrix.mjs";
import { readIssues, trendMain } from "./compat/report.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-gate-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A result.json as run.mjs writes it. */
const result = (fx, mode, over = {}) => ({
  schemaVersion: 1,
  fixture: fx,
  path: `scripts/compat/test/fixtures/${fx}`,
  labels: { react: "19" },
  mode,
  via: mode === "plugin" ? "plugin" : "proxy",
  expected: "pass",
  ticket: null,
  outcome: "pass",
  ok: true,
  reasons: [],
  timings: { firstSelectableMs: 6000 },
  sources: { total: 20, exact: 20, lineOnly: 0, skipped: 0, accuracy: 1, entries: [] },
  edit: { attempted: true, success: true, fileChanged: true, pageChanged: true },
  environment: { commit: "abc1234" },
  ...over,
});
const webkit = (fx, mode, over = {}) => result(fx, mode, { browser: "webkit", ...over });
const failing = (over = {}) => ({ outcome: "fail", ok: false, reasons: ["the frame rendered blank"], ...over });
const expectedFail = (ticket) => ({ outcome: "expected-fail", ok: true, expected: "fail", ticket, reasons: ["the frame rendered blank"] });
/** An open issue as `GET /repos/{owner}/{repo}/issues?labels=webview-rendering` returns it. */
const issue = (number, over = {}) => ({ number, title: `rendering bug ${number}`, state: "open", html_url: `https://github.com/o/r/issues/${number}`, labels: [{ name: GATE_LABEL }], ...over });
const issues = (count, from = 100) => Array.from({ length: count }, (_, i) => issue(from + i));
/** A planned cell as matrix.json has it. */
const cell = (fixture, mode, browser, over = {}) => ({ id: `${fixture}/${mode}/${browser}`, kind: "run", fixture, mode, browser, expected: "pass", ticket: null, listed: true, required: true, ...over });

describe("what the gate counts", () => {
  it("0, 4 and 5 open bugs do not reach it; 6 (more than 5, \"pass 5 open\") do", () => {
    expect(GATE_THRESHOLD).toBe(5);
    for (const [count, reached] of [
      [0, false],
      [4, false],
      [5, false],
      [6, true],
    ]) {
      const gate = electronGate({ issues: issues(count) });
      expect(gate.count, `${count} issues`).toBe(count);
      expect(gate.reached, `${count} issues`).toBe(reached);
      expect(gate.markdown).toContain(`Open WebKit/WebView2 rendering bugs: **${count}**`);
      expect(gate.markdown).toContain(reached ? "**gate reached: try Electron** (ARCH-Target Choices, Desktop)." : "gate not reached.");
    }
  });

  it("counts WebKit cells that do not pass: an expected failure, a failing run, an excused cell", () => {
    const budgets = { schemaVersion: 1, cells: { "b/zero-config/webkit": { $comment: "WebKit clips the frame (#41)", required: false }, "c/plugin/webkit": { $comment: "#42", required: false } } };
    const gate = electronGate({
      results: [webkit("a", "plugin", expectedFail(40)), webkit("b", "zero-config", failing()), webkit("d", "plugin", failing())],
      plan: { cells: [cell("c", "plugin", "webkit")] }, // excused, and no result in this run
      budgets,
      issues: [],
    });
    expect(gate.cells.map((c) => [c.id, c.ticket])).toEqual([
      ["a/plugin/webkit", 40],
      ["b/zero-config/webkit", 41],
      ["c/plugin/webkit", 42],
      ["d/plugin/webkit", null],
    ]);
    expect(gate.count).toBe(4);
    expect(gate.cells[0].why).toBe("expected failure");
    expect(gate.cells[1].why).toBe('fail: the frame rendered blank, excused in budgets.json (`cells["b/zero-config/webkit"]`)');
    expect(gate.cells[2].why).toBe('excused in budgets.json (`cells["c/plugin/webkit"]`), no result in this run');
    expect(gate.markdown).toContain("- #40: `a/plugin/webkit`: expected failure");
    expect(gate.markdown).toContain("- `d/plugin/webkit`: fail: the frame rendered blank");
  });

  it("an excuse of fixture/mode covers the WebKit cell too; a planned expected failure with no result still counts", () => {
    const budgets = { schemaVersion: 1, cells: { "e/plugin": { $comment: "#43", required: false } } };
    expect(gateCell("e/plugin/webkit", { result: webkit("e", "plugin", failing()), budgets })).toMatchObject({ ticket: 43 });
    expect(gateCell("f/plugin/webkit", { cell: cell("f", "plugin", "webkit", { expected: "fail", ticket: 44 }) })).toEqual({ id: "f/plugin/webkit", ticket: 44, why: "marked as an expected failure, no result in this run" });
    // Planned, unmarked and not run: nothing says there is a bug.
    expect(gateCell("g/plugin/webkit", { cell: cell("g", "plugin", "webkit") })).toBeNull();
  });

  it("does not count Chromium or Firefox failures, WebKit passes (excused or not), or a slow WebKit pass", () => {
    const budgets = { schemaVersion: 1, defaults: { firstSelectableMs: 10000 }, cells: { "p/plugin/webkit": { $comment: "#50", required: false } } };
    const gate = electronGate({
      results: [
        result("a", "plugin", failing()),
        result("a", "zero-config", expectedFail(51)),
        result("a", "plugin", { browser: "firefox", ...failing() }),
        webkit("p", "plugin"), // excused and passing: the excuse should come off, not count
        webkit("q", "plugin", { outcome: "unexpected-pass", expected: "fail", ticket: 52 }),
        webkit("r", "plugin", { timings: { firstSelectableMs: 99000 } }), // over budget: speed, not rendering
      ],
      plan: { cells: [cell("a", "plugin", "chromium", { expected: "fail", ticket: 53 }), cell("a", "plugin", "firefox", { expected: "fail", ticket: 54 })] },
      budgets,
      issues: [],
    });
    expect(gate.cells).toEqual([]);
    expect(gate.count).toBe(0);
  });

  it("counts a bug once: cells that name one ticket, and the labelled issue of that number", () => {
    const gate = electronGate({
      results: [webkit("a", "plugin", expectedFail(7)), webkit("a", "zero-config", expectedFail(7)), webkit("b", "plugin", expectedFail(8))],
      issues: [issue(7), issue(9)],
    });
    expect(gate.bugs.map((b) => b.key)).toEqual(["#7", "#9", "#8"]);
    expect(gate.count).toBe(3);
    expect(gate.markdown).toContain("- #7 rendering bug 7 (issue labelled `webview-rendering`): `a/plugin/webkit`: expected failure; `a/zero-config/webkit`: expected failure");
    expect(gate.marker).toBe("<!-- electron-gate: #7,#8,#9 -->");
  });

  it("issues and cells add up past the threshold", () => {
    const gate = electronGate({ results: [webkit("a", "plugin", failing()), webkit("b", "plugin", expectedFail(60))], issues: issues(4) });
    expect(gate.count).toBe(6);
    expect(gate.reached).toBe(true);
  });

  it("reads the issue list without trusting it: pull requests, closed issues, other labels and junk are left out", () => {
    expect(gateIssues(null)).toEqual([]);
    expect(gateIssues({ number: 1 })).toEqual([]);
    expect(
      gateIssues([issue(3), issue(1), issue(1), issue(2, { pull_request: { url: "x" } }), issue(4, { state: "closed" }), issue(5, { labels: [{ name: "bug" }] }), issue(6, { labels: [GATE_LABEL] }), { title: "no number" }, "junk", null, issue(-1)]).map((i) => i.number),
    ).toEqual([1, 3, 6]);
    // An entry that does not list its labels is taken on the query's word.
    expect(gateIssues([{ number: 8 }])).toEqual([{ number: 8, title: "", url: null }]);
  });

  it("says when the issues are not in the count, and when only a part of the matrix ran", () => {
    expect(electronGate({ issues: null, unread: "the issue list could not be read (x.json)" }).markdown).toContain("The open `webview-rendering` issues are not in this count: the issue list could not be read (x.json). Only the WebKit cells are counted.");
    expect(electronGate({ issues: [] }).markdown).not.toContain("not in this count");
    expect(electronGate({ issues: [], partial: true }).markdown).toContain("A part of the matrix ran: WebKit cells outside it are not counted.");
  });

  it("the issue body starts with the marker and names the gate, the count and the commit", () => {
    const gate = electronGate({ issues: issues(6) });
    const body = gateIssueBody(gate, "fedcba9");
    expect(body.split("\n")[0]).toBe(gate.marker);
    expect(body).toContain("At `fedcba9` the compat matrix counts 6 open WebKit/WebView2 rendering bugs, more than the 5 of the Electron gate");
    expect(body).toContain("### Electron gate");
  });
});

describe("report.mjs", () => {
  const io = () => {
    const lines = { out: [], err: [] };
    return { lines, out: (t) => lines.out.push(t), err: (t) => lines.err.push(t) };
  };
  const writeResults = (dir, results, matrix = null) => {
    for (const r of results) {
      const d = join(dir, cellDir(r.fixture, r.mode, r.browser));
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "result.json"), JSON.stringify(r));
    }
    if (matrix) writeFileSync(join(dir, "matrix.json"), JSON.stringify(matrix));
    return dir;
  };
  const budgetsFile = (cfg = {}) => {
    const file = join(fresh(), "budgets.json");
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, ...cfg }));
    return file;
  };
  const issuesFile = (list) => {
    const file = join(fresh(), "issues.json");
    writeFileSync(file, typeof list === "string" ? list : JSON.stringify(list));
    return file;
  };

  it("reads --issues: a list, or why there is none", () => {
    expect(readIssues(null)).toEqual({ issues: null, unread: "no issue list was given (--issues)" });
    expect(readIssues(join(tmp, "missing.json")).unread).toMatch(/could not be read/);
    expect(readIssues(issuesFile("{not json")).unread).toMatch(/could not be read/);
    expect(readIssues(issuesFile({ message: "Resource not accessible by integration" })).unread).toMatch(/is not a JSON list/);
    expect(readIssues(issuesFile([issue(1)])).issues).toHaveLength(1);
  });

  it("ends the table and the job summary with the gate; writes the issue body only when it is reached; the exit code is the table's", () => {
    const dir = writeResults(fresh(), [result("a", "plugin"), webkit("a", "plugin", expectedFail(40))], { schemaVersion: 1, full: true, notes: [], environment: { commit: "fedcba9" }, plan: { cells: [], checks: [] } });
    for (const [count, reached] of [
      [4, false],
      [5, true],
    ]) {
      const files = fresh();
      const t = io();
      const code = trendMain([dir, "--trend", "--budgets", budgetsFile(), "--summary", join(files, "summary.md"), "--issues", issuesFile(issues(count)), "--gate", join(files, "electron-gate.md")], t);
      expect(code).toBe(0);
      expect(t.lines.out.join("\n")).toContain(`Open WebKit/WebView2 rendering bugs: **${count + 1}**`);
      const summary = readFileSync(join(files, "summary.md"), "utf8");
      expect(summary).toMatch(/^## Compat matrix at `fedcba9`: no required cell regressed\n/);
      expect(summary).toContain(`### Electron gate\n\nOpen WebKit/WebView2 rendering bugs: **${count + 1}**`);
      expect(existsSync(join(files, "electron-gate.md"))).toBe(reached);
      if (reached) {
        const body = readFileSync(join(files, "electron-gate.md"), "utf8");
        expect(body.split("\n")[0]).toBe("<!-- electron-gate: #100,#101,#102,#103,#104,#40 -->");
        expect(body).toContain("At `fedcba9`");
      }
    }
  });

  it("a missing issue list (the fetch failed) costs the issues' share, not the report", () => {
    const dir = writeResults(fresh(), [webkit("a", "plugin", failing())]);
    const t = io();
    expect(trendMain([dir, "--budgets", budgetsFile({ cells: { "a/plugin/webkit": { required: false } } }), "--issues", join(tmp, "no-such.json")], t)).toBe(0);
    const text = t.lines.out.join("\n");
    expect(text).toContain("Open WebKit/WebView2 rendering bugs: **1**");
    expect(text).toMatch(/The open `webview-rendering` issues are not in this count: the issue list could not be read/);
  });

  it("--dry-run prints the gate over this checkout's plan with a count, and goes to no network", () => {
    const t = io();
    expect(trendMain(["--dry-run", "--issues", issuesFile(issues(2))], { ...t, defaultDir: join(tmp, "no-results") })).toBe(0);
    const text = t.lines.out.join("\n");
    expect(text).toMatch(/### Electron gate\n\nOpen WebKit\/WebView2 rendering bugs: \*\*\d+\*\*\. The gate is reached at more than 5: /);
    expect(text).toContain("#100 rendering bug 100");
    expect(text.indexOf("### Electron gate")).toBeLessThan(text.indexOf("dry run: nothing was started"));
  });
});

describe("the workflow", () => {
  const yml = readFileSync(join(PRODUCT, ".github", "workflows", "compat.yml"), "utf8").replaceAll("\r\n", "\n");
  const job = (name) => yml.slice(yml.indexOf(`\n  ${name}:\n`), name === "matrix" ? yml.indexOf("\n  notify:\n") : undefined);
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
  /** Runs a step's script with a stand-in gh that logs its arguments and answers from `answers`. */
  const runStep = (name, { answers, env = {} }) =>
    new Promise((done) => {
      const dir = fresh();
      mkdirSync(join(dir, "bin"));
      const log = join(dir, "gh.log");
      const cases = answers.map(([pattern, body]) => `  *${JSON.stringify(pattern)}*) ${body} ;;`).join("\n");
      writeFileSync(join(dir, "bin", "gh"), `#!/bin/bash\necho "gh $*" >> "${log}"\ncase "$*" in\n${cases}\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
      const summary = join(dir, "summary.md");
      const child = spawn("bash", ["-e", "-c", stepScript(name)], {
        env: { ...process.env, PATH: [join(dir, "bin"), process.env.PATH].join(delimiter), GITHUB_REPOSITORY: "o/r", GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: dir, GATE_TITLE: "Electron gate reached", GATE_LABEL: "webview-rendering", ...env },
      });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => done({ code, err, dir, log: existsSync(log) ? readFileSync(log, "utf8") : "", summary: existsSync(summary) ? readFileSync(summary, "utf8") : "" }));
    });

  it("the matrix job reads the open webview-rendering issues with gh api REST, with the permissions it had", () => {
    const step = stepScript("the open webview-rendering issues (for the Electron gate)");
    expect(step).toContain('gh api "repos/$GITHUB_REPOSITORY/issues?state=open&labels=webview-rendering&per_page=100" > "$ISSUES.part"');
    expect(job("matrix")).toMatch(/- name: the open webview-rendering issues \(for the Electron gate\)\n\s+if: always\(\) && steps\.plan\.outcome == 'success'\n\s+env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}\n/);
    expect(job("matrix")).toMatch(/permissions:\n\s+contents: read\n\s+actions: read\n\s+pull-requests: read\n\s+outputs:/);
    expect(job("matrix")).not.toMatch(/issues: (read|write)/);
    expect(yml).not.toMatch(/gh (issue|pr) |graphql/);
    expect(stepScript("check the inputs")).toContain('echo "ISSUES=$RUNNER_TEMP/compat-webview-issues.json"');
    // Fetched before the report reads it.
    expect(yml.indexOf("- name: the open webview-rendering issues")).toBeLessThan(yml.indexOf("- name: the table, against the budgets and the last run"));
  });

  it("a failed read leaves no issue file and does not fail the job", async () => {
    const ok = await runStep("the open webview-rendering issues (for the Electron gate)", { answers: [["issues?state=open", "echo '[{\"number\":1}]'"]], env: { ISSUES: join(tmp, "ok-issues.json") } });
    expect(ok.code, ok.err).toBe(0);
    expect(JSON.parse(readFileSync(join(tmp, "ok-issues.json"), "utf8"))).toEqual([{ number: 1 }]);
    const bad = await runStep("the open webview-rendering issues (for the Electron gate)", { answers: [["issues?state=open", "echo '{\"message\":\"x\"}'; exit 1"]], env: { ISSUES: join(tmp, "bad-issues.json") } });
    expect(bad.code, bad.err).toBe(0);
    expect(existsSync(join(tmp, "bad-issues.json"))).toBe(false);
    expect(existsSync(join(tmp, "bad-issues.json.part"))).toBe(false);
  });

  it("the notify job makes the label when missing, and opens one platform-lane issue when the gate is reached", async () => {
    expect(job("notify")).toMatch(/- name: say when the Electron gate is reached\n\s+if: needs\.matrix\.outputs\.full == 'true'\n/);
    expect(job("notify")).toMatch(/GATE_TITLE: "Electron gate reached"\n\s+GATE_LABEL: "webview-rendering"/);
    // Not reached (no file): the label is made, no issue is touched.
    const quiet = await runStep("say when the Electron gate is reached", { answers: [["labels -f", "true"]], env: { FILES: join(tmp, "nothing-here") } });
    expect(quiet.code, quiet.err).toBe(0);
    expect(quiet.log).toContain("gh api repos/o/r/labels/webview-rendering --silent");
    expect(quiet.log).toMatch(/gh api repos\/o\/r\/labels -f name=webview-rendering -f color=[0-9a-f]{6} -f description=.+ --silent/);
    expect(quiet.log).not.toContain("issues");
    expect(quiet.summary).toContain("made the webview-rendering label");

    // Reached, no open issue: one is opened with the board's labels.
    const files = fresh();
    writeFileSync(join(files, "electron-gate.md"), "<!-- electron-gate: #1,#2 -->\nbody\n");
    const opened = await runStep("say when the Electron gate is reached", { answers: [["labels/webview-rendering", "true"], ["issues?state=open", "true"], ["issues -f title", "echo https://github.com/o/r/issues/9"]], env: { FILES: files } });
    expect(opened.code, opened.err).toBe(0);
    expect(opened.log).not.toContain("labels -f name");
    expect(opened.log).toContain(`gh api repos/o/r/issues -f title=Electron gate reached -F body=@${files}/electron-gate.md -f labels[]=todo -f labels[]=P2 -f labels[]=lane:platform --jq .html_url`);
    expect(opened.summary).toContain("Electron gate reached: opened https://github.com/o/r/issues/9");

    // Reached, open issue that already says this list: nothing posted. A new list: a comment.
    const said = await runStep("say when the Electron gate is reached", { answers: [["labels/webview-rendering", "true"], ["issues?state=open", "echo 9"], ["issues/9 --jq .body", "echo '<!-- electron-gate: #1,#2 -->'"], ["comments?per_page", "true"]], env: { FILES: files } });
    expect(said.code, said.err).toBe(0);
    expect(said.summary).toContain("already said on #9");
    expect(said.log).not.toContain("-F body=@");
    writeFileSync(join(files, "electron-gate.md"), "<!-- electron-gate: #1,#2,#3 -->\nbody\n");
    const commented = await runStep("say when the Electron gate is reached", { answers: [["labels/webview-rendering", "true"], ["issues?state=open", "echo 9"], ["issues/9 --jq .body", "echo '<!-- electron-gate: #1,#2 -->'"], ["comments?per_page", "true"], ["issues/9/comments -F", "echo url"]], env: { FILES: files } });
    expect(commented.code, commented.err).toBe(0);
    expect(commented.log).toContain(`gh api repos/o/r/issues/9/comments -F body=@${files}/electron-gate.md --jq .html_url`);
    expect(commented.summary).toContain("Electron gate reached: commented on #9");
  }, 30_000);
});
