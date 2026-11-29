// Unit tests of the WebKit-only bugs and gate 10 (#223): scripts/compat/lib/webkit-only.mjs (what
// counts and how old it is), the trend history in lib/trend.mjs that ages a cell, the section
// report.mjs prints and the files it writes, and the workflow steps that feed and post it. No
// network, no browser: the issue list is a file, gh is a stand-in on the PATH.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { cellDir } from "./compat/lib/matrix.mjs";
import { HISTORY_FILE, notPassingSince, readHistory } from "./compat/lib/trend.mjs";
import {
  ageWords,
  DIFFERENCE_PREFIX,
  differenceKey,
  PLAN_LINE,
  STALE_DAYS,
  staleIssueBody,
  WEBKIT_LABEL,
  webkitCell,
  webkitIssues,
  webkitOnly,
} from "./compat/lib/webkit-only.mjs";
import { readIssues, trendMain } from "./compat/report.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-webkit-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const NOW = "2026-11-28T05:23:00.000Z";
const daysAgo = (days) => new Date(Date.parse(NOW) - days * 24 * 60 * 60 * 1000).toISOString();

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
const issue = (number, over = {}) => ({
  number,
  title: `rendering bug ${number}`,
  state: "open",
  html_url: `https://github.com/o/r/issues/${number}`,
  labels: [{ name: WEBKIT_LABEL }],
  created_at: daysAgo(1),
  ...over,
});
/** A WebKit-only difference as render-diff.mjs `webkitOnlyDifferences` returns it. */
const difference = (fixture, screen = "start", over = {}) => ({
  fixture,
  screen,
  route: "/",
  ratio: 0.0312,
  tolerance: 0.005,
  diff: `_checks/${fixture}__render-diff/${screen}.diff.png`,
  ...over,
});
/** A planned cell as matrix.json has it. */
const cell = (fixture, mode, browser, over = {}) => ({
  id: `${fixture}/${mode}/${browser}`,
  kind: "run",
  fixture,
  mode,
  browser,
  expected: "pass",
  ticket: null,
  listed: true,
  required: true,
  ...over,
});

