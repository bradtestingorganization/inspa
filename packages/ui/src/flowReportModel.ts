/**
 * Flow report (#1379): what can be said about a flow from the running app. One row per step with
 * its states (Live, Loading, Empty, Error: shown, missing or n/a), how many off-system values the
 * design check finds on it, and whether the session changed it; and a summary line: steps,
 * branches, dead ends. It reports only: building it reads the app and changes nothing.
 *
 * Pure: the facts come from ./FlowReport.tsx (hidden frames for links and audit facts, and the
 * "missing" rule of ./stateCheck.ts on cached screenshots).
 */
import { type Flow, flowScreens, type Screen, screenTitle, type WorkspaceDoc } from "./canvasModel.js";
import type { DataStates } from "./protocol.js";
import { routePath } from "./sessionScreens.js";
import type { StateVerdict } from "./stateCheck.js";

/** A state cell: `n/a` = the app has no such state to force; `unknown` = it couldn't be compared. */
export type ReportCell = "shown" | "missing" | "n/a" | "checking" | "unknown";
export type ReportColumn = "loading" | "empty" | "error";
export const REPORT_COLUMNS: ReadonlyArray<{ id: ReportColumn; label: string }> = [
  { id: "loading", label: "Loading" },
  { id: "empty", label: "Empty" },
  { id: "error", label: "Error" },
];

/**
 * The state each column forces (#1375's states): Loading holds the page's requests (#307) unless
 * the app declares `loading`; Empty is the app's declared `empty` (n/a without one); Error is the
 * declared `error`, else a failed request.
 */
export function reportStates(decl: DataStates | null): Record<ReportColumn, string | null> {
  const declared = decl?.values ?? [];
  return { loading: "loading", empty: declared.includes("empty") ? "empty" : null, error: declared.includes("error") ? "error" : "request-error" };
}

/** What was found out about one step's screen so far; a missing field = still being read. */
export interface StepFacts {
  /** The page answered the probe (it loaded, with the overlay in it). */
  answered?: boolean;
  /** Paths the page's content links to (not its navigation). */
  links?: string[];
  /** Off-system values on the page (design check); null = couldn't be checked. */
  offSystem?: number | null;
  /** The verdict per forced state id. */
  verdicts?: Record<string, StateVerdict>;
}

export interface FlowReportStep {
  screen: string;
  n: number;
  title: string;
  route: string;
  live: ReportCell;
  cells: Record<ReportColumn, ReportCell>;
  /** The state id each column opens; null for n/a. */
  states: Record<ReportColumn, string | null>;
  /** null = not checked (yet). */
  offSystem: number | null;
  /** `session` = changed in this session; `handoff` = changed since the session was handed off. */
  changed: "session" | "handoff" | null;
  /** Pages this step links to that are not the next step. */
  branches: string[];
  /** Not the last step, and its page has no link onward. */
  deadEnd: boolean;
}

export interface FlowReport {
  flow: string;
  name: string;
  steps: FlowReportStep[];
  summary: { steps: number; branches: number; deadEnds: number };
  /** False while a cell is still being checked. */
  complete: boolean;
}

const cellOf = (state: string | null, verdicts: StepFacts["verdicts"]): ReportCell => {
  if (state === null) return "n/a";
  const v = verdicts?.[state];
  return v === undefined ? "checking" : v;
};

export interface ReportInput {
  doc: WorkspaceDoc;
  flow: Flow;
  dataStates: DataStates | null;
  /** By screen id. */
  facts: Readonly<Record<string, StepFacts>>;
  /** The pages the session changed (./sessionScreens.ts). */
  changedRoutes?: readonly string[];
  /** The pages changed after the session's handoff, when it has one. */
  sinceHandoff?: readonly string[];
}

