/**
 * The Flows tab of the canvas's left bar (#331, beside Screens and System). Each flow is one compact row:
 * Present (the play button, first), its name (click to rename), how many screens, Report, and a ⋯ menu
 * (Rename, Present, Report, Delete). Under it, its screens as numbered rows; each one's move up / down and
 * remove show on hover or focus. "Add a screen…" adds one at the end. + Flow makes a flow from the selected
 * screens, in the order they were selected, or an empty one.
 *
 * It only shows and asks: every change goes through the callbacks, which are the canvas's own
 * handlers (so Undo covers them).
 */
import { useRef, useState } from "react";
import { type Flow, flowScreens, flowsOf, type Screen, screenTitle, viewportLabel, type WorkspaceDoc } from "./canvasModel.js";
import { Icon } from "./Icon.js";
import { Menu, type MenuEntry } from "./kit/index.js";

export interface CanvasFlowsProps {
  doc: WorkspaceDoc;
  /** How many screens are selected (+ Flow uses them). */
  selectedCount: number;
  onNewFlow: () => void;
  onRename: (flowId: string, name: string) => void;
  onPresent: (flowId: string) => void;
  /** #1379: open the flow's report. */
  onReport: (flowId: string) => void;
  onDelete: (flowId: string) => void;
  onAdd: (flowId: string, screenId: string) => void;
  onRemove: (flowId: string, screenId: string) => void;
  onMove: (flowId: string, screenId: string, dir: -1 | 1) => void;
}

export function CanvasFlows(p: CanvasFlowsProps) {
  const flows = flowsOf(p.doc);
  return (
    <div className="ip-outline-flows">
      <div className="ip-outline-label">
        <span>
          Flows <span className="ip-outline-sub">from links in your code</span>
        </span>
        <button
          type="button"
          className="ip-toggle ip-flows-new"
          data-testid="outline-new-flow"
          title={p.selectedCount ? "A flow of the selected screens, in the order you selected them" : "An empty flow; add screens to it"}
          onClick={p.onNewFlow}
        >
          + Flow
        </button>
      </div>
      {!flows.length && (
        <div className="ip-empty ip-flows-empty" data-testid="flows-empty">
          <Icon name="flows" size={20} />
          <p className="ip-empty-title">No flows yet</p>
          <p className="ip-empty-line">
            Use <strong>Link</strong> on a screen and click the next one, or select screens and press <strong>+ Flow</strong>.
          </p>
        </div>
      )}
      {flows.map((f) => (
        <FlowItem key={f.id} flow={f} screens={flowScreens(p.doc, f)} others={p.doc.screens.filter((s) => !f.screens.includes(s.id))} {...p} />
      ))}
    </div>
  );
}

/** Focus waits for the menu to close (it hands focus back to its trigger first). */
const afterMenu = (fn: () => void) => () => {
  window.setTimeout(fn, 0);
};

/** One flow (#331): its row (Present, name, count, Report, ⋯) and its screens in order. */
function FlowItem({ flow, screens, others, onRename, onPresent, onReport, onDelete, onAdd, onRemove, onMove }: CanvasFlowsProps & { flow: Flow; screens: Screen[]; others: Screen[] }) {
  const nameRef = useRef<HTMLInputElement>(null);
  const { id, name } = flow;
  // Each flow starts folded: its row only; the chevron shows its screens and "Add a screen…".
  const [open, setOpen] = useState(false);
  const empty = !screens.length;
  const items: MenuEntry[] = [
    {
      label: "Rename",
      onSelect: afterMenu(() => {
        nameRef.current?.focus();
        nameRef.current?.select();
      }),
    },
    { label: "Present", disabled: empty, onSelect: () => onPresent(id) },
    { label: "Report", disabled: empty, onSelect: () => onReport(id) },
    { separator: true },
    { label: "Delete", danger: true, onSelect: () => onDelete(id) },
  ];
  return (
    <section className="ip-flow" data-testid="flow" data-flow={id} data-name={name} data-open={open || undefined}>
      <div className="ip-flow-row">
        <button
          type="button"
          className="ip-icon-btn ip-flow-fold"
          aria-expanded={open}
          aria-label={`${open ? "Fold" : "Unfold"} ${name}`}
          title={open ? "Hide its screens" : "Show its screens"}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name={open ? "chevron-down" : "chevron-right"} />
        </button>
        <button type="button" className="ip-icon-btn ip-flow-present" onClick={() => onPresent(id)} disabled={empty} aria-label={`Present ${name}`} title={empty ? "Add a screen to present this flow" : "Present this flow full screen"}>
          <Icon name="play" />
        </button>
        <input
          ref={nameRef}
          className="ip-flow-title"
          aria-label="Flow name"
          title="Rename this flow"
          defaultValue={name}
          key={name}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              (e.target as HTMLInputElement).value = name;
              (e.target as HTMLInputElement).blur();
            }
          }}
          onBlur={(e) => {
            if (e.target.value.trim() && e.target.value.trim() !== name) onRename(id, e.target.value);
          }}
        />
        <span className="ip-flow-count" data-testid="flow-count">
          {screens.length} screen{screens.length === 1 ? "" : "s"}
        </span>
        <button type="button" className="ip-icon-btn" data-testid="flow-report-open" onClick={() => onReport(id)} disabled={empty} aria-label={`Report for ${name}`} title="Report: steps, branches, dead ends, missing states and off-system values">
          <Icon name="report" />
        </button>
        <Menu
          align="end"
          aria-label={`Actions for flow ${name}`}
          trigger={
            <button type="button" className="ip-icon-btn" aria-label={`More actions for flow ${name}`} title="More actions">
              <Icon name="more" />
            </button>
          }
          items={items}
        />
      </div>
      {open && screens.length > 0 && (
        <ol className="ip-flow-screens" aria-label={`Screens in ${name}`}>
          {screens.map((s, i) => (
            <li key={s.id} className="ip-flow-step" data-testid="flow-screen" data-screen={s.id}>
              <span className="ip-flow-step-n" aria-hidden="true">
                {i + 1}
              </span>
              <span className="ip-flow-screen-name" title={screenTitle(s)}>
                {screenTitle(s)}
              </span>
              <span className="ip-flow-step-meta">{viewportLabel(s)}</span>
              <span className="ip-flow-step-actions">
                <button type="button" className="ip-icon-btn" aria-label={`Move ${screenTitle(s)} up`} title="Move up" disabled={i === 0} onClick={() => onMove(id, s.id, -1)}>
                  <Icon name="arrow-up" />
                </button>
                <button type="button" className="ip-icon-btn" aria-label={`Move ${screenTitle(s)} down`} title="Move down" disabled={i === screens.length - 1} onClick={() => onMove(id, s.id, 1)}>
                  <Icon name="arrow-down" />
                </button>
                <button type="button" className="ip-icon-btn" aria-label={`Remove ${screenTitle(s)} from ${name}`} title="Remove from this flow" onClick={() => onRemove(id, s.id)}>
                  <Icon name="close" />
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {open && others.length > 0 && (
        <div className="ip-flow-add">
          <Icon name="plus" />
          <select
            aria-label={`Screen to add to ${name}`}
            value=""
            onChange={(e) => {
              if (e.target.value) onAdd(id, e.target.value);
            }}
          >
            <option value="">Add a screen…</option>
            {others.map((s) => (
              <option key={s.id} value={s.id}>
                {screenTitle(s)} · {viewportLabel(s)}
              </option>
            ))}
          </select>
        </div>
      )}
    </section>
  );
}
