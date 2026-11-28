// The Electron gate (#181). The architecture's Desktop choice is Tauri 2 with a Node sidecar, with a
// gate: "if WebKit or WebView2 rendering bugs pass 5 open in the compat matrix, try Electron for
// Chromium-identical frames" (master doc, ARCH-Target, Choices, Desktop). This counts those bugs so
// the nightly report can say whether the gate is reached. It only reports: trying Electron is a
// decision for the platform lane once it is.
//
// What counts as one open WebKit/WebView2 rendering bug:
//   - an open issue labelled `webview-rendering` (GATE_LABEL). File a rendering bug seen in Tauri's
//     webview (WKWebView on macOS, WebKitGTK on Linux, WebView2 on Windows) under that label, matrix
//     cell or not. WebView2 is Chromium (Edge), so the matrix has no cell of its own for it: its bugs
//     come in only as labelled issues.
//   - a compat cell in WebKit (GATE_BROWSERS; Firefox is no Tauri webview) that does not pass: an
//     expected failure (`expected: "fail"` in the fixture's compat.json), a failing run, or a cell
//     excused with `required: false` in budgets.json that did not pass (or had no result this run).
//     A WebKit cell that passes counts nothing, excused or not; one that passes but is slower than its
//     budget is a speed problem, not a rendering bug, and counts nothing either.
// One bug is one ticket: cells that name the same ticket (in compat.json or the `$comment` of their
// budgets.json entry) count once, and once with the labelled issue of that number. A cell that names
// no ticket counts on its own.
// The gate is reached when the count passes the threshold: more than GATE_THRESHOLD (5) open.
// Pure functions: report.mjs reads the results and the issue list and writes what this returns.
import { budgetFor, DEFAULT_BROWSER, resultCellId } from "./matrix.mjs";
import { cellWaiver, judgeCell } from "./trend.mjs";

export const GATE_LABEL = "webview-rendering";
export const GATE_THRESHOLD = 5;
export const GATE_BROWSERS = ["webkit"];
export const GATE_TITLE = "Electron gate reached";
export const GATE_SOURCE = "ARCH-Target Choices, Desktop";

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const labelName = (l) => (typeof l === "string" ? l : isObject(l) ? l.name : undefined);

/**
 * The open `webview-rendering` issues in a list as the GitHub REST API returns it
 * (`GET /repos/{owner}/{repo}/issues?labels=webview-rendering&state=open`). Read without trusting it:
 * pull requests (the issues endpoint lists them too), closed issues, entries without a number and,
 * when an entry lists its labels, ones without the label are left out. Sorted by number, each once.
 */
export function gateIssues(issues) {
  if (!Array.isArray(issues)) return [];
  const seen = new Map();
  for (const issue of issues) {
    if (!isObject(issue) || issue.pull_request || !Number.isInteger(issue.number) || issue.number <= 0) continue;
    if (issue.state !== undefined && issue.state !== "open") continue;
    if (Array.isArray(issue.labels) && !issue.labels.some((l) => labelName(l) === GATE_LABEL)) continue;
    seen.set(issue.number, { number: issue.number, title: typeof issue.title === "string" ? issue.title : "", url: typeof issue.html_url === "string" ? issue.html_url : null });
  }
  return [...seen.values()].sort((a, b) => a.number - b.number);
}

/**
 * Why a WebKit cell counts as a rendering bug, or null when it does not.
 *   result  its parsed result.json, or undefined when it has none in this run
 *   cell    its planned cell (from matrix.json, or the plan of a dry run), or null
 */
export function gateCell(id, { result, cell = null, budgets = {} }) {
  const waiver = cellWaiver(budgets, id);
  const verdict = judgeCell(result, budgetFor(budgets, id), cell);
  const excused = waiver ? `, excused in budgets.json (\`${waiver.key}\`)` : "";
  const ticket = result?.ticket ?? cell?.ticket ?? waiver?.ticket ?? null;
  if (verdict.status === "pass" || verdict.status === "unexpected-pass") return null;
  if (verdict.status === "expected-fail") return { id, ticket, why: `expected failure${excused}` };
  if (!result) {
    // No result here: only a mark says there is a bug (an expected failure, or an excuse).
    if (cell?.expected === "fail") return { id, ticket, why: `marked as an expected failure, no result in this run${excused}` };
    if (waiver) return { id, ticket, why: `excused in budgets.json (\`${waiver.key}\`), no result in this run` };
    return null;
  }
  if (result.outcome === "pass") return null; // over a time or accuracy budget: not a rendering bug
  return { id, ticket, why: `${result.outcome}${result.reasons?.length ? `: ${result.reasons[0]}` : ""}${excused}` };
}

