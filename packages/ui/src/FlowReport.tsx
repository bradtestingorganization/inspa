/**
 * Flow report (#1379): a flow's Report on the canvas home. A table with one row per step and the
 * columns Live, Loading, Empty, Error (shown / missing / n/a), the off-system count and Changed,
 * and a summary line (steps, branches, dead ends). Clicking a cell opens the screen in that state.
 * Copy as Markdown puts the table on the clipboard; the handoff attaches it to the PR when the
 * session touched the flow (`FlowReportRunner`, mounted by Home while the handoff sheet is open).
 *
 * The facts are read from the running app (`useFlowReport`): each step's page is asked, in a
 * hidden frame (./FrameProbe.tsx), for its links and its design check facts, and each state is
 * compared with Live on cached screenshots (./stateCheck.ts). It reports only; it changes nothing.
 */
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasShotQuery } from "./CanvasShot.js";
import { type Flow, flowScreens, type Screen, screenRoute, type WorkspaceDoc } from "./canvasModel.js";
import { designCheck } from "./designCheckModel.js";
import {
  buildFlowReport,
  CELL_TEXT,
  changedText,
  type FlowReport,
  flowReportMarkdown,
  offSystemText,
  REPORT_COLUMNS,
  type ReportCell,
  reportStates,
  type StepFacts,
  summaryLine,
} from "./flowReportModel.js";
import { FrameProbe, type ProbeResult } from "./FrameProbe.js";
import type { DataStates } from "./protocol.js";
import { checkState, stateShotUrls } from "./stateCheck.js";
import type { Token } from "./tokens.js";

/** What the report needs besides the canvas: the project's tokens and the values marked as intentional (design check). */
export interface ReportChecks {
  loadTokens?: () => Promise<Token[]>;
  loadIntentional?: (srcs: readonly string[]) => Promise<Record<string, string[]>>;
}

export interface FlowReportSource {
  doc: WorkspaceDoc;
  flow: Flow;
  appUrl: string | null | undefined;
  /** Known from the canvas's frames; otherwise learned from the first step's page. */
  dataStates?: DataStates | null;
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  reloadKey: number;
  changedRoutes?: readonly string[];
  sinceHandoff?: readonly string[];
  checks?: ReportChecks | undefined;
}

function urlFor(appUrl: string, route: string): string {
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return appUrl;
  }
}

/**
 * Build a flow's report from the running app. Returns the report so far (cells say "checking…"
 * until they are known) and the hidden frame that reads the step being asked: render `probe`.
 */
