/**
 * The Flows panel (master doc › E05 Flow, FR-14; E08 PN-1: the rail's second tab, ⌘2, after Screens; founder, 30 Nov).
 * A flow is a named path through screens, stored in `inspa/canvas.json` through the host's `newFlow`. It used to be a
 * section of the Screens panel (#742); it moved here whole (#881).
 *
 * - Each flow is a row with its step count; clicking it picks it (other frames dim to 30%, steps get ink numbers,
 *   the Screens list narrows to it) and clicking it again puts it down.
 * - The picked flow expands to its screens in step order, numbered; a step's click flies to its frame and selects it.
 * - The picked flow shows Play: it walks the flow full-window (FlowPlay.tsx), → and ← step; and Report.
 * - + New makes a flow from the frames selected on the canvas, in the order they were selected (drafts left out,
 *   they are not in the app yet). It asks for a name inline; Enter saves, Escape cancels.
 *
 * Its states (PN-2): skeleton rows while the document loads, "No screens yet" before there is anything to walk, and a
 * hint when there are screens but no flow. The error state is the rail's boundary round every panel.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { newFlow as makeFlow, type Flow } from "../flow/flows.js";
import { removeStep } from "../flow/removeStep.js";
import { toast } from "../surfaces/toasts.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import type { PanelCamera } from "./flights.js";
import { flyTarget } from "./geometry.js";
import { canvasSize, PanelHeader } from "./PanelHeader.js";
import { registerMenu, type MenuItem } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";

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

/**
 * A flow row's short menu (E12 SF-3: "rail rows have their own short menus with the same verbs as their buttons"):
 * the row's click (Pick, or Put down when it is picked), then Play and Report, which the row shows once picked.
 */
export function flowRowItems(h: {
  picked: boolean;
  steps: number;
  pick?: () => void;
  play?: () => void;
  report?: () => void;
  remove?: () => void;
}): MenuItem[] {
  return [
    { id: "pick", label: h.picked ? "Put down" : "Pick", keys: "↵", run: h.pick },
    { id: "play", label: "Play", group: true, run: h.steps > 0 ? h.play : undefined },
    { id: "report", label: "Report", run: h.steps > 0 ? h.report : undefined },
    { id: "delete", label: "Delete flow", keys: "⌫", group: true, run: h.remove },
  ];
}

const SKELETON = ["58%", "44%", "66%"];

