// The matrix report (#1459): one table over every cell, what changed since the last run, and which
// required cell regressed past its budget. Pure functions over parsed `result.json` files; report.mjs
// reads the folders and decides the exit code from what `buildReport` returns.
import { budgetFor, DEFAULT_BROWSER, resultCellId } from "./matrix.mjs";

const seconds = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(1)}s`);
const signed = (ms) => {
  const tenths = Math.round(ms / 100); // one decimal, and no "-0.0s"
  return `${tenths < 0 ? "-" : "+"}${(Math.abs(tenths) / 10).toFixed(1)}s`;
};
const accuracy = (s) => (s?.total ? `${s.exact} of ${s.total}${s.refused ? ` + ${s.refused} refused` : ""}` : "-");
const editWord = (e) => (!e?.attempted ? "not tried" : e.success ? "yes" : "no");
const reactOf = (r, cell) => r?.labels?.react ?? cell?.react ?? "?";

/**
 * What a cell did against its budget.
 *   status    "pass", "expected-fail", "unexpected-pass", "regressed" or "not-run"
 *   problems  why it is not a pass, as sentences (empty for pass and expected-fail)
 *   required  whether a problem here fails the run
 * A cell regresses when it is not the outcome its fixture expects (a fail, a crash, no result at
 * all), or passes but slower than `firstSelectableMs`, or below `accuracy`, or (with a passing
 * `previous` result) more than `maxSlowdown` times slower than last time and over `slowdownFloorMs`.
 * An expected failure is not measured against a budget: it has no number to keep. One that passes is
 * `unexpected-pass`: reported so the mark comes off, never a regression.
 * Whether a cell is required is the budgets' to say (`required: false`) and the fixture's (a browser
 * its manifest does not list: `cell.listed`, or `required: false` in a result run.mjs wrote for it);
 * never the plan's own `required`, which came from the budgets of the checkout that made the plan.
 */
export function judgeCell(result, budget = {}, cell = null, previous = null) {
  const required = budget.required !== false && result?.required !== false && cell?.listed !== false;
  if (!result) return { status: "not-run", required, problems: ["no result: the cell did not run, or the matrix stopped before it"] };
  if (result.outcome === "expected-fail") return { status: "expected-fail", required, problems: [] };
  if (result.outcome === "unexpected-pass") return { status: "unexpected-pass", required, problems: [] };
  if (result.outcome !== "pass")
    return { status: "regressed", required, problems: result.reasons?.length ? [...result.reasons] : [`outcome ${result.outcome}`] };
  const problems = [];
  const first = result.timings?.firstSelectableMs;
  if (budget.firstSelectableMs != null && first != null && first > budget.firstSelectableMs)
    problems.push(`first selectable after ${seconds(first)}, over the ${seconds(budget.firstSelectableMs)} budget`);
  const before = previous?.outcome === "pass" ? previous.timings?.firstSelectableMs : null;
  if (budget.maxSlowdown != null && before > 0 && first != null && first > before * budget.maxSlowdown && first > (budget.slowdownFloorMs ?? 0))
    problems.push(
      `first selectable after ${seconds(first)}, ${(first / before).toFixed(1)} times the last run's ${seconds(before)} (budget: ${budget.maxSlowdown} times, above ${seconds(budget.slowdownFloorMs ?? 0)})`,
    );
  const share = result.sources?.accuracy;
  if (budget.accuracy != null && share != null && share < budget.accuracy)
    problems.push(`click-to-source ${accuracy(result.sources)}, under the budget of ${Math.round(budget.accuracy * 100)}%`);
  return { status: problems.length ? "regressed" : "pass", required, problems };
}

/** The `budgets.json` entry that made a cell not required, and the ticket its `$comment` names; null when none did. */
export function cellWaiver(budgets, id) {
  const [fixture, mode] = id.split("/");
  for (const key of [id, `${fixture}/${mode}`]) {
    const entry = budgets?.cells?.[key];
    if (entry?.required === false) return { key: `cells["${key}"]`, ticket: ticketOf(entry.$comment, budgets.cells) };
  }
  return null;
}