export function useFlowReport({ doc, flow, appUrl, dataStates, shotUrl, reloadKey, changedRoutes, sinceHandoff, checks }: FlowReportSource): { report: FlowReport; probe: ReactNode; decl: DataStates | null } {
  const screens = useMemo(() => flowScreens(doc, flow), [doc, flow]);
  const [facts, setFacts] = useState<Record<string, StepFacts>>({});
  const [learned, setLearned] = useState<DataStates | null | undefined>(undefined);
  const [tokens, setTokens] = useState<Token[] | null | undefined>(checks?.loadTokens ? undefined : null);
  const decl = dataStates ?? learned ?? null;
  /** The app's states are known: given by the canvas, or the first page has answered. */
  const declKnown = dataStates != null || learned !== undefined;
  const patch = (id: string, f: StepFacts) => setFacts((cur) => ({ ...cur, [id]: { ...cur[id], ...f, ...(f.verdicts ? { verdicts: { ...cur[id]?.verdicts, ...f.verdicts } } : {}) } }));

  useEffect(() => {
    if (!checks?.loadTokens) return;
    let live = true;
    checks.loadTokens().then(
      (t) => live && setTokens(t),
      () => live && setTokens(null),
    );
    return () => {
      live = false;
    };
  }, [checks]);

  // A hot reload: everything is read again.
  const epoch = `${reloadKey}|${appUrl ?? ""}`;
  const seenEpoch = useRef(epoch);
  useEffect(() => {
    if (seenEpoch.current === epoch) return;
    seenEpoch.current = epoch;
    setFacts({});
  }, [epoch]);

  // One step's page at a time: its links and its audit facts.
  const next = tokens === undefined ? undefined : screens.find((s) => facts[s.id]?.answered === undefined);
  const onProbed = (s: Screen, r: ProbeResult) => {
    if (r.answered) setLearned((cur) => cur ?? r.dataStates);
    else setLearned((cur) => (cur === undefined ? null : cur));
    patch(s.id, { answered: r.answered, links: r.links });
    const done = (offSystem: number | null) => patch(s.id, { offSystem });
    if (!r.audit || !tokens) return done(null);
    const audit = r.audit;
    const view = designCheck(audit, tokens);
    if (!checks?.loadIntentional || !view.srcs.length) return done(view.open.length);
    // Values marked as intentional in the source are not counted, as in the editor's design check.
    checks.loadIntentional(view.srcs).then(
      (marks) => done(designCheck(audit, tokens, marks).open.length),
      () => done(view.open.length),
    );
  };
  const probe =
    next && appUrl ? (
      <FrameProbe key={`${next.id}|${epoch}`} url={urlFor(appUrl, screenRoute(next, decl))} links audit={!!tokens} onDone={(r) => onProbed(next, r)} />
    ) : null;
  // No app to ask: nothing can be read.
  useEffect(() => {
    if (next && appUrl === null) {
      setLearned((cur) => (cur === undefined ? null : cur));
      patch(next.id, { answered: false, links: [], offSystem: null });
    }
  }, [next?.id, appUrl]);

  // Each state against Live, on cached screenshots (the server takes them one at a time).
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!declKnown) return;
    const states = Object.values(reportStates(decl)).filter((x): x is string => x !== null);
    for (const s of screens) {
      for (const state of states) {
        if (state === s.dataState) continue;
        const key = `${epoch}|${s.id}|${state}`;
        if (asked.current.has(key)) continue;
        asked.current.add(key);
        if (!shotUrl || !appUrl) {
          patch(s.id, { verdicts: { [state]: "unknown" } });
          continue;
        }
        const urls = stateShotUrls(shotUrl, s, state, decl, reloadKey);
        void checkState(urls.live, urls.state).then((v) => seenEpoch.current === epoch && patch(s.id, { verdicts: { [state]: v } }));
      }
    }
  }, [declKnown, decl, screens, epoch, shotUrl, appUrl]);

  const report = useMemo(
    () => buildFlowReport({ doc, flow, dataStates: decl, facts, ...(changedRoutes ? { changedRoutes } : {}), ...(sinceHandoff ? { sinceHandoff } : {}) }),
    [doc, flow, decl, facts, changedRoutes, sinceHandoff],
  );
  return { report, probe, decl };
}

/** Builds a flow's report without showing it (for the handoff): `onReport` gets every update. */
export function FlowReportRunner({ onReport, ...source }: FlowReportSource & { onReport: (r: FlowReport) => void }) {
  const { report, probe } = useFlowReport(source);
  const out = useRef(onReport);
  out.current = onReport;
  useEffect(() => out.current(report), [report]);
  return <>{probe}</>;
}

export interface FlowReportSheetProps extends FlowReportSource {
  /** Open the screen in the editor: in `state`, or live with null. */
  /** `decl`: the data states the report knows (from the canvas, or learned from the first step's page). */
  onOpenCell: (screen: Screen, state: string | null, decl: DataStates | null) => void;
  onClose: () => void;
}

const cellTitle = (c: ReportCell): string =>
  c === "missing"
    ? "Renders the same as Live: the app has no design for this state. Click to open it."
    : c === "n/a"
      ? "Your app has no such state"
      : c === "unknown"
        ? "Could not be compared (the screenshot browser is not available). Click to open it."
        : "Click to open the screen in this state";