/**
 * The gate, from this run's results and the open issues.
 *   results    this run's parsed result.json files (every browser; only WebKit cells are looked at)
 *   plan       `{ cells }` the run was meant to do, or null (then only cells with a result are seen)
 *   budgets    the parsed budgets.json (its `required: false` excuses)
 *   issues     the open-issue list as the REST API returns it, or null when it could not be had
 *   unread     with `issues: null`, why there is no list (said in the report)
 *   partial    the run was a part of the matrix: said, since cells outside it are not counted
 * Returns `{ count, threshold, reached, bugs, cells, issues, markdown, marker }`. `bugs` are what is
 * counted, one per ticket (or per cell without one); `marker` names them for the issue that says the
 * gate is reached, so the same list is not posted twice.
 */
export function electronGate({ results = [], plan = null, budgets = {}, issues = null, unread = "no issue list was given", partial = false, threshold = GATE_THRESHOLD } = {}) {
  const byId = new Map(results.map((r) => [resultCellId(r), r]));
  const planned = new Map((plan?.cells ?? []).map((c) => [c.id, c]));
  const ids = [...new Set([...planned.keys(), ...byId.keys()])].filter((id) => GATE_BROWSERS.includes(id.split("/")[2] ?? DEFAULT_BROWSER)).sort();
  const cells = ids.map((id) => gateCell(id, { result: byId.get(id), cell: planned.get(id) ?? null, budgets })).filter(Boolean);
  const open = gateIssues(issues);

  const bugs = new Map();
  for (const issue of open) bugs.set(`#${issue.number}`, { key: `#${issue.number}`, issue, cells: [] });
  for (const c of cells) {
    const key = c.ticket ? `#${c.ticket}` : c.id;
    if (!bugs.has(key)) bugs.set(key, { key, issue: null, ticket: c.ticket, cells: [] });
    bugs.get(key).cells.push(c);
  }
  const list = [...bugs.values()];
  const count = list.length;
  const reached = count > threshold;
  const marker = `<!-- electron-gate: ${list.map((b) => b.key).sort().join(",")} -->`;

  const lines = [
    "### Electron gate",
    "",
    `Open WebKit/WebView2 rendering bugs: **${count}**. The gate is reached at more than ${threshold}: ${reached ? `**gate reached: try Electron** (${GATE_SOURCE}).` : "gate not reached."}`,
    "",
    `Counted: open issues labelled \`${GATE_LABEL}\`, and WebKit cells that do not pass (an expected failure, a failing run, an excuse in budgets.json); one per ticket.`,
  ];
  if (issues === null) lines.push(`The open \`${GATE_LABEL}\` issues are not in this count: ${unread}. Only the WebKit cells are counted.`);
  if (partial) lines.push("A part of the matrix ran: WebKit cells outside it are not counted.");
  if (list.length) {
    lines.push("");
    for (const bug of list) {
      const head = bug.issue ? `#${bug.issue.number}${bug.issue.title ? ` ${bug.issue.title}` : ""} (issue labelled \`${GATE_LABEL}\`)` : bug.ticket ? `#${bug.ticket}` : `\`${bug.key}\``;
      const what = bug.cells.map((c) => (bug.ticket || bug.issue ? `\`${c.id}\`: ${c.why}` : c.why));
      lines.push(`- ${head}${what.length ? `: ${what.join("; ")}` : ""}`);
    }
  }
  return { count, threshold, reached, bugs: list, cells, issues: open, marker, markdown: lines.join("\n") };
}

/** The body of the issue that says the gate is reached: the marker first, then the section. */
export function gateIssueBody(gate, commit = "unknown") {
  return [
    gate.marker,
    `At \`${commit}\` the compat matrix counts ${gate.count} open WebKit/WebView2 rendering bugs, more than the ${gate.threshold} of the Electron gate (${GATE_SOURCE}: "if WebKit or WebView2 rendering bugs pass 5 open in the compat matrix, try Electron for Chromium-identical frames").`,
    "",
    "This only reports the gate. Whether to try Electron is the platform lane's decision: fix or close bugs below, or plan an Electron trial.",
    "",
    gate.markdown,
    "",
  ].join("\n");
}
