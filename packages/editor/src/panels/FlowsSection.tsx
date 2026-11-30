/**
 * The Screens panel's Flows section (master doc › E05 Flow, FR-14; E08 PN-3: Flows first, then the screens in flow
 * order). A flow is a named path through screens, stored in `inspa/canvas.json` through the host's `newFlow`.
 *
 * - Each flow is a row with its step count; clicking it picks it (other frames dim to 30%, steps get ink numbers,
 *   the Screens list below narrows to it) and clicking it again puts it down.
 * - The picked flow shows Play: it walks the flow full-window (FlowPlay.tsx), → and ← step.
 * - + New makes a flow from the frames selected on the canvas, in the order they were selected (drafts left out,
 *   they are not in the app yet). It asks for a name inline; Enter saves, Escape cancels.
 */
import { useState, type KeyboardEvent } from "react";
import { newFlow as makeFlow, type Flow } from "../flow/flows.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";

/** The screens of `selection` a new flow would walk, in selection order. */
export function flowSteps(selection: readonly string[], frames: readonly { id: string; draft?: boolean }[]): string[] {
  const screens = new Set(frames.filter((f) => !f.draft).map((f) => f.id));
  return selection.filter((id) => screens.has(id));
}

/** The next free id for a flow named `name` (a slug, numbered when taken). */
export function flowId(name: string, flows: readonly Flow[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "flow";
  const taken = new Set(flows.map((f) => f.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

export function FlowsSection({ simple }: { simple: boolean }) {
  const view = useViewApi();
  const { newFlow } = useCommands();
  const flows = useDoc((s) => s.flows);
  const frames = useDoc((s) => s.frames);
  const picked = useView((s) => s.flow);
  const selection = useView((s) => s.selection);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const steps = flowSteps(selection, frames);
  const what = simple ? "pages" : "screens";
  const canNew = !!newFlow && steps.length >= 2;
  const newTitle = !newFlow
    ? "Coming in the new editor"
    : canNew
      ? `New flow from the ${steps.length} selected ${what}`
      : `Select ${what} on the canvas in order first`;

  const save = () => {
    const f = makeFlow(flowId(name.trim() || "New flow", flows), name, steps);
    newFlow?.(f);
    setNaming(false);
    setName("");
    view.getState().pickFlow(f.id);
  };
  const onNameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (canNew) save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setNaming(false);
      setName("");
    }
    // The canvas's own keys (N for a note, arrows) leave the name field alone.
    e.stopPropagation();
  };

  return (
    <div className="ed-flows" role="group" aria-label="Flows" data-testid="screens-flows">
      <div className="ed-flows-h">
        <span className="v-gh">Flows{flows.length > 0 && <span className="n">{flows.length}</span>}</span>
        <button
          type="button"
          className="v-tb ed-flows-new"
          aria-disabled={canNew ? undefined : "true"}
          title={newTitle}
          data-testid="flows-new"
          onClick={() => canNew && setNaming(true)}
        >
          + New
        </button>
      </div>
      {naming && (
        <input
          className="ed-flows-name"
          type="text"
          autoFocus
          value={name}
          placeholder="Name this flow"
          aria-label="Flow name"
          data-testid="flows-name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={onNameKey}
          onBlur={() => !name.trim() && setNaming(false)}
        />
      )}
      {!flows.length && !naming && <span className="ed-flows-hint">Select {what} in order, then + New.</span>}
      {flows.map((f) => {
        const on = f.id === picked;
        return (
          <div key={f.id} className={`ed-flow${on ? " ed-flow--on" : ""}`}>
            <button
              type="button"
              className="v-li ed-flow-pick"
              aria-pressed={on}
              data-testid="flows-row"
              data-flow-id={f.id}
              onClick={() => view.getState().pickFlow(f.id)}
            >
              <span className="v-tw" aria-hidden="true">
                {on ? "▾" : "▸"}
              </span>
              <span className="ed-pan-name">{f.name}</span>
              <span className="r" aria-label={`${f.steps.length} steps`}>
                {f.steps.length}
              </span>
            </button>
            {on && f.steps.length > 0 && (
              <button
                type="button"
                className="v-tb v-tb--fill ed-flow-play"
                data-testid="flows-play"
                onClick={() => view.getState().play({ flow: f.id, at: 0 })}
              >
                Play
              </button>
            )}
            {on && f.steps.length > 0 && (
              <button
                type="button"
                className="v-tb v-tb--fill ed-flow-play"
                data-testid="flows-report"
                onClick={() => view.getState().openTool({ kind: "report", flow: f.id })}
              >
                Report
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
