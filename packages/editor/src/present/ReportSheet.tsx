/**
 * Flow report (master doc › E05 Flow, FR-14; E12 SF-1, a Large sheet; classic FlowReport.tsx #1379): a table with a row
 * per step of the flow and a cell per state (Live, Loading, Empty, Error). A cell that can be opened opens that screen
 * in that state on the canvas, the way the state chip does, and closes the sheet. It reports only; it changes nothing.
 * Copy as Markdown puts the table on the clipboard.
 */
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { createPanelCamera } from "../panels/flights.js";
import { focusTarget } from "../panels/geometry.js";
import { useFrameCommands, useFramesStore } from "../frames/facts.js";
import { Sheet } from "../sheets/Sheet.js";
import { useDoc, useSession, useViewApi } from "../stores.js";
import { changedFrames, changedPaths } from "./changed.js";
import { buildFlowReport, flowReportMarkdown, REPORT_COLUMNS, summaryLine, type ReportColumn } from "./report.js";

export function ReportSheet({ flow: flowId, onClose, closing }: { flow: string; onClose: () => void; closing: boolean }) {
  const view = useViewApi();
  const flows = useDoc((s) => s.flows);
  const frames = useDoc((s) => s.frames);
  const arrows = useDoc((s) => s.arrows);
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const facts = useStore(useFramesStore(), (s) => s.frames);
  const { switchState } = useFrameCommands();
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const flow = flows.find((f) => f.id === flowId);

  const report = useMemo(() => {
    if (!flow) return null;
    const changed = changedFrames(frames, changedPaths(steps, cur));
    return buildFlowReport({ flow, frames, arrows, facts: (id) => facts[id] ?? null, changed: (f) => changed.has(f.id) });
  }, [flow, frames, arrows, facts, steps, cur]);

  /** The screen on the canvas: selected, in view, in `state` (the live data with null). */
  const open = (frameId: string, state: string | null) => {
    const f = frames.find((x) => x.id === frameId);
    if (!f) return;
    onClose();
    view.getState().select(f.id);
    if (state !== null && switchState) switchState(f.id, state);
    else if (state === null && switchState && facts[f.id]?.current) switchState(f.id, "");
    const cam = createPanelCamera(view, () => ({ w: window.innerWidth, h: window.innerHeight }));
    cam.fly(focusTarget(f, window.innerWidth, window.innerHeight, null));
  };

  const copy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(flowReportMarkdown(report));
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };

  return (
    <Sheet
      size="lg"
      title="Flow report"
      subtitle={report ? `${report.name} · ${summaryLine(report)}` : undefined}
      onClose={onClose}
      closing={closing}
      testId="flow-report"
      footer={
        <>
          <span className="ed-quiet" role="status" data-testid="flow-report-copied" style={{ marginRight: "auto" }}>
            {copied === "yes" ? "Copied. Paste it into a ticket." : copied === "no" ? "Couldn't copy: the browser blocked the clipboard." : ""}
          </span>
          <button type="button" className="ip-kit-btn" data-testid="flow-report-copy" onClick={() => void copy()} disabled={!report?.steps.length}>
            Copy as Markdown
          </button>
        </>
      }
    >
      {!report || report.steps.length === 0 ? (
        <p className="ed-empty">This flow has no screens yet. Pick screens in order, then + New in Flows.</p>
      ) : (
        <>
          <table className="ed-report" data-testid="flow-report-table">
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Live</th>
                {REPORT_COLUMNS.map((c) => (
                  <th key={c.id} scope="col">
                    {c.label}
                  </th>
                ))}
                <th scope="col">Changed</th>
              </tr>
            </thead>
            <tbody>
              {report.steps.map((s) => (
                <tr key={s.frame} data-testid="flow-report-row" data-frame={s.frame}>
                  <th scope="row">
                    {s.n}. {s.title}
                    {s.branches.length > 0 && (
                      <span className="ed-quiet" title={`Also links to ${s.branches.join(", ")}`}>
                        {" "}
                        · {s.branches.length} branch{s.branches.length === 1 ? "" : "es"}
                      </span>
                    )}
                  </th>
                  <td>
                    <Cell cell={s.live} label={`${s.title}, Live`} col="live" onOpen={() => open(s.frame, null)} />
                  </td>
                  {REPORT_COLUMNS.map((c) => (
                    <td key={c.id}>
                      <Cell cell={s.cells[c.id]} label={`${s.title}, ${c.label}`} col={c.id} onOpen={() => open(s.frame, s.states[c.id])} />
                    </td>
                  ))}
                  <td data-testid="flow-report-changed" data-changed={s.changed ? "" : undefined}>
                    {s.changed ? "in this session" : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="ed-quiet" style={{ marginTop: 12 }}>
            The report only reads what the canvas knows; it changes nothing. <b>open</b> means the screen can show that state: click to see it. <b>n/a</b> means your app has no such state.
          </p>
        </>
      )}
    </Sheet>
  );
}

function Cell({ cell, label, col, onOpen }: { cell: "open" | "n/a"; label: string; col: ReportColumn | "live"; onOpen: () => void }) {
  return cell === "n/a" ? (
    <span className="ed-report-cell" data-testid="flow-report-cell" data-col={col} data-cell={cell} title="Your app has no such state">
      n/a
    </span>
  ) : (
    <button type="button" className="ed-report-cell" data-testid="flow-report-cell" data-col={col} data-cell={cell} aria-label={`${label}: open the screen in this state`} title="Open the screen in this state" onClick={onOpen}>
      open
    </button>
  );
}
