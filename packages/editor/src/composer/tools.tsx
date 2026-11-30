/**
 * The composer's tools (master doc › E10 Composer, CM-2): Select V and Interact I, at the composer's left, then a
 * divider before the input. The active tool is in ink; each button's tooltip names its key. While typing, the row
 * collapses to the active tool.
 *
 * The buttons call the overlay store's existing handler (`setInteract`, OV-14, #487) and never bind the keys again:
 * V and I stay `useOverlayKeys.ts`'s. Draft frame D, Sketch P and Comment C, and the Space hand, are left out until
 * their handlers land (a tool whose handler hasn't landed is never shown disabled). Without an overlay store above
 * (no live frames), there are no tools at all.
 */
import { useContext, useSyncExternalStore, type ReactElement } from "react";
import { OverlayContext } from "../overlay/selection.js";

export type ToolId = "select" | "interact";

export interface ComposerTool {
  id: ToolId;
  name: string;
  key: string;
}

/** The tools whose handlers exist, in E10's order. */
export const TOOLS: readonly ComposerTool[] = [
  { id: "select", name: "Select", key: "V" },
  { id: "interact", name: "Interact", key: "I" },
];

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
};

/** The tool buttons and their divider, as direct children of `.v-comp` (the kit's layout). */
export function ComposerTools({ typing }: { typing: boolean }) {
  const overlay = useContext(OverlayContext);
  const interact = useSyncExternalStore(overlay ? overlay.subscribe : noSubscribe, () => overlay?.getState().interact ?? false);
  if (!overlay) return null;
  const active: ToolId = interact ? "interact" : "select";
  const tools = visibleTools(TOOLS, active, typing);
  return (
    <>
      <div className="ed-ctools" role="radiogroup" aria-label="Tools" data-testid="composer-tools">
        {tools.map((t) => {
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
              onClick={() => overlay.getState().setInteract(t.id === "interact")}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                {GLYPH[t.id]}
              </svg>
            </button>
          );
        })}
      </div>
      <span className="v-div" aria-hidden="true" />
    </>
  );
}
