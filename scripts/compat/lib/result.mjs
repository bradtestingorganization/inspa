// Scoring and reporting: what a run measured → `result.json` → a readable table.
import { parseSource } from "./manifest.mjs";

export const RESULT_SCHEMA_VERSION = 1;

/**
 * How close a located "file:line:column" is to the expected one:
 * "exact", "line" (right file and line, other column), "file" (right file only) or "none".
 */
export function compareSource(expected, located) {
  const e = parseSource(expected);
  const l = parseSource(located);
  if (!e || !l || e.file !== l.file) return "none";
  if (e.line !== l.line) return "file";
  return e.column === l.column ? "exact" : "line";
}

/**
 * Score the clicked elements. `entries`: `{ id, selector, expected, located, rendered, optional, refuse }`.
 * An optional element the page didn't render is left out; anything else that isn't exact is a miss.
 * `refuse` (#1530): an element no lookup of this mode can locate (a Server Component's, without the
 * build plugin, in a browser whose stacks don't name the server's file). Selecting nothing is `refused` and counts as
 * right, and so does the exact place, which Chromium's stacks give; any other location is `wrong`.
 * `accuracy` is right (exact or refused) / scored, null when nothing was scored.
 */
export function scoreSources(entries) {
  const scored = [];
  for (const entry of entries) {
    if (!entry.rendered && entry.optional) scored.push({ ...entry, match: "skipped" });
    else if (entry.refuse)
      scored.push({ ...entry, match: !entry.located ? "refused" : compareSource(entry.expected, entry.located) === "exact" ? "exact" : "wrong" });
    else scored.push({ ...entry, match: entry.located ? compareSource(entry.expected, entry.located) : "none" });
  }
  const counted = scored.filter((e) => e.match !== "skipped");
  const exact = counted.filter((e) => e.match === "exact").length;
  const refused = counted.filter((e) => e.match === "refused").length;
  return {
    total: counted.length,
    exact,
    refused,
    lineOnly: counted.filter((e) => e.match === "line").length,
    skipped: scored.length - counted.length,
    accuracy: counted.length ? (exact + refused) / counted.length : null,
    entries: scored,
  };
}

/**
 * The verdict of a run against what the fixture expects of this mode:
 * "pass", "fail", "expected-fail" (failed, and the manifest says so with a ticket) or
 * "unexpected-pass" (marked expected-fail but it passed: take the mark off).
 * `ok` is what the exit code follows: pass and expected-fail are fine.
 */
export function verdict(measured, expected) {
  const reasons = [];
  if (measured.error) reasons.push(measured.error);
  else if (measured.firstSelectableMs == null) reasons.push("no element became selectable");
  if (measured.sources.total === 0) {
    if (!measured.error) reasons.push("no element was scored");
  } else if (measured.sources.exact + (measured.sources.refused ?? 0) !== measured.sources.total)
    reasons.push(`click-to-source ${clickToSource(measured.sources)}`);
  if (!measured.edit.success && (measured.edit.attempted || !measured.error))
    reasons.push(`direct edit failed${measured.edit.error ? `: ${measured.edit.error}` : ""}`);
  if (measured.hydration?.length) reasons.push(`the app frame logged ${measured.hydration.length} hydration error(s): ${measured.hydration[0]}`);
  const passed = reasons.length === 0;
  const outcome = expected === "fail" ? (passed ? "unexpected-pass" : "expected-fail") : passed ? "pass" : "fail";
  return { passed, outcome, ok: outcome === "pass" || outcome === "expected-fail", reasons };
}

/** `17/20 exact, 3 refused (server)`, or `20/20 exact`. */
function clickToSource(s) {
  return `${s.exact}/${s.total} exact${s.refused ? `, ${s.refused} refused (server)` : ""}`;
}

const seconds = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(1)}s`);

/** One row of the table for a result. */
export function tableRow(r) {
  const s = r.sources;
  const edit = !r.edit.attempted
    ? "not tried"
    : r.edit.success
      ? "yes"
      : `no (file ${r.edit.fileChanged ? "yes" : "no"}, page ${r.edit.pageChanged ? "yes" : "no"})`;
  const outcome = r.ticket ? `${r.outcome} (#${r.ticket})` : r.outcome;
  return [
    r.fixture,
    // Chromium is the browser of every result made before #1688, which name none.
    `${r.mode} (${r.via})${r.browser && r.browser !== "chromium" ? `, ${r.browser}${r.required === false ? " (not required)" : ""}` : ""}${r.stacks ? `, ${r.stacks}-shaped stacks` : ""}`,
    r.timings.install === "workspace" ? "workspace" : r.timings.installCached ? "cached" : seconds(r.timings.installMs),
    seconds(r.timings.firstSelectableMs),
    s.total ? `${s.exact}/${s.total}${s.refused ? ` + ${s.refused} refused` : ""} (${Math.round(s.accuracy * 100)}%)` : "-",
    edit,
    outcome,
  ];
}

export const TABLE_HEAD = ["Fixture", "Mode", "Install", "First selectable", "Click-to-source", "Direct edit", "Outcome"];

/** A Markdown table (also readable as plain text: the columns are padded). */
export function renderTable(results) {
  const rows = [TABLE_HEAD, ...results.map(tableRow)];
  const widths = TABLE_HEAD.map((_, i) => Math.max(...rows.map((row) => String(row[i]).length)));
  const line = (row) => `| ${row.map((cell, i) => String(cell).padEnd(widths[i])).join(" | ")} |`;
  return [line(rows[0]), `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
}

/** The table plus, for one result, the per-element lines and why it failed. */
export function renderReport(result) {
  const lines = [renderTable([result]), ""];
  for (const e of result.sources.entries) {
    const got =
      e.match === "skipped"
        ? "not on the page (optional)"
        : e.match === "exact"
          ? "exact"
          : e.match === "refused"
            ? "selects nothing (Server Component, as expected without the plugin)"
            : e.match === "wrong"
              ? `WRONG: a Server Component's element located ${e.located}`
              : `${e.match === "none" ? "MISS" : `${e.match.toUpperCase()} ONLY`}: located ${e.located ?? "nothing"}`;
    lines.push(`- ${e.id}: expected ${e.expected} → ${got}`);
  }
  if (result.reasons.length) lines.push("", `${result.outcome}: ${result.reasons.join("; ")}`);
  return `${lines.join("\n")}\n`;
}
