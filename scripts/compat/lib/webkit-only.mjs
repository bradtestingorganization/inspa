// WebKit-only bugs and their age (#223). The master doc keeps Tauri and drops the Electron fallback
// (Designer panel, P0-5, decided 28 Nov: "Tauri (Rust) stays for speed and footprint; no Electron
// ... the compat matrix tracks WebKit-only differences"). Gate test 10 of the ditch-Figma gate holds
// while there is "no open WebKit-only bug older than a week". This lists those bugs with their age
// so the nightly report can say whether gate 10 holds. The section also says the macOS fidelity plan
// (#231, master doc, Decisions, Desktop shell): Check in Chrome now, and Chromium frames through
// Tauri's CEF runtime once it is stable (scripts/desktop/cef-watch.mjs watches for that).
//
// What counts as one open WebKit-only bug (the rules the count had before, #181):
//   - an open issue labelled `webview-rendering` (WEBKIT_LABEL): a rendering bug seen in Tauri's
//     webview and not in Chrome, matrix cell or not.
//   - a compat cell in WebKit (WEBKIT_BROWSERS) that does not pass: an expected failure (`expected:
//     "fail"` in the fixture's compat.json), a failing run, or a cell excused with `required: false`
//     in budgets.json that did not pass (or had no result this run). A WebKit cell that passes counts
//     nothing, excused or not; one that passes but is slower than its budget is a speed problem, not a
//     rendering bug. A Chromium or Firefox failure is not WebKit-only and counts nothing.
//   - a screen of the render-diff check (#225, lib/render-diff.mjs) whose WebKit screenshot differs
//     from Chromium's by more than the tolerance: a WebKit-only difference, one bug per fixture and
//     screen (DIFFERENCE_PREFIX keys, `render-diff:<fixture>/<screen>`, never a cell id).
// One bug is one ticket: cells that name the same ticket (in compat.json or the `$comment` of their
// budgets.json entry) count once, and once with the labelled issue of that number. A cell that names
// no ticket counts on its own.
// Age: an issue's `created_at`; otherwise the first nightly in the trend history (lib/trend.mjs,
// `notPassingSince`) where its cell stopped passing, the oldest of a ticket's cells; for a WebKit-only
// difference, the first nightly in the same history where its screen was over the tolerance. A screen
// that could not be shot this run keeps its history entry (it is not counted, and not forgotten), so a
// night WebKit fails to start does not reset its age. A bug older
// than STALE_DAYS (7 days) is stale, and one stale bug breaks gate 10.
// Pure functions: report.mjs reads the results, the history and the issue list and writes what
// this returns.
import { budgetFor, DEFAULT_BROWSER, resultCellId } from "./matrix.mjs";
import { percent } from "./render-diff.mjs";
import { cellWaiver, judgeCell, notPassingSince } from "./trend.mjs";

export const WEBKIT_LABEL = "webview-rendering";
export const WEBKIT_BROWSERS = ["webkit"];
export const STALE_DAYS = 7;
export const STALE_TITLE = "WebKit-only bug older than a week";
export const GATE_SOURCE = "master doc, Designer panel, the ditch-Figma gate, test 10";
export const PLAN_SOURCE = "master doc, Decisions, Desktop shell";
/** What the section says about the macOS fidelity plan: one sentence, no shell change. */
export const PLAN_LINE = `The plan for macOS (${PLAN_SOURCE}): Tauri stays; Check in Chrome opens the selected frames in the user's Chrome beside the canvas today, and Chromium frames come later through Tauri's CEF runtime once it is stable.`;

/** What a WebKit-only difference's key starts with: it never parses as a cell id. */
export const DIFFERENCE_PREFIX = "render-diff:";
/** The key of a render-diff screen in the bug list and the trend history. */
export const differenceKey = (fixture, screen) => `${DIFFERENCE_PREFIX}${fixture}/${screen}`;

const DAY_MS = 24 * 60 * 60 * 1000;
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const labelName = (l) => (typeof l === "string" ? l : isObject(l) ? l.name : undefined);
const instant = (v) => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
/** Text safe inside one Markdown table cell. */
const cellText = (s) => String(s).replace(/\r?\n/g, " ").replaceAll("|", "\\|");

/**
 * The open `webview-rendering` issues in a list as the GitHub REST API returns it
 * (`GET /repos/{owner}/{repo}/issues?labels=webview-rendering&state=open`). Read without trusting it:
 * pull requests (the issues endpoint lists them too), closed issues, entries without a number and,
 * when an entry lists its labels, ones without the label are left out. Sorted by number, each once.
 */