/** The same for a check: an entry of `checks` with `required: false`. */
export function checkWaiver(budgets, id) {
  const entry = (budgets?.checks ?? []).find((c) => c.id === id);
  return entry?.required === false ? { key: `checks[id="${id}"]`, ticket: ticketOf(entry.$comment, null) } : null;
}

/** "#1699" from a `$comment`; an "as above" comment borrows the ticket of the entry before it. */
function ticketOf(comment, siblings) {
  const own = /#(\d+)/.exec(comment ?? "");
  if (own) return Number(own[1]);
  if (siblings) {
    for (const entry of Object.values(siblings)) {
      const m = /#(\d+)/.exec(entry?.$comment ?? "");
      if (m && entry.required === false) return Number(m[1]);
    }
  }
  return null;
}

/** What changed in one cell since the last run, in a few words. `previous` is the earlier result or undefined. */
export function sinceLastRun(current, previous, { hadPreviousRun = true } = {}) {
  if (!hadPreviousRun) return "no previous run";
  if (!current) return previous ? `was ${previous.outcome}` : "-";
  if (!previous) return "new";
  const changes = [];
  if (previous.outcome !== current.outcome) changes.push(`${previous.outcome} → ${current.outcome}`);
  const a = previous.timings?.firstSelectableMs;
  const b = current.timings?.firstSelectableMs;
  if (a != null && b != null) changes.push(signed(b - a));
  else if (a != null || b != null) changes.push(`first selectable ${seconds(a)} → ${seconds(b)}`);
  if (accuracy(previous.sources) !== accuracy(current.sources)) changes.push(`${accuracy(previous.sources)} → ${accuracy(current.sources)}`);
  if (editWord(previous.edit) !== editWord(current.edit)) changes.push(`edit ${editWord(previous.edit)} → ${editWord(current.edit)}`);
  return changes.join("; ") || "same";
}

export const TREND_HEAD = ["Fixture", "React", "Mode", "Browser", "First selectable", "Accuracy", "Direct edit", "Outcome", "Since last run"];

function table(head, rows) {
  const widths = head.map((_, i) => Math.max(head[i].length, ...rows.map((row) => String(row[i]).length)));
  const line = (row) => `| ${row.map((cell, i) => String(cell).padEnd(widths[i])).join(" | ")} |`;
  return [line(head), `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`, ...rows.map(line)].join("\n");
}

const outcomeWord = (row) => {
  const r = row.result;
  if (!r) return "not run";
  const base = r.ticket ? `${r.outcome} (#${r.ticket})` : r.outcome;
  if (row.verdict.status === "regressed" && r.outcome === "pass") return `${base}, over budget`;
  return row.verdict.required ? base : `${base} (not required)`;
};

/**
 * Everything the report says, from the results of this run and the last one.
 *   results    this run's parsed result.json files
 *   previous   the last run's (an empty list with `hadPreviousRun: false` when there was none)
 *   budgets    the parsed budgets.json
 *   plan       `{ cells, checks }` this run was meant to do (from matrix.json), or null: then the
 *              report is over the results that exist and nothing can be "not run"
 *   checks     this run's parsed check.json files; `previousChecks` the last run's
 * Returns the rows, the Markdown, and what decides the exit code: `regressions` (required cells and
 * checks that failed), next to `notRequired` (problems that fail nothing) and `unexpectedPasses`.
 */