export function FlowReportSheet({ onOpenCell, onClose, ...source }: FlowReportSheetProps) {
  const { report, probe, decl } = useFlowReport(source);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const screens = flowScreens(source.doc, source.flow);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(flowReportMarkdown(report));
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  const open = (id: string, state: string | null) => {
    const s = screens.find((x) => x.id === id);
    if (s) onOpenCell(s, state, decl);
  };

  return (
    <div className="ip-compare-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="ip-compare ip-sheet ip-flowreport" role="dialog" aria-modal="true" aria-label={`Report for the flow ${report.name}`} data-testid="flow-report" data-complete={report.complete || undefined}>
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">
            Flow report<span className="ip-sheet-session"> · {report.name}</span>
          </strong>
          <button type="button" className="ip-toggle" data-testid="flow-report-copy" onClick={() => void copy()} disabled={!report.steps.length}>
            Copy as Markdown
          </button>
          <button ref={closeRef} type="button" className="ip-compare-close" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        <p className="ip-flowreport-summary" data-testid="flow-report-summary">
          {summaryLine(report)}
          {!report.complete && <span className="ip-muted"> · reading your app…</span>}
        </p>
        <span className="ip-sr-only" role="status" data-testid="flow-report-copied">
          {copied === "yes" ? "Copied the report as Markdown" : copied === "no" ? "Could not copy: your browser blocked the clipboard" : ""}
        </span>
        {copied && (
          <p className="ip-note" aria-hidden="true">
            {copied === "yes" ? "Copied. Paste it into a ticket or a pull request." : "Could not copy: your browser blocked the clipboard."}
          </p>
        )}
        {report.steps.length === 0 ? (
          <p className="ip-note">This flow has no screens yet. Add screens to it in Flows, then open its report.</p>
        ) : (
          <table className="ip-flowreport-table" data-testid="flow-report-table">
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Live</th>
                {REPORT_COLUMNS.map((c) => (
                  <th key={c.id} scope="col">
                    {c.label}
                  </th>
                ))}
                <th scope="col">Off-system</th>
                <th scope="col">Changed</th>
              </tr>
            </thead>
            <tbody>
              {report.steps.map((s) => (
                <tr key={s.screen} data-testid="flow-report-row" data-screen={s.screen} data-dead-end={s.deadEnd || undefined}>
                  <th scope="row">
                    <span className="ip-flowreport-stepcell">
                    <span className="ip-flowreport-step">
                      {s.n}. {s.title}
                    </span>
                    {s.deadEnd && (
                      <span className="ip-flowreport-flag" data-testid="flow-report-dead-end" title="This page has no link onward, and it is not the last step">
                        dead end
                      </span>
                    )}
                    {s.branches.length > 0 && (
                      <span className="ip-muted" data-testid="flow-report-branches" title={`Also links to ${s.branches.join(", ")}`}>
                        {s.branches.length} branch{s.branches.length === 1 ? "" : "es"}
                      </span>
                    )}
                    </span>
                  </th>
                  <td>
                    <button type="button" className="ip-flowreport-cell" data-testid="flow-report-cell" data-col="live" data-cell={s.live} title="Click to open the screen" onClick={() => open(s.screen, null)}>
                      {CELL_TEXT[s.live]}
                    </button>
                  </td>
                  {REPORT_COLUMNS.map((c) => {
                    const cell = s.cells[c.id];
                    return (
                      <td key={c.id}>
                        {cell === "n/a" ? (
                          <span className="ip-flowreport-cell" data-testid="flow-report-cell" data-col={c.id} data-cell={cell} title={cellTitle(cell)}>
                            {CELL_TEXT[cell]}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="ip-flowreport-cell"
                            data-testid="flow-report-cell"
                            data-col={c.id}
                            data-cell={cell}
                            title={cellTitle(cell)}
                            aria-label={`${s.title}, ${c.label}: ${CELL_TEXT[cell]}. Open the screen in this state.`}
                            onClick={() => open(s.screen, s.states[c.id])}
                          >
                            {CELL_TEXT[cell]}
                          </button>
                        )}
                      </td>
                    );
                  })}
                  <td>
                    <button
                      type="button"
                      className="ip-flowreport-cell"
                      data-testid="flow-report-cell"
                      data-col="off-system"
                      data-cell={s.offSystem ? "off" : "ok"}
                      title="Values on this screen that are not one of your tokens. Click to open the screen; its design check lists them."
                      onClick={() => open(s.screen, null)}
                    >
                      {s.offSystem === null && source.checks?.loadTokens && !report.complete ? "checking…" : offSystemText(s.offSystem)}
                    </button>
                  </td>
                  <td data-testid="flow-report-changed" data-changed={s.changed ?? undefined}>
                    {changedText(s.changed)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="ip-note">
          The report only reads your app; it changes nothing. <strong>missing</strong> means the state renders the same as Live, so there is no design for it yet. A <strong>dead end</strong> is a step whose page has no link onward.
        </p>
        {probe}
      </section>
    </div>
  );
}