export function webkitIssues(issues) {
  if (!Array.isArray(issues)) return [];
  const seen = new Map();
  for (const issue of issues) {
    if (!isObject(issue) || issue.pull_request || !Number.isInteger(issue.number) || issue.number <= 0) continue;
    if (issue.state !== undefined && issue.state !== "open") continue;
    if (Array.isArray(issue.labels) && !issue.labels.some((l) => labelName(l) === WEBKIT_LABEL)) continue;
    const created = instant(issue.created_at);
    seen.set(issue.number, {
      number: issue.number,
      title: typeof issue.title === "string" ? issue.title : "",
      url: typeof issue.html_url === "string" ? issue.html_url : null,
      createdAt: created == null ? null : new Date(created).toISOString(),
    });
  }
  return [...seen.values()].sort((a, b) => a.number - b.number);
}

/**
 * Why a WebKit cell counts as a WebKit-only bug, or null when it does not.
 *   result  its parsed result.json, or undefined when it has none in this run
 *   cell    its planned cell (from matrix.json, or the plan of a dry run), or null
 */
export function webkitCell(id, { result, cell = null, budgets = {} }) {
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

/** "8 days", "1 day", "under a day". */
export function ageWords(ms) {
  if (ms == null) return "unknown";
  const days = Math.floor(ms / DAY_MS);
  return days < 1 ? "under a day" : days === 1 ? "1 day" : `${days} days`;
}

/**
 * The WebKit-only bugs of this run, with their age, and the gate 10 verdict.
 *   results     this run's parsed result.json files (every browser; only WebKit cells are looked at)
 *   plan        `{ cells }` the run was meant to do, or null (then only cells with a result are seen)
 *   budgets     the parsed budgets.json (its `required: false` excuses)
 *   issues      the open-issue list as the REST API returns it, or null when it could not be had
 *   unread      with `issues: null`, why there is no list (said in the report)
 *   partial     the run was a part of the matrix: said, since cells outside it are not counted
 *   at          when this run started (ISO time): ages are measured to it
 *   history     the last full run's trend history (`readHistory` of its HISTORY_FILE), `{}` for none
 *   previous    the last full run's results, and `previousAt` when it started (ages a cell the
 *               history does not have yet)
 *   differences          this run's WebKit-only differences (render-diff.mjs `webkitOnlyDifferences`):
 *                        each is one bug, aged from the history, else from `previousAt` when the
 *                        last full run had it too (`previousDifferences`), else from this run
 *   notShot              this run's render-diff screens that could not be shot (`{ fixture, screen }`,
 *                        `screen: null` for a whole fixture): their history entries are carried over
 *   previousDifferences  the last full run's WebKit-only differences
 * Returns `{ bugs, stale, holds, cells, differences, issues, history, marker, markdown }`: `bugs` one
 * per ticket (or per cell without one, or per WebKit-only difference), each with `since` and `ageMs`; `stale` the ones older than a week;
 * `history` the next trend history (every counted cell and since when); `marker` names the stale
 * bugs for the issue that says gate 10 is broken, so the same list is not posted twice.
 */
export function webkitOnly({
  results = [],
  plan = null,
  budgets = {},
  issues = null,
  unread = "no issue list was given",
  partial = false,
  at = new Date().toISOString(),
  history = {},
  previous = [],
  previousAt = null,
  differences = [],
  notShot = [],
  previousDifferences = [],
  staleDays = STALE_DAYS,
} = {}) {
  const now = instant(at) ?? Date.now();
  const byId = new Map(results.map((r) => [resultCellId(r), r]));
  const planned = new Map((plan?.cells ?? []).map((c) => [c.id, c]));
  const ids = [...new Set([...planned.keys(), ...byId.keys()])].filter((id) => WEBKIT_BROWSERS.includes(id.split("/")[2] ?? DEFAULT_BROWSER)).sort();
  const cells = ids.map((id) => webkitCell(id, { result: byId.get(id), cell: planned.get(id) ?? null, budgets })).filter(Boolean);
  const since = notPassingSince({ ids: cells.map((c) => c.id), at: new Date(now).toISOString(), history, previous, previousAt });
  for (const c of cells) c.since = since[c.id];
  const open = webkitIssues(issues);
  // The render-diff screens over the tolerance, aged like a cell from the history or the last full run.
  const before = instant(previousAt);
  const hadBefore = new Set(previousDifferences.map((d) => differenceKey(d.fixture, d.screen)));
  const diffs = differences.map((d) => {
    const key = differenceKey(d.fixture, d.screen);
    const known = instant(history[key]);
    const first = known != null && known <= now ? known : hadBefore.has(key) && before != null && before <= now ? before : now;
    return { ...d, key, since: new Date(first).toISOString() };
  });
  const nextHistory = { ...since };
  for (const d of diffs) nextHistory[d.key] = d.since;
  // Not shot this run: neither counted nor forgotten.
  for (const [key, at] of Object.entries(history)) {
    if (!key.startsWith(DIFFERENCE_PREFIX) || key in nextHistory) continue;
    if (notShot.some((s) => (s.screen == null ? key.startsWith(differenceKey(s.fixture, "")) : key === differenceKey(s.fixture, s.screen))))
      nextHistory[key] = at;
  }

  const byKey = new Map();
  for (const issue of open) byKey.set(`#${issue.number}`, { key: `#${issue.number}`, issue, ticket: issue.number, cells: [] });
  for (const c of cells) {
    const key = c.ticket ? `#${c.ticket}` : c.id;
    if (!byKey.has(key)) byKey.set(key, { key, issue: null, ticket: c.ticket, cells: [] });
    byKey.get(key).cells.push(c);
  }
  for (const d of diffs) byKey.set(d.key, { key: d.key, issue: null, ticket: null, cells: [], difference: d });
  const staleMs = staleDays * DAY_MS;
  const bugs = [...byKey.values()].map((bug) => {
    // The issue's opening when there is one; else the oldest of its cells (or its screen's first difference).
    const times = bug.issue?.createdAt
      ? [instant(bug.issue.createdAt)]
      : bug.difference
        ? [instant(bug.difference.since)]
        : bug.cells.map((c) => instant(c.since));
    const first = times.length ? Math.min(...times) : null;
    const ageMs = first == null ? null : Math.max(0, now - first);
    return { ...bug, since: first == null ? null : new Date(first).toISOString(), ageMs, stale: ageMs != null && ageMs > staleMs };
  });
  // Oldest first; a bug with no known age last.
  bugs.sort((a, b) => (b.ageMs ?? -1) - (a.ageMs ?? -1) || a.key.localeCompare(b.key));
  const stale = bugs.filter((b) => b.stale);
  const holds = stale.length === 0;
  const marker = `<!-- webkit-only-stale: ${stale
    .map((b) => b.key)
    .sort()
    .join(",")} -->`;

  const lines = [
    "### WebKit-only bugs",
    "",
    `Gate 10 (${GATE_SOURCE}): no open WebKit-only bug older than a week. Open WebKit-only bugs: **${bugs.length}**, older than a week: **${stale.length}**.`,
    "",
    `Counted: open issues labelled \`${WEBKIT_LABEL}\`, WebKit cells that do not pass (an expected failure, a failing run, an excuse in budgets.json), one per ticket, and WebKit-only differences (a render-diff screen over its tolerance), one per fixture and screen. Age: since the issue was opened, or since the first nightly in which its cell stopped passing or its screen first differed.`,
  ];
  if (issues === null) lines.push(`The open \`${WEBKIT_LABEL}\` issues are not in this list: ${unread}. Only the WebKit cells are counted.`);
  if (partial) lines.push("A part of the matrix ran: WebKit cells outside it are not counted.");
  lines.push("", PLAN_LINE);
  if (bugs.length) {
    lines.push("", "| Bug | Cell or issue | Age |", "| --- | --- | --- |");
    for (const bug of bugs) {
      const d = bug.difference;
      const head = bug.issue
        ? `#${bug.issue.number}${bug.issue.title ? ` ${bug.issue.title}` : ""}`
        : bug.ticket
          ? `#${bug.ticket}`
          : d
            ? `${d.fixture} ${d.screen} (\`${d.route}\`)`
            : `\`${bug.key}\``;
      const what = d
        ? [
            `WebKit-only difference: ${percent(d.ratio)} of pixels differ from Chromium${typeof d.tolerance === "number" ? ` (tolerance ${percent(d.tolerance)})` : ""}, diff \`${d.diff}\``,
          ]
        : [...(bug.issue ? [`issue labelled \`${WEBKIT_LABEL}\``] : []), ...bug.cells.map((c) => `\`${c.id}\`: ${c.why}`)];
      const age = `${ageWords(bug.ageMs)}${bug.since ? ` (since ${bug.since.slice(0, 10)})` : ""}${bug.stale ? ", **older than a week**" : ""}`;
      lines.push(`| ${cellText(head)} | ${cellText(what.join("; "))} | ${age} |`);
    }
  }
  lines.push(
    "",
    holds
      ? "Verdict: **gate 10 holds**."
      : `Verdict: **gate 10 broken: ${stale.length} WebKit-only ${stale.length === 1 ? "bug" : "bugs"} older than a week**.`,
  );
  return { bugs, stale, holds, cells, differences: diffs, issues: open, history: nextHistory, marker, markdown: lines.join("\n") };
}

/** The body of the issue that says gate 10 is broken: the marker first, then the section. */
export function staleIssueBody(gate, commit = "unknown") {
  return [
    gate.marker,
    `At \`${commit}\` the compat matrix has ${gate.stale.length} WebKit-only ${gate.stale.length === 1 ? "bug" : "bugs"} older than a week: ${gate.stale.map((b) => b.key).join(", ")}. Gate 10 (${GATE_SOURCE}) asks for "no open WebKit-only bug older than a week".`,
    "",
    "Fix each one, or move it to the lane it belongs to. Close this issue when a full `compat` run on main says gate 10 holds.",
    "",
    gate.markdown,
    "",
  ].join("\n");
}