export function buildReport({
  results,
  previous = [],
  hadPreviousRun = previous.length > 0,
  budgets = {},
  plan = null,
  full = false,
  checks = [],
  previousChecks = [],
  notes = [],
}) {
  const byId = new Map(results.map((r) => [resultCellId(r), r]));
  const prevById = new Map(previous.map((r) => [resultCellId(r), r]));
  const planned = new Map((plan?.cells ?? []).map((c) => [c.id, c]));
  const ids = [...new Set([...planned.keys(), ...byId.keys()])].sort();

  const rows = ids.map((id) => {
    const result = byId.get(id);
    const cell = planned.get(id) ?? null;
    const [fixture, mode, browser] = id.split("/");
    const verdict = judgeCell(result, budgetFor(budgets, id), cell, prevById.get(id));
    return { id, fixture, mode, browser: browser ?? DEFAULT_BROWSER, result, cell, verdict, since: sinceLastRun(result, prevById.get(id), { hadPreviousRun }) };
  });

  const prevChecks = new Map(previousChecks.map((c) => [c.id, c]));
  const plannedChecks = new Map((plan?.checks ?? []).map((c) => [c.id, c]));
  const haveChecks = new Map(checks.map((c) => [c.id, c]));
  const checkRows = [...new Set([...plannedChecks.keys(), ...haveChecks.keys()])].sort().map((id) => {
    const check = haveChecks.get(id);
    // The report's budgets.json alone says whether a check is required (not the plan's or the record's).
    const required = !checkWaiver(budgets, id);
    const word = !check
      ? "not run"
      : check.skipped
        ? `skipped: ${check.skipped}`
        : check.ok
          ? "ok"
          : `FAILED (exit ${check.exitCode ?? "none"}${check.timedOut ? ", timed out" : ""})`;
    const before = prevChecks.get(id);
    const beforeWord = !before ? null : before.skipped ? "skipped" : before.ok ? "ok" : "failed";
    const nowWord = !check ? "not run" : check.skipped ? "skipped" : check.ok ? "ok" : "failed";
    const since = !hadPreviousRun ? "no previous run" : !before ? "new" : beforeWord === nowWord ? "same" : `${beforeWord} → ${nowWord}`;
    // A check that was planned and did not run says nothing about the app: red, like a cell with no result.
    const failed = !check ? Boolean(plan) : !check.skipped && !check.ok;
    return { id, check, required, word, since, failed };
  });

  const regressions = [
    ...rows
      .filter((row) => row.verdict.required && (row.verdict.status === "regressed" || row.verdict.status === "not-run"))
      .map((row) => ({ id: row.id, problems: row.verdict.problems, log: row.result?.log })),
    ...checkRows
      .filter((row) => row.failed && row.required)
      .map((row) => ({ id: row.id, problems: [row.check ? `the check failed: ${row.word}` : "the check did not run"], log: row.check?.tail })),
  ];
  const notRequired = [
    ...rows
      .filter((row) => !row.verdict.required && (row.verdict.status === "regressed" || row.verdict.status === "not-run"))
      .map((row) => ({ id: row.id, problems: row.verdict.problems })),
    ...checkRows.filter((row) => row.failed && !row.required).map((row) => ({ id: row.id, problems: [row.word] })),
  ];
  const unexpectedPasses = rows
    .filter((row) => row.verdict.status === "unexpected-pass")
    .map((row) => ({ id: row.id, ticket: row.result.ticket ?? null, path: row.result.path ?? row.cell?.path ?? null, mode: row.mode }));
  // A cell or check that budgets.json excuses and that passes: its entry can go, or it hides the next real failure.
  const waivedPasses = [
    ...rows.filter((row) => row.verdict.status === "pass" && cellWaiver(budgets, row.id)).map((row) => ({ id: row.id, ...cellWaiver(budgets, row.id) })),
    ...checkRows.filter((row) => row.check?.ok && checkWaiver(budgets, row.id)).map((row) => ({ id: row.id, ...checkWaiver(budgets, row.id) })),
  ];
  // What the last run had and this full run has not: a fixture or check that stopped being found.
  const here = new Set([...rows.map((r) => r.id), ...checkRows.map((r) => r.id)]);
  const removed = full ? [...new Set([...prevById.keys(), ...prevChecks.keys()])].filter((id) => !here.has(id)).sort() : [];

  const lines = [
    ...notes.map((n) => `${n}  `),
    ...(notes.length ? [""] : []),
    table(
      TREND_HEAD,
      rows.map((row) => [
        row.fixture,
        reactOf(row.result, row.cell),
        row.mode,
        row.browser,
        seconds(row.result?.timings?.firstSelectableMs),
        accuracy(row.result?.sources),
        row.result ? editWord(row.result.edit) : "-",
        outcomeWord(row),
        row.since,
      ]),
    ),
  ];
  if (checkRows.length)
    lines.push(
      "",
      table(
        ["Check", "Result", "Since last run"],
        checkRows.map((row) => [row.id, row.required ? row.word : `${row.word} (not required)`, row.since]),
      ),
    );
  if (regressions.length) {
    lines.push("", `**${regressions.length} required cell(s) or check(s) regressed:**`);
    for (const r of regressions) lines.push(`- \`${r.id}\`: ${r.problems.join("; ")}`);
  }
  if (notRequired.length) {
    lines.push("", "Not required, so they fail nothing:");
    for (const r of notRequired) lines.push(`- \`${r.id}\`: ${r.problems.join("; ")}`);
  }
  if (unexpectedPasses.length) {
    lines.push("", '**Expected failures that now pass** (take `expected: "fail"` and `ticket` off the mode in the fixture\'s `compat.json`):');
    for (const u of unexpectedPasses)
      lines.push(`- \`${u.id}\`${u.ticket ? ` (#${u.ticket})` : ""}${u.path ? `: \`${u.path}/compat.json\`, \`modes.${u.mode}\`` : ""}`);
  }
  if (waivedPasses.length) {
    lines.push("", "**Excused in `budgets.json`, and now passing** (delete the entry, so the next failure counts):");
    for (const w of waivedPasses) lines.push(`- \`${w.id}\`${w.ticket ? ` (#${w.ticket})` : ""}: \`scripts/compat/budgets.json\`, \`${w.key}\``);
  }
  if (removed.length) {
    lines.push(
      "",
      "**Removed since the last run** (the last full run had them, this one has not: a `compat.json` that is no longer found, or a check taken out):",
    );
    for (const id of removed) lines.push(`- \`${id}\``);
  }
  if (!regressions.length) lines.push("", `No required cell regressed (${rows.length} cell(s), ${checkRows.length} check(s)).`);
  return { rows, checkRows, regressions, notRequired, unexpectedPasses, waivedPasses, removed, markdown: lines.join("\n"), ok: regressions.length === 0 };
}

/** The marker that says which marks a flip notice was about, so the same list is not posted twice. */
export const flipMarker = (unexpectedPasses, waivedPasses = []) =>
  `<!-- compat-flip: ${[...unexpectedPasses, ...waivedPasses]
    .map((u) => u.id)
    .sort()
    .join(",")} -->`;

// The trend history (#223): since which nightly each cell has not passed. A hosted runner keeps
// nothing between runs, so the history travels with the results: a run writes it next to its
// results (report.mjs --history <dir>/HISTORY_FILE), the upload keeps it, and the next run reads it
// back from the last full run's folder (--previous). A cell that passes drops out, so the next time
// it stops passing it starts again from that run.
export const HISTORY_FILE = "not-passing-since.json";
export const HISTORY_SCHEMA_VERSION = 1;

const instant = (v) => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

/** `{ cellId: ISO time }` from a parsed history file, read without trusting it (an artifact of another run). */
export function readHistory(parsed) {
  const cells = parsed?.cells;
  if (typeof cells !== "object" || cells === null || Array.isArray(cells)) return {};
  const out = {};
  for (const [id, since] of Object.entries(cells)) if (instant(since) != null) out[id] = new Date(instant(since)).toISOString();
  return out;
}

/**
 * Since when each cell in `ids` (cells that do not pass in this run, at `at`) has not passed: the
 * history's time for it (the first nightly it stopped passing); else, with no history entry, the
 * start of the previous run (`previousAt`) when that run's result for the cell did not pass either
 * (a history that is starting, or an older artifact without one); else this run. A time after `at`
 * is not believed. Returns `{ cellId: ISO time }`, the next history.
 */
export function notPassingSince({ ids, at, history = {}, previous = [], previousAt = null }) {
  const now = instant(at) ?? Date.now();
  const before = instant(previousAt);
  const prevById = new Map(previous.map((r) => [resultCellId(r), r]));
  const out = {};
  for (const id of ids) {
    const known = instant(history[id]);
    const prev = prevById.get(id);
    const prevFailed = prev && prev.outcome !== "pass" && prev.outcome !== "unexpected-pass";
    const since = known != null && known <= now ? known : prevFailed && before != null && before <= now ? before : now;
    out[id] = new Date(since).toISOString();
  }
  return out;
}

/** The history file's contents for a run at `at`. */
export const historyFile = (since, at) => ({ schemaVersion: HISTORY_SCHEMA_VERSION, at: new Date(instant(at) ?? Date.now()).toISOString(), cells: since });