export function FlowsPanel({
  title,
  simple,
  width,
  camera,
  onClose,
}: {
  title: string;
  simple: boolean;
  width: number;
  camera: PanelCamera;
  onClose: () => void;
}) {
  const view = useViewApi();
  const { newFlow, removeFlow, removeFlowStep, addPreviewUrl } = useCommands();
  const [deleting, setDeleting] = useState<string | null>(null);
  const loaded = useDoc((s) => s.loaded);
  const flows = useDoc((s) => s.flows);
  const frames = useDoc((s) => s.frames);
  const picked = useView((s) => s.flow);
  const selection = useView((s) => s.selection);
  const selected = useView((s) => s.selected);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const list = useRef<HTMLDivElement>(null);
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
  // Delete flow: the row asks first (the screens stay); the toast's Undo saves the flow again.
  const doDelete = (f: Flow) => {
    removeFlow?.(f.id);
    setDeleting(null);
    if (view.getState().flow === f.id) view.getState().pickFlow(f.id);
    toast("Flow deleted", { ...(newFlow ? { undo: () => newFlow(f) } : {}) });
  };
  // Remove from flow: one screen out, the flow and the screen stay; the last step asks Delete flow instead.
  const dropStep = (f: Flow, id: string) => {
    const fr = frames.find((x) => x.id === id);
    if (removeStep({ newFlow, removeFlowStep }, f, { id, name: fr?.name ?? "screen" }) === "last") setDeleting(f.id);
  };
  const go = (id: string) => {
    const f = frames.find((x) => x.id === id);
    if (!f) return;
    view.getState().select(f.id);
    const { w, h } = canvasSize(list.current);
    camera.fly(flyTarget(view.getState().camera, f, w, h, width));
  };

  // The row menu reads the flows and the picked one when it opens, so it is registered once per panel.
  const flowsRef = useRef(flows);
  flowsRef.current = flows;
  const removeRef = useRef(removeFlow);
  removeRef.current = removeFlow;
  const askRef = useRef(setDeleting);
  useEffect(
    () =>
      registerMenu("flows-row", (id) => {
        const f = flowsRef.current.find((x) => x.id === id);
        if (!f) return [];
        const s = view.getState();
        return flowRowItems({
          picked: s.flow === f.id,
          steps: f.steps.length,
          pick: () => view.getState().pickFlow(f.id),
          // Play picks the flow as it starts (view.play), as the row's Play button does.
          play: () => view.getState().play({ flow: f.id, at: 0 }),
          report: () => view.getState().openTool({ kind: "report", flow: f.id }),
          remove: removeRef.current ? () => askRef.current(f.id) : undefined,
        });
      }),
    [view],
  );

  const screens = frames.filter((f) => !f.draft);
  return (
    <>
      <PanelHeader title={title} count={loaded ? flows.length : undefined} onClose={onClose} />
      {loaded && screens.length > 0 && (
        <div className="ed-flows-h">
          <span className="ed-flows-hint">{flows.length ? "Pick a flow to see and play it." : `Select ${what} in order, then + New.`}</span>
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
      )}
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
      {!loaded ? (
        <div className="v-list" aria-busy="true" data-testid="flows-loading">
          {SKELETON.map((w, i) => (
            <div key={i} className="v-li v-li--skel" aria-hidden="true">
              <span className="v-skel" style={{ ["--v-w" as string]: w }} />
            </div>
          ))}
        </div>
      ) : !screens.length ? (
        <div className="v-list">
          <div className="v-pstate" data-testid="flows-empty">
            <b>{simple ? "No pages yet" : "No screens yet"}</b>
            <span>A flow walks your {what} in order. Point inspa at your running app first.</span>
            <button
              type="button"
              className="v-tb v-tb--fill"
              aria-disabled={addPreviewUrl ? undefined : "true"}
              title={addPreviewUrl ? undefined : "Coming in the new editor"}
              onClick={() => addPreviewUrl?.()}
            >
              Add a preview URL
            </button>
          </div>
        </div>
      ) : (
        <div ref={list} className="v-list ed-flows" role="group" aria-label={title} data-testid="flows-list">
          {!flows.length && !naming && (
            <div className="v-pstate" data-testid="flows-none">
              <b>No flows yet</b>
              <span>Select {what} on the canvas in the order people walk them (⇧-click adds one), then + New.</span>
            </div>
          )}
          {flows.map((f) => {
            const on = f.id === picked;
            return (
              <div key={f.id} className={`ed-flow${on ? " ed-flow--on" : ""}`}>
                <div className="ed-flow-row">
                  <button
                    type="button"
                    className="v-li ed-flow-pick"
                    aria-pressed={on}
                    aria-expanded={on}
                    data-testid="flows-row"
                    data-flow-id={f.id}
                    onClick={() => view.getState().pickFlow(f.id)}
                    onContextMenu={(e) => {
                      if (openMenu("flows-row", e.clientX, e.clientY, f.id)) e.preventDefault();
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === "Delete" || e.key === "Backspace") && removeFlow) {
                        e.preventDefault();
                        e.stopPropagation();
                        setDeleting(f.id);
                        return;
                      }
                      // The keyboard's way to the row's menu (the menu key, or Shift+F10), at the row's corner.
                      if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
                      const r = e.currentTarget.getBoundingClientRect();
                      if (openMenu("flows-row", r.left + 16, r.bottom, f.id)) e.preventDefault();
                    }}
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
                {deleting === f.id && (
                  <div className="ed-flow-confirm" role="alertdialog" aria-label={`Delete flow ${f.name}`} data-testid="flows-delete-confirm">
                    <span>Delete flow? The {what} stay.</span>
                    <button type="button" className="v-tb v-tb--fill" autoFocus data-testid="flows-delete-yes" onClick={() => doDelete(f)}>
                      Delete
                    </button>
                    <button
                      type="button"
                      className="v-tb"
                      data-testid="flows-delete-no"
                      onClick={() => setDeleting(null)}
                      onKeyDown={(e) => e.key === "Escape" && setDeleting(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {on && (
                  <ol className="ed-flow-steps" aria-label={`${f.name} steps`}>
                    {f.steps.map((id, i) => {
                      const fr = frames.find((x) => x.id === id);
                      return (
                        <li key={`${id}-${i}`} className="ed-flow-li">
                          <button
                            type="button"
                            className={`v-li ed-flow-step${id === selected ? " v-li--on" : ""}`}
                            data-testid="flows-step"
                            data-frame-id={id}
                            disabled={!fr}
                            onClick={() => go(id)}
                            onKeyDown={(e) => {
                              if (e.key === "Delete" || e.key === "Backspace") {
                                e.preventDefault();
                                e.stopPropagation();
                                dropStep(f, id);
                              }
                            }}
                          >
                            <span className="d-num ed-step-num">{i + 1}</span>
                            <span className="ed-pan-name">{fr?.name ?? "Missing screen"}</span>
                          </button>
                          {removeFlowStep && (
                            <button
                              type="button"
                              className="ed-flow-x"
                              data-testid="flows-step-remove"
                              aria-label={`Remove ${fr?.name ?? "screen"} from ${f.name}`}
                              title="Remove from flow"
                              onClick={() => dropStep(f, id)}
                            >
                              ×
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