describe("what counts as a WebKit-only bug, and its age", () => {
  it("0 bugs: gate 10 holds, and the section says so", () => {
    const gate = webkitOnly({ issues: [], at: NOW });
    expect(gate.bugs).toEqual([]);
    expect(gate.holds).toBe(true);
    expect(gate.markdown).toMatch(/^### WebKit-only bugs\n/);
    expect(gate.markdown).toContain("Open WebKit-only bugs: **0**, older than a week: **0**.");
    expect(gate.markdown).not.toContain("| Bug |");
    expect(gate.markdown.split("\n").at(-1)).toBe("Verdict: **gate 10 holds**.");
    expect(gate.markdown).not.toMatch(/electron/i);
  });

  it("says the macOS fidelity plan (#231): Check in Chrome now, Chromium frames through Tauri's CEF runtime later", () => {
    expect(PLAN_LINE).toContain("(master doc, Decisions, Desktop shell)");
    expect(PLAN_LINE).toContain("Check in Chrome");
    expect(PLAN_LINE).toContain("Tauri's CEF runtime once it is stable");
    expect(PLAN_LINE).not.toMatch(/electron/i);
    for (const gate of [
      webkitOnly({ issues: [], at: NOW }),
      webkitOnly({ issues: null, partial: true, at: NOW }),
      webkitOnly({ issues: [issue(5, { created_at: daysAgo(8) })], at: NOW }),
    ]) {
      const paragraphs = gate.markdown.split("\n\n");
      expect(paragraphs).toContain(PLAN_LINE);
      expect(paragraphs[1]).toMatch(/^Gate 10 /);
      expect(gate.markdown.split("\n").at(-1)).toMatch(/^Verdict: /);
      expect(staleIssueBody(gate)).toContain(PLAN_LINE);
    }
  });

  it("a 6-day-old bug holds; an 8-day-old one breaks gate 10", () => {
    expect(STALE_DAYS).toBe(7);
    const six = webkitOnly({ issues: [issue(5, { created_at: daysAgo(6) })], at: NOW });
    expect(six.bugs).toHaveLength(1);
    expect(six.bugs[0]).toMatchObject({ key: "#5", stale: false, since: daysAgo(6) });
    expect(six.holds).toBe(true);
    expect(six.markdown).toContain("| #5 rendering bug 5 | issue labelled `webview-rendering` | 6 days (since 2026-11-22) |");
    expect(six.markdown.split("\n").at(-1)).toBe("Verdict: **gate 10 holds**.");

    const eight = webkitOnly({ issues: [issue(5, { created_at: daysAgo(8) })], at: NOW });
    expect(eight.holds).toBe(false);
    expect(eight.stale.map((b) => b.key)).toEqual(["#5"]);
    expect(eight.markdown).toContain("| #5 rendering bug 5 | issue labelled `webview-rendering` | 8 days (since 2026-11-20), **older than a week** |");
    expect(eight.markdown.split("\n").at(-1)).toBe("Verdict: **gate 10 broken: 1 WebKit-only bug older than a week**.");
    expect(eight.marker).toBe("<!-- webkit-only-stale: #5 -->");
    // Exactly a week is not older than a week.
    expect(webkitOnly({ issues: [issue(5, { created_at: daysAgo(7) })], at: NOW }).holds).toBe(true);
  });

  it("an excused WebKit cell with no ticket is aged from the trend history", () => {
    const budgets = { schemaVersion: 1, cells: { "c/plugin/webkit": { $comment: "WebKit clips the frame", required: false } } };
    const gate = webkitOnly({
      results: [webkit("c", "plugin", failing())],
      budgets,
      issues: [],
      at: NOW,
      history: { "c/plugin/webkit": daysAgo(9) },
    });
    expect(gate.bugs).toHaveLength(1);
    expect(gate.bugs[0]).toMatchObject({ key: "c/plugin/webkit", ticket: null, since: daysAgo(9), stale: true });
    expect(gate.cells[0].why).toBe('fail: the frame rendered blank, excused in budgets.json (`cells["c/plugin/webkit"]`)');
    expect(gate.markdown).toContain(
      '| `c/plugin/webkit` | `c/plugin/webkit`: fail: the frame rendered blank, excused in budgets.json (`cells["c/plugin/webkit"]`) | 9 days (since 2026-11-19), **older than a week** |',
    );
    expect(gate.holds).toBe(false);
    // The next history keeps the first nightly, not this one.
    expect(gate.history).toEqual({ "c/plugin/webkit": daysAgo(9) });

    // Not in the history yet: since the previous run, when that run failed too; else since this run.
    const fromPrevious = webkitOnly({
      results: [webkit("c", "plugin", failing())],
      budgets,
      issues: [],
      at: NOW,
      previous: [webkit("c", "plugin", failing())],
      previousAt: daysAgo(1),
    });
    expect(fromPrevious.bugs[0].since).toBe(daysAgo(1));
    const firstSeen = webkitOnly({
      results: [webkit("c", "plugin", failing())],
      budgets,
      issues: [],
      at: NOW,
      previous: [webkit("c", "plugin")],
      previousAt: daysAgo(1),
    });
    expect(firstSeen.bugs[0]).toMatchObject({ since: NOW, ageMs: 0, stale: false });
    expect(firstSeen.markdown).toContain("under a day (since 2026-11-28)");
  });

  it("a Chromium-only or Firefox failure is not counted, nor a WebKit pass (excused or not) or a slow WebKit pass", () => {
    const budgets = { schemaVersion: 1, defaults: { firstSelectableMs: 10000 }, cells: { "p/plugin/webkit": { $comment: "#50", required: false } } };
    const gate = webkitOnly({
      results: [
        result("a", "plugin", failing()),
        result("a", "zero-config", expectedFail(51)),
        result("a", "plugin", { browser: "firefox", ...failing() }),
        webkit("a", "plugin"),
        webkit("p", "plugin"),
        webkit("q", "plugin", { outcome: "unexpected-pass", expected: "fail", ticket: 52 }),
        webkit("r", "plugin", { timings: { firstSelectableMs: 99000 } }),
      ],
      plan: { cells: [cell("a", "plugin", "chromium", { expected: "fail", ticket: 53 })] },
      budgets,
      issues: [],
      at: NOW,
    });
    expect(gate.cells).toEqual([]);
    expect(gate.bugs).toEqual([]);
    expect(gate.holds).toBe(true);
  });

  it("two cells naming one ticket count once, aged from the older cell; with a labelled issue of that number, from the issue", () => {
    const results = [webkit("a", "plugin", expectedFail(7)), webkit("a", "zero-config", expectedFail(7))];
    const history = { "a/plugin/webkit": daysAgo(3), "a/zero-config/webkit": daysAgo(10) };
    const cellsOnly = webkitOnly({ results, issues: [], at: NOW, history });
    expect(cellsOnly.bugs).toHaveLength(1);
    expect(cellsOnly.bugs[0]).toMatchObject({ key: "#7", since: daysAgo(10), stale: true });
    expect(cellsOnly.markdown).toContain(
      "| #7 | `a/plugin/webkit`: expected failure; `a/zero-config/webkit`: expected failure | 10 days (since 2026-11-18), **older than a week** |",
    );

    const withIssue = webkitOnly({ results, issues: [issue(7, { created_at: daysAgo(2) })], at: NOW, history });
    expect(withIssue.bugs).toHaveLength(1);
    expect(withIssue.bugs[0]).toMatchObject({ key: "#7", since: daysAgo(2), stale: false });
    expect(withIssue.markdown).toContain(
      "| #7 rendering bug 7 | issue labelled `webview-rendering`; `a/plugin/webkit`: expected failure; `a/zero-config/webkit`: expected failure | 2 days (since 2026-11-26) |",
    );
  });

  it("lists the oldest first and names only the stale ones in the marker", () => {
    const gate = webkitOnly({
      results: [webkit("b", "plugin", expectedFail(8))],
      issues: [issue(9, { created_at: daysAgo(20) }), issue(3, { created_at: daysAgo(1) })],
      at: NOW,
      history: { "b/plugin/webkit": daysAgo(12) },
    });
    expect(gate.bugs.map((b) => b.key)).toEqual(["#9", "#8", "#3"]);
    expect(gate.marker).toBe("<!-- webkit-only-stale: #8,#9 -->");
    expect(gate.markdown.split("\n").at(-1)).toBe("Verdict: **gate 10 broken: 2 WebKit-only bugs older than a week**.");
  });

  it("an excuse of fixture/mode covers the WebKit cell; a planned expected failure with no result still counts", () => {
    const budgets = { schemaVersion: 1, cells: { "e/plugin": { $comment: "#43", required: false } } };
    expect(webkitCell("e/plugin/webkit", { result: webkit("e", "plugin", failing()), budgets })).toMatchObject({ ticket: 43 });
    expect(webkitCell("f/plugin/webkit", { cell: cell("f", "plugin", "webkit", { expected: "fail", ticket: 44 }) })).toEqual({
      id: "f/plugin/webkit",
      ticket: 44,
      why: "marked as an expected failure, no result in this run",
    });
    expect(webkitCell("g/plugin/webkit", { cell: cell("g", "plugin", "webkit") })).toBeNull();
  });

  it("reads the issue list without trusting it, and keeps when each issue was opened", () => {
    expect(webkitIssues(null)).toEqual([]);
    expect(webkitIssues({ number: 1 })).toEqual([]);
    expect(
      webkitIssues([
        issue(3),
        issue(1),
        issue(1),
        issue(2, { pull_request: { url: "x" } }),
        issue(4, { state: "closed" }),
        issue(5, { labels: [{ name: "bug" }] }),
        issue(6, { labels: [WEBKIT_LABEL] }),
        { title: "no number" },
        "junk",
        null,
        issue(-1),
      ]).map((i) => i.number),
    ).toEqual([1, 3, 6]);
    expect(webkitIssues([{ number: 8, created_at: "not a date" }])).toEqual([{ number: 8, title: "", url: null, createdAt: null }]);
    // No date on the issue and no cell: its age is unknown, and it breaks nothing.
    const gate = webkitOnly({ issues: [{ number: 8 }], at: NOW });
    expect(gate.bugs[0]).toMatchObject({ key: "#8", since: null, ageMs: null, stale: false });
    expect(gate.markdown).toContain("| #8 | issue labelled `webview-rendering` | unknown |");
  });

  it("a title with a pipe or a newline stays in its table cell", () => {
    const gate = webkitOnly({ issues: [issue(4, { title: "a | b\nc" })], at: NOW });
    expect(gate.markdown).toContain("| #4 a \\| b c | issue labelled");
  });

  it("says when the issues are not in the list, and when only a part of the matrix ran", () => {
    expect(webkitOnly({ issues: null, unread: "the issue list could not be read (x.json)", at: NOW }).markdown).toContain(
      "The open `webview-rendering` issues are not in this list: the issue list could not be read (x.json). Only the WebKit cells are counted.",
    );
    expect(webkitOnly({ issues: [], at: NOW }).markdown).not.toContain("not in this list");
    expect(webkitOnly({ issues: [], partial: true, at: NOW }).markdown).toContain("A part of the matrix ran: WebKit cells outside it are not counted.");
  });

  it("the issue body starts with the marker and names the stale bugs, the commit and gate 10", () => {
    const gate = webkitOnly({ issues: [issue(5, { created_at: daysAgo(8) })], at: NOW });
    const body = staleIssueBody(gate, "fedcba9");
    expect(body.split("\n")[0]).toBe(gate.marker);
    expect(body).toContain("At `fedcba9` the compat matrix has 1 WebKit-only bug older than a week: #5.");
    expect(body).toContain("### WebKit-only bugs");
    expect(body).not.toMatch(/electron/i);
  });

  it("ageWords", () => {
    expect([ageWords(null), ageWords(0), ageWords(23 * 3600e3), ageWords(24 * 3600e3), ageWords(8.5 * 24 * 3600e3)]).toEqual([
      "unknown",
      "under a day",
      "under a day",
      "1 day",
      "8 days",
    ]);
  });
});

describe("WebKit-only differences (the render-diff check, #225) in the count", () => {
  it("each screen over its tolerance is one bug with its ratio and diff, keyed so it is never a cell id", () => {
    const gate = webkitOnly({
      issues: [],
      at: NOW,
      differences: [difference("vite-react19"), difference("vite-react19", "login", { route: "/login", ratio: 0.011 })],
    });
    expect(gate.bugs.map((b) => b.key)).toEqual(["render-diff:vite-react19/login", "render-diff:vite-react19/start"]);
    expect(differenceKey("a", "b")).toBe(`${DIFFERENCE_PREFIX}a/b`);
    expect(gate.bugs[0]).toMatchObject({ ticket: null, since: NOW, ageMs: 0, stale: false });
    expect(gate.holds).toBe(true);
    expect(gate.markdown).toContain("Open WebKit-only bugs: **2**, older than a week: **0**.");
    expect(gate.markdown).toContain("WebKit-only differences (a render-diff screen over its tolerance), one per fixture and screen");
    expect(gate.markdown).toContain(
      "| vite-react19 start (`/`) | WebKit-only difference: 3.12% of pixels differ from Chromium (tolerance 0.50%), diff `_checks/vite-react19__render-diff/start.diff.png` | under a day (since 2026-11-28) |",
    );
    expect(gate.markdown).toContain("| vite-react19 login (`/login`) | WebKit-only difference: 1.10% of pixels differ");
    expect(gate.history).toEqual({ "render-diff:vite-react19/login": NOW, "render-diff:vite-react19/start": NOW });
    // The paragraph that opens with gate 10 stays the second one.
    expect(gate.markdown.split("\n\n")[1]).toMatch(/^Gate 10 /);
  });

  it("is aged from the history; else from the last full run that had it too; else from this run", () => {
    const history = { "render-diff:a/start": daysAgo(8) };
    const gate = webkitOnly({
      issues: [],
      at: NOW,
      history,
      previousAt: daysAgo(1),
      previousDifferences: [difference("b")],
      differences: [difference("a"), difference("b"), difference("c")],
    });
    const since = Object.fromEntries(gate.bugs.map((b) => [b.key, b.since]));
    expect(since).toEqual({ "render-diff:a/start": daysAgo(8), "render-diff:b/start": daysAgo(1), "render-diff:c/start": NOW });
    expect(gate.history).toEqual(since);
    // A history time after this run is not believed.
    expect(
      webkitOnly({ issues: [], at: NOW, history: { "render-diff:a/start": "2027-01-01T00:00:00.000Z" }, differences: [difference("a")] }).bugs[0].since,
    ).toBe(NOW);
  });

  it("8 days over its tolerance breaks gate 10 and is named in the marker and the issue body", () => {
    const gate = webkitOnly({ issues: [], at: NOW, history: { "render-diff:a/start": daysAgo(8) }, differences: [difference("a")] });
    expect(gate.holds).toBe(false);
    expect(gate.stale.map((b) => b.key)).toEqual(["render-diff:a/start"]);
    expect(gate.marker).toBe("<!-- webkit-only-stale: render-diff:a/start -->");
    expect(gate.markdown).toContain("8 days (since 2026-11-20), **older than a week** |");
    expect(gate.markdown.split("\n").at(-1)).toBe("Verdict: **gate 10 broken: 1 WebKit-only bug older than a week**.");
    expect(staleIssueBody(gate, "fedcba9")).toContain("1 WebKit-only bug older than a week: render-diff:a/start.");
  });

  it("a screen within its tolerance drops out of the history; one that could not be shot keeps its entry without counting", () => {
    const history = {
      "render-diff:a/start": daysAgo(5),
      "render-diff:a/login": daysAgo(5),
      "render-diff:b/start": daysAgo(5),
      "render-diff:c/start": daysAgo(5),
      "a/plugin/webkit": daysAgo(5),
    };
    const gate = webkitOnly({
      issues: [],
      at: NOW,
      history,
      differences: [],
      notShot: [
        { fixture: "a", screen: "login" },
        { fixture: "b", screen: null },
      ],
    });
    expect(gate.bugs).toEqual([]);
    expect(gate.history).toEqual({ "render-diff:a/login": daysAgo(5), "render-diff:b/start": daysAgo(5) });
  });
});

describe("the trend history (lib/trend.mjs)", () => {
  it("keeps a cell's first nightly; without one, uses the previous run when it failed there too; never a time after this run", () => {
    const since = notPassingSince({
      ids: ["a/plugin/webkit", "b/plugin/webkit", "c/plugin/webkit", "d/plugin/webkit"],
      at: NOW,
      history: { "a/plugin/webkit": daysAgo(5), "d/plugin/webkit": daysAgo(-2) },
      previous: [webkit("b", "plugin", failing()), webkit("c", "plugin")],
      previousAt: daysAgo(1),
    });
    expect(since).toEqual({ "a/plugin/webkit": daysAgo(5), "b/plugin/webkit": daysAgo(1), "c/plugin/webkit": NOW, "d/plugin/webkit": NOW });
  });

  it("reads a history file without trusting it", () => {
    expect(readHistory(null)).toEqual({});
    expect(readHistory({ cells: [] })).toEqual({});
    expect(readHistory({ cells: { a: "2026-11-20T00:00:00Z", b: "junk", c: 4 } })).toEqual({ a: "2026-11-20T00:00:00.000Z" });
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
  const matrixOf = (startedAt) => ({ schemaVersion: 1, full: true, startedAt, notes: [], environment: { commit: "fedcba9" }, plan: { cells: [], checks: [] } });

  it("reads --issues: a list, or why there is none", () => {
    expect(readIssues(null)).toEqual({ issues: null, unread: "no issue list was given (--issues)" });
    expect(readIssues(join(tmp, "missing.json")).unread).toMatch(/could not be read/);
    expect(readIssues(issuesFile("{not json")).unread).toMatch(/could not be read/);
    expect(readIssues(issuesFile({ message: "Resource not accessible by integration" })).unread).toMatch(/is not a JSON list/);
    expect(readIssues(issuesFile([issue(1)])).issues).toHaveLength(1);
  });

  it("ends the table and the job summary with the WebKit-only bugs; writes the issue body only when gate 10 is broken; carries the history; the exit code is the table's", () => {
    const prev = writeResults(fresh(), [webkit("a", "plugin", expectedFail(40))], matrixOf(daysAgo(1)));
    const dir = writeResults(fresh(), [result("a", "plugin"), webkit("a", "plugin", expectedFail(40))], matrixOf(NOW));
    for (const [opened, broken] of [
      [6, false],
      [8, true],
    ]) {
      writeFileSync(join(prev, HISTORY_FILE), JSON.stringify({ schemaVersion: 1, cells: { "a/plugin/webkit": daysAgo(4) } }));
      const files = fresh();
      const t = io();
      const args = [
        dir,
        "--trend",
        "--budgets",
        budgetsFile(),
        "--previous",
        prev,
        "--summary",
        join(files, "summary.md"),
        "--issues",
        issuesFile([issue(100, { created_at: daysAgo(opened) })]),
        "--gate",
        join(files, "stale.md"),
        "--history",
        join(files, HISTORY_FILE),
      ];
      expect(trendMain(args, t)).toBe(0);
      const text = t.lines.out.join("\n");
      expect(text).toContain("### WebKit-only bugs");
      expect(text).toContain(`| #100 rendering bug 100 | issue labelled \`webview-rendering\` | ${opened} days`);
      expect(text).toContain("| #40 | `a/plugin/webkit`: expected failure | 4 days (since 2026-11-24) |");
      expect(text).not.toMatch(/electron/i);
      expect(text).toContain(PLAN_LINE);
      const summary = readFileSync(join(files, "summary.md"), "utf8");
      expect(summary).toContain(PLAN_LINE);
      expect(summary).toMatch(/^## Compat matrix at `fedcba9`: no required cell regressed\n/);
      expect(summary).toContain("### WebKit-only bugs\n\nGate 10");
      expect(summary.trimEnd().endsWith(broken ? "Verdict: **gate 10 broken: 1 WebKit-only bug older than a week**." : "Verdict: **gate 10 holds**.")).toBe(
        true,
      );
      expect(existsSync(join(files, "stale.md"))).toBe(broken);
      if (broken) expect(readFileSync(join(files, "stale.md"), "utf8").split("\n")[0]).toBe("<!-- webkit-only-stale: #100 -->");
      expect(JSON.parse(readFileSync(join(files, HISTORY_FILE), "utf8"))).toEqual({ schemaVersion: 1, at: NOW, cells: { "a/plugin/webkit": daysAgo(4) } });
    }
  });

  it("with no history in the last run, a cell that failed there too is aged from that run's start", () => {
    const prev = writeResults(fresh(), [webkit("a", "plugin", failing())], matrixOf(daysAgo(1)));
    const dir = writeResults(fresh(), [webkit("a", "plugin", failing())], matrixOf(NOW));
    const files = fresh();
    const t = io();
    trendMain(
      [
        dir,
        "--budgets",
        budgetsFile({ cells: { "a/plugin/webkit": { required: false } } }),
        "--previous",
        prev,
        "--issues",
        issuesFile([]),
        "--history",
        join(files, HISTORY_FILE),
      ],
      t,
    );
    expect(t.lines.out.join("\n")).toContain("| `a/plugin/webkit` | `a/plugin/webkit`: fail: the frame rendered blank");
    expect(JSON.parse(readFileSync(join(files, HISTORY_FILE), "utf8")).cells).toEqual({ "a/plugin/webkit": daysAgo(1) });
  });

  it("counts the render-diff checks' WebKit-only differences in gate 10, aged across runs through the history file", () => {
    const renderDiff = (dir, screens, error = null) => {
      mkdirSync(join(dir, "_checks", "vite-react19__render-diff"), { recursive: true });
      writeFileSync(
        join(dir, "_checks", "vite-react19__render-diff", "render-diff.json"),
        JSON.stringify({ fixture: "vite-react19", tolerance: 0.005, screens, error }),
      );
      return dir;
    };
    const over = { screen: "start", route: "/", ratio: 0.0312, over: true, files: { diff: "start.diff.png" } };
    const prev = renderDiff(writeResults(fresh(), [], matrixOf(daysAgo(9))), [over]);
    writeFileSync(join(prev, HISTORY_FILE), JSON.stringify({ schemaVersion: 1, cells: { "render-diff:vite-react19/start": daysAgo(9) } }));
    const dir = renderDiff(writeResults(fresh(), [], matrixOf(NOW)), [over]);
    const files = fresh();
    const t = io();
    expect(
      trendMain(
        [
          dir,
          "--budgets",
          budgetsFile(),
          "--previous",
          prev,
          "--issues",
          issuesFile([]),
          "--gate",
          join(files, "stale.md"),
          "--history",
          join(files, HISTORY_FILE),
        ],
        t,
      ),
    ).toBe(0);
    const text = t.lines.out.join("\n");
    expect(text.indexOf("### WebKit-only differences")).toBeLessThan(text.indexOf("### WebKit-only bugs"));
    expect(text).toContain("Open WebKit-only bugs: **1**, older than a week: **1**.");
    expect(text).toContain(
      "| vite-react19 start (`/`) | WebKit-only difference: 3.12% of pixels differ from Chromium (tolerance 0.50%), diff `_checks/vite-react19__render-diff/start.diff.png` | 9 days (since 2026-11-19), **older than a week** |",
    );
    expect(readFileSync(join(files, "stale.md"), "utf8").split("\n")[0]).toBe("<!-- webkit-only-stale: render-diff:vite-react19/start -->");
    expect(JSON.parse(readFileSync(join(files, HISTORY_FILE), "utf8")).cells).toEqual({ "render-diff:vite-react19/start": daysAgo(9) });

    // The next night WebKit does not start: nothing is counted, and the screen keeps its age.
    const notShot = renderDiff(writeResults(fresh(), [], matrixOf(NOW)), [], "browserType.launch: Executable doesn't exist");
    const later = fresh();
    trendMain([notShot, "--budgets", budgetsFile(), "--previous", prev, "--issues", issuesFile([]), "--history", join(later, HISTORY_FILE)], io());
    expect(JSON.parse(readFileSync(join(later, HISTORY_FILE), "utf8")).cells).toEqual({ "render-diff:vite-react19/start": daysAgo(9) });
  });

  it("a missing issue list (the fetch failed) costs the issues' share, not the report", () => {
    const dir = writeResults(fresh(), [webkit("a", "plugin", failing())]);
    const t = io();
    expect(
      trendMain([dir, "--budgets", budgetsFile({ cells: { "a/plugin/webkit": { required: false } } }), "--issues", join(tmp, "no-such.json")], {
        ...t,
        now: () => new Date(NOW),
      }),
    ).toBe(0);
    const text = t.lines.out.join("\n");
    expect(text).toContain("Open WebKit-only bugs: **1**");
    expect(text).toMatch(/The open `webview-rendering` issues are not in this list: the issue list could not be read/);
  });

  it("--dry-run prints the WebKit-only bugs with ages and the verdict, and goes to no network", () => {
    const t = io();
    expect(
      trendMain(["--dry-run", "--issues", issuesFile([issue(100, { created_at: daysAgo(3) })])], {
        ...t,
        defaultDir: join(tmp, "no-results"),
        now: () => new Date(NOW),
      }),
    ).toBe(0);
    const text = t.lines.out.join("\n");
    expect(text).toMatch(
      /### WebKit-only bugs\n\nGate 10 \(master doc, Designer panel, the ditch-Figma gate, test 10\): no open WebKit-only bug older than a week\. Open WebKit-only bugs: \*\*\d+\*\*/,
    );
    expect(text).toContain("| #100 rendering bug 100 | issue labelled `webview-rendering` | 3 days (since 2026-11-25) |");
    expect(text).toMatch(/Verdict: \*\*gate 10 (holds|broken: \d+ WebKit-only bugs? older than a week)\*\*\./);
    expect(text).not.toMatch(/electron/i);
    expect(text).toContain(PLAN_LINE);
    expect(text.indexOf("### WebKit-only bugs")).toBeLessThan(text.indexOf("dry run: nothing was started"));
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
        env: {
          ...process.env,
          PATH: [join(dir, "bin"), process.env.PATH].join(delimiter),
          GITHUB_REPOSITORY: "o/r",
          GITHUB_STEP_SUMMARY: summary,
          RUNNER_TEMP: dir,
          STALE_TITLE: "WebKit-only bug older than a week",
          WEBKIT_LABEL: "webview-rendering",
          ...env,
        },
      });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) =>
        done({ code, err, dir, log: existsSync(log) ? readFileSync(log, "utf8") : "", summary: existsSync(summary) ? readFileSync(summary, "utf8") : "" }),
      );
    });

  it("has no Electron wording left", () => {
    expect(yml).not.toMatch(/electron/i);
    expect(yml).not.toContain("GATE_TITLE");
  });

  it("the matrix job reads the open webview-rendering issues with gh api REST, with the permissions it had", () => {
    const step = stepScript("the open webview-rendering issues (for the WebKit-only bugs)");
    expect(step).toContain('gh api "repos/$GITHUB_REPOSITORY/issues?state=open&labels=webview-rendering&per_page=100" > "$ISSUES.part"');
    expect(job("matrix")).toMatch(
      /- name: the open webview-rendering issues \(for the WebKit-only bugs\)\n\s+if: always\(\) && steps\.plan\.outcome == 'success'\n\s+env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}\n/,
    );
    expect(job("matrix")).toMatch(/permissions:\n\s+contents: read\n\s+actions: read\n\s+pull-requests: read\n\s+outputs:/);
    expect(job("matrix")).not.toMatch(/issues: (read|write)/);
    expect(job("notify")).toMatch(/permissions:\n\s+actions: read\n\s+issues: write\n/);
    expect(yml).not.toMatch(/gh (issue|pr) |graphql/);
    expect(stepScript("check the inputs")).toContain('echo "ISSUES=$RUNNER_TEMP/compat-webview-issues.json"');
    expect(yml.indexOf("- name: the open webview-rendering issues")).toBeLessThan(yml.indexOf("- name: the table, against the budgets and the last run"));
    // The history is written into the results folder, which the upload keeps for the next run.
    expect(stepScript("the table, against the budgets and the last run")).toContain(`--history "$OUT/${HISTORY_FILE}"`);
  });

  it("a failed read leaves no issue file and does not fail the job", async () => {
    const ok = await runStep("the open webview-rendering issues (for the WebKit-only bugs)", {
      answers: [["issues?state=open", "echo '[{\"number\":1}]'"]],
      env: { ISSUES: join(tmp, "ok-issues.json") },
    });
    expect(ok.code, ok.err).toBe(0);
    expect(JSON.parse(readFileSync(join(tmp, "ok-issues.json"), "utf8"))).toEqual([{ number: 1 }]);
    const bad = await runStep("the open webview-rendering issues (for the WebKit-only bugs)", {
      answers: [["issues?state=open", 'echo \'{"message":"x"}\'; exit 1']],
      env: { ISSUES: join(tmp, "bad-issues.json") },
    });
    expect(bad.code, bad.err).toBe(0);
    expect(existsSync(join(tmp, "bad-issues.json"))).toBe(false);
    expect(existsSync(join(tmp, "bad-issues.json.part"))).toBe(false);
  });

  it("the notify job makes the label when missing, and opens one platform-lane issue when a bug is older than a week", async () => {
    const name = "say when a WebKit-only bug is older than a week";
    expect(job("notify")).toMatch(/- name: say when a WebKit-only bug is older than a week\n\s+if: needs\.matrix\.outputs\.full == 'true'\n/);
    expect(job("notify")).toMatch(/STALE_TITLE: "WebKit-only bug older than a week"\n\s+WEBKIT_LABEL: "webview-rendering"/);
    // Holds (no file): the label is made, no issue is touched.
    const quiet = await runStep(name, { answers: [["labels -f", "true"]], env: { FILES: join(tmp, "nothing-here") } });
    expect(quiet.code, quiet.err).toBe(0);
    expect(quiet.log).toContain("gh api repos/o/r/labels/webview-rendering --silent");
    expect(quiet.log).toMatch(/gh api repos\/o\/r\/labels -f name=webview-rendering -f color=[0-9a-f]{6} -f description=.+ --silent/);
    expect(quiet.log).not.toContain("issues");
    expect(quiet.summary).toContain("made the webview-rendering label");

    // Broken, no open issue: one is opened with the board's labels.
    const files = fresh();
    writeFileSync(join(files, "webkit-only-stale.md"), "<!-- webkit-only-stale: #1,#2 -->\nbody\n");
    const opened = await runStep(name, {
      answers: [
        ["labels/webview-rendering", "true"],
        ["issues?state=open", "true"],
        ["issues -f title", "echo https://github.com/o/r/issues/9"],
      ],
      env: { FILES: files },
    });
    expect(opened.code, opened.err).toBe(0);
    expect(opened.log).not.toContain("labels -f name");
    expect(opened.log).toContain(
      `gh api repos/o/r/issues -f title=WebKit-only bug older than a week -F body=@${files}/webkit-only-stale.md -f labels[]=todo -f labels[]=P2 -f labels[]=lane:platform --jq .html_url`,
    );
    expect(opened.summary).toContain("WebKit-only bug older than a week: opened https://github.com/o/r/issues/9");

    // Broken, an open issue that already says this list: nothing posted. A new list: a comment.
    const said = await runStep(name, {
      answers: [
        ["labels/webview-rendering", "true"],
        ["issues?state=open", "echo 9"],
        ["issues/9 --jq .body", "echo '<!-- webkit-only-stale: #1,#2 -->'"],
        ["comments?per_page", "true"],
      ],
      env: { FILES: files },
    });
    expect(said.code, said.err).toBe(0);
    expect(said.summary).toContain("already said on #9");
    expect(said.log).not.toContain("-F body=@");
    writeFileSync(join(files, "webkit-only-stale.md"), "<!-- webkit-only-stale: #1,#2,#3 -->\nbody\n");
    const commented = await runStep(name, {
      answers: [
        ["labels/webview-rendering", "true"],
        ["issues?state=open", "echo 9"],
        ["issues/9 --jq .body", "echo '<!-- webkit-only-stale: #1,#2 -->'"],
        ["comments?per_page", "true"],
        ["issues/9/comments -F", "echo url"],
      ],
      env: { FILES: files },
    });
    expect(commented.code, commented.err).toBe(0);
    expect(commented.log).toContain(`gh api repos/o/r/issues/9/comments -F body=@${files}/webkit-only-stale.md --jq .html_url`);
    expect(commented.summary).toContain("WebKit-only bug older than a week: commented on #9");
  }, 30_000);
});