export function buildFlowReport({ doc, flow, dataStates, facts, changedRoutes = [], sinceHandoff = [] }: ReportInput): FlowReport {
  const screens: Screen[] = flowScreens(doc, flow);
  const states = reportStates(dataStates);
  const paths = screens.map((s) => routePath(s.route) ?? s.route);
  let complete = true;
  const steps = screens.map((s, i): FlowReportStep => {
    const f = facts[s.id] ?? {};
    const path = paths[i]!;
    const onward = (f.links ?? []).filter((l) => l !== path);
    const next = paths[i + 1];
    // A screen showing a state itself has that as its "live": its own state column has nothing to compare.
    const own = (state: string | null) => (state !== null && state === s.dataState ? null : state);
    const cols: Record<ReportColumn, string | null> = { loading: own(states.loading), empty: own(states.empty), error: own(states.error) };
    const cells: Record<ReportColumn, ReportCell> = { loading: cellOf(cols.loading, f.verdicts), empty: cellOf(cols.empty, f.verdicts), error: cellOf(cols.error, f.verdicts) };
    const live: ReportCell = f.answered === undefined ? "checking" : f.answered ? "shown" : "unknown";
    if (live === "checking" || f.offSystem === undefined || Object.values(cells).includes("checking")) complete = false;
    return {
      screen: s.id,
      n: i + 1,
      title: screenTitle(s),
      route: s.route,
      live,
      cells,
      states: cols,
      offSystem: f.offSystem ?? null,
      changed: sinceHandoff.includes(path) ? "handoff" : changedRoutes.includes(path) ? "session" : null,
      branches: [...new Set(onward.filter((l) => l !== next))],
      deadEnd: i < screens.length - 1 && f.links !== undefined && f.answered === true && onward.length === 0,
    };
  });
  return {
    flow: flow.id,
    name: flow.name,
    steps,
    summary: { steps: steps.length, branches: steps.reduce((n, s) => n + s.branches.length, 0), deadEnds: steps.filter((s) => s.deadEnd).length },
    complete,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 steps · 1 branch · 0 dead ends". */
export function summaryLine(r: Pick<FlowReport, "summary">): string {
  return `${plural(r.summary.steps, "step")} · ${plural(r.summary.branches, "branch", "branches")} · ${plural(r.summary.deadEnds, "dead end")}`;
}

export const CELL_TEXT: Record<ReportCell, string> = { shown: "shown", missing: "missing", "n/a": "n/a", checking: "checking…", unknown: "not checked" };
export const changedText = (c: FlowReportStep["changed"]): string => (c === "handoff" ? "since the handoff" : c === "session" ? "in this session" : "—");
export const offSystemText = (n: number | null): string => (n === null ? "not checked" : String(n));

const md = (s: string) => s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

/** The report as Markdown: what Copy as Markdown puts on the clipboard. */
export function flowReportMarkdown(r: FlowReport): string {
  const lines = [
    `### Flow report: ${md(r.name)}`,
    "",
    summaryLine(r),
    "",
    "| Step | Live | Loading | Empty | Error | Off-system | Changed |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...r.steps.map(
      (s) =>
        `| ${s.n}. ${md(s.title)}${s.deadEnd ? " (dead end)" : ""} | ${CELL_TEXT[s.live]} | ${CELL_TEXT[s.cells.loading]} | ${CELL_TEXT[s.cells.empty]} | ${CELL_TEXT[s.cells.error]} | ${offSystemText(s.offSystem)} | ${changedText(s.changed)} |`,
    ),
    "",
    "_missing: the state renders the same as Live, so the app has no design for it. n/a: the app has no such state._",
  ];
  const branches = r.steps.filter((s) => s.branches.length);
  if (branches.length) lines.push("", ...branches.map((s) => `- Step ${s.n} also links to ${s.branches.map((b) => `\`${md(b)}\``).join(", ")}`));
  return lines.join("\n");
}

/** Does the session touch the flow? One of its steps is a page the session changed. */
export function flowTouched(doc: WorkspaceDoc, flow: Flow, changedRoutes: readonly string[]): boolean {
  return flowScreens(doc, flow).some((s) => changedRoutes.includes(routePath(s.route) ?? s.route));
}

/** What the handoff sends for a flow's report (`POST /api/session/handoff { flowReports }`): the server writes the table. */
export interface FlowReportPayload {
  name: string;
  summary: { steps: number; branches: number; deadEnds: number };
  rows: Array<{ step: string; live: string; loading: string; empty: string; error: string; offSystem: number | null; changed: string; deadEnd?: true }>;
}

export function flowReportPayload(r: FlowReport): FlowReportPayload {
  return {
    name: r.name,
    summary: r.summary,
    rows: r.steps.map((s) => ({
      step: s.title,
      live: CELL_TEXT[s.live === "checking" ? "unknown" : s.live],
      loading: CELL_TEXT[s.cells.loading === "checking" ? "unknown" : s.cells.loading],
      empty: CELL_TEXT[s.cells.empty === "checking" ? "unknown" : s.cells.empty],
      error: CELL_TEXT[s.cells.error === "checking" ? "unknown" : s.cells.error],
      offSystem: s.offSystem,
      changed: changedText(s.changed),
      ...(s.deadEnd ? { deadEnd: true as const } : {}),
    })),
  };
}
