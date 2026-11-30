/**
 * Flow report (E05 FR-14; classic flowReportModel.ts #1379): what can be said about a flow from what the editor already
 * knows. One row per step, a cell per state (Live, Loading, Empty, Error: `open` when the frame can show that state,
 * `n/a` when the app has none), the connectors that leave a step for somewhere other than the next one (branches), and
 * whether the session changed the step. It reports only. Pure, so it needs no DOM.
 *
 * Not here (they need the engine reading each page): whether a state renders the same as Live ("missing"), the
 * off-system count, dead ends.
 */
import type { Arrow, Frame } from "../doc.js";
import type { FrameFacts } from "../frames/facts.js";
import type { Flow } from "../flow/flows.js";

export type ReportColumn = "loading" | "empty" | "error";
export const REPORT_COLUMNS: ReadonlyArray<{ id: ReportColumn; label: string }> = [
  { id: "loading", label: "Loading" },
  { id: "empty", label: "Empty" },
  { id: "error", label: "Error" },
];

export type ReportCell = "open" | "n/a";

export interface ReportStep {
  frame: string;
  n: number;
  title: string;
  route: string;
  /** The frame has a live page. */
  live: ReportCell;
  cells: Record<ReportColumn, ReportCell>;
  /** The state id each column opens; null for n/a. */
  states: Record<ReportColumn, string | null>;
  changed: boolean;
  /** Pages this step links to that are not the next step. */
  branches: string[];
}

export interface FlowReport {
  flow: string;
  name: string;
  steps: ReportStep[];
  summary: { steps: number; branches: number; changed: number };
}

/** The state each column opens on a frame whose facts list `states`; null when it has none (the Error column falls back to a failed request). */
export function columnStates(facts: Pick<FrameFacts, "states"> | null): Record<ReportColumn, string | null> {
  const has = (id: string) => !!facts?.states.some((s) => s.id === id);
  return { loading: has("loading") ? "loading" : null, empty: has("empty") ? "empty" : null, error: has("error") ? "error" : has("request-error") ? "request-error" : null };
}

export function buildFlowReport(input: {
  flow: Flow;
  frames: readonly Frame[];
  arrows: readonly Arrow[];
  facts: (id: string) => Pick<FrameFacts, "states"> | null;
  changed: (frame: Frame) => boolean;
}): FlowReport {
  const { flow, frames, arrows } = input;
  const steps = flow.steps.flatMap((id) => frames.filter((f) => f.id === id));
  const rows = steps.map((f, i): ReportStep => {
    const states = columnStates(input.facts(f.id));
    const next = steps[i + 1]?.id;
    const branches = arrows
      .filter((a) => a.from === f.id && a.kind && a.to !== next)
      .map((a) => frames.find((x) => x.id === a.to)?.route ?? a.to);
    const cell = (s: string | null): ReportCell => (s === null ? "n/a" : "open");
    return {
      frame: f.id,
      n: i + 1,
      title: f.name,
      route: f.route,
      live: f.src ? "open" : "n/a",
      cells: { loading: cell(states.loading), empty: cell(states.empty), error: cell(states.error) },
      states,
      changed: input.changed(f),
      branches: [...new Set(branches)],
    };
  });
  return {
    flow: flow.id,
    name: flow.name,
    steps: rows,
    summary: { steps: rows.length, branches: rows.reduce((n, s) => n + s.branches.length, 0), changed: rows.filter((s) => s.changed).length },
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 steps · 1 branch · 2 changed". */
export function summaryLine(r: Pick<FlowReport, "summary">): string {
  return `${plural(r.summary.steps, "step")} · ${plural(r.summary.branches, "branch", "branches")} · ${r.summary.changed} changed`;
}

const md = (s: string) => s.replace(/\|/g, "\|").replace(/[\r\n]+/g, " ");

/** The report as Markdown: what Copy as Markdown puts on the clipboard. */
export function flowReportMarkdown(r: FlowReport): string {
  const lines = [
    `### Flow report: ${md(r.name)}`,
    "",
    summaryLine(r),
    "",
    "| Step | Live | Loading | Empty | Error | Changed |",
    "| --- | --- | --- | --- | --- | --- |",
    ...r.steps.map((s) => `| ${s.n}. ${md(s.title)} | ${s.live} | ${s.cells.loading} | ${s.cells.empty} | ${s.cells.error} | ${s.changed ? "in this session" : "-"} |`),
    "",
    "_open: the screen can show that state. n/a: the app has no such state._",
  ];
  const branched = r.steps.filter((s) => s.branches.length);
  if (branched.length) lines.push("", ...branched.map((s) => `- Step ${s.n} also links to ${s.branches.map((b) => `\`${md(b)}\``).join(", ")}`));
  return lines.join("\n");
}
