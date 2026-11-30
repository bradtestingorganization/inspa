/**
 * The composer's tools (master doc › E10 Composer, CM-2): Select V, Interact I, Draft frame D and Sketch P, at the
 * composer's left, then a divider before the input. The active tool is in ink; each button's tooltip names its key.
 * While typing, the row collapses to the active tool.
 *
 * The buttons call the existing handlers and never bind the keys again: V and I stay `useOverlayKeys.ts`'s
 * (`setInteract`, OV-14, #487), P and Esc `useSketchKeys.ts`'s (the sketch store's `setOn`, OV-12, #561). Comment C
 * and the Space hand are left out until a handler the composer can call lands (a tool whose handler hasn't landed is
 * never shown disabled). Without an overlay store above (no live frames), there are no tools at all.
 */
import { useContext, useEffect, useSyncExternalStore, type ReactElement } from "react";
import { toCanvas } from "../camera.js";
import { useFrameCommands } from "../frames/facts.js";
import { useFidelityKey } from "../drafts/FidelityDial.js";
import { isTextField } from "../keys.js";
import { OverlayContext } from "../overlay/selection.js";
import { sketchOf } from "../overlay/sketch-marks.js";
import { useViewApi } from "../stores.js";

export type ToolId = "select" | "interact" | "sketch";

export interface ComposerTool {
  id: ToolId;
  name: string;
  key: string;
}

/** The tools whose handlers exist, in E10's order. */
export const TOOLS: readonly ComposerTool[] = [
  { id: "select", name: "Select", key: "V" },
  { id: "interact", name: "Interact", key: "I" },
  { id: "sketch", name: "Sketch", key: "P" },
];

/** The active tool: Sketch while it is on (it ends when Interact comes on), else Interact or Select. */
export function activeTool(interact: boolean, sketching: boolean): ToolId {
  return sketching ? "sketch" : interact ? "interact" : "select";
}

/** CM-2: every tool at rest; while typing, only the active one. */
export function visibleTools(tools: readonly ComposerTool[], active: ToolId, typing: boolean): readonly ComposerTool[] {
  return typing ? tools.filter((t) => t.id === active) : tools;
}

const noSubscribe = () => () => {};

const GLYPH: Record<ToolId, ReactElement> = {
  // An arrow pointer.
  select: <path d="M4 2.5l8 5.2-3.6.8 2 3.9-1.6.8-2-3.9L4 11.6z" fill="currentColor" />,
  // A pointing hand pressing: clicks go to the app.
  interact: (
    <path
      d="M6.5 8V3.5a1 1 0 0 1 2 0V7.5m0-1a1 1 0 0 1 2 0v1m0-.5a1 1 0 0 1 2 0V10a4 4 0 0 1-4 4h-.5a4 4 0 0 1-3.3-1.8L3.2 10.4a1 1 0 0 1 1.6-1.2L6.5 11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // A pen stroke: marks on the frame for the next prompt.
  sketch: (
    <path
      d="M3 13c1.5-.4 2.6-1.2 3.4-2L12.6 4.8a1.3 1.3 0 0 0-1.9-1.9L4.5 9.1c-.8.8-1.4 2-1.5 3.9zM9.6 4l2 2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
};

/**
 * The Draft frame tool (D, E10 CM-2; FR-9): a blank draft centred in the view, selected, ready for components dropped
 * from the Library. An action, not a mode; shown only when the host can make one.
 */
function useDraftFrame(): (() => void) | null {
  const create = useFrameCommands().blank?.create;
  const view = useViewApi();
  const make = create
    ? () => {
        const el = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
        const cam = view.getState().camera;
        const at = toCanvas(cam, (el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2);
        void create(at).then((id) => id && view.getState().select(id));
      }
    : null;
  useEffect(() => {
    if (!make) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyD" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || isTextField(e.target)) return;
      e.preventDefault();
      make();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return make;
}

/** The tool buttons and their divider, as direct children of `.v-comp` (the kit's layout). */
export function ComposerTools({ typing }: { typing: boolean }) {
  const overlay = useContext(OverlayContext);
  const draftFrame = useDraftFrame();
  useFidelityKey();
  const interact = useSyncExternalStore(overlay ? overlay.subscribe : noSubscribe, () => overlay?.getState().interact ?? false);
  const sketch = overlay ? sketchOf(overlay) : null;
  const sketching = useSyncExternalStore(sketch ? sketch.subscribe : noSubscribe, () => sketch?.getState().on ?? false);
  if (!overlay || !sketch) return null;
  const active = activeTool(interact, sketching);
  // Each tool turns the others off: Sketch ends on Select or Interact; Interact ends on Select or Sketch.
  const choose = (id: ToolId) => {
    sketch.getState().setOn(id === "sketch" ? !sketching : false);
    overlay.getState().setInteract(id === "interact");
  };
  const tools = visibleTools(TOOLS, active, typing);
  // E10's order: Select, Interact, Draft frame, Sketch.
  const toolButton = (t: ComposerTool) => {
    const on = t.id === active;
    return (
      <button
        key={t.id}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={t.name}
        className={`v-ib${on ? " v-ib--ink" : ""}`}
        title={`${t.name} (${t.key})`}
        data-testid={`composer-tool-${t.id}`}
        // The capsule opens on a press; a press on a tool is the tool's, so the composer stays as it was.
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={() => choose(t.id)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          {GLYPH[t.id]}
        </svg>
      </button>
    );
  };
  return (
    <>
      <div className="ed-ctools" role="radiogroup" aria-label="Tools" data-testid="composer-tools">
        {tools.filter((t) => t.id !== "sketch").map(toolButton)}
        {draftFrame && !typing && (
          <button
            type="button"
            aria-label="Draft frame"
            className="v-ib"
            title="Draft frame (D)"
            data-testid="composer-tool-draft"
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onClick={draftFrame}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="3.5" width="11" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" />
            </svg>
          </button>
        )}
        {tools.filter((t) => t.id === "sketch").map(toolButton)}
      </div>
      <span className="v-div" aria-hidden="true" />
    </>
  );
}
