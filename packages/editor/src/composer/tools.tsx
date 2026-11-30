/**
 * The composer's tools (master doc › E10 Composer, CM-2; #883): Select V, Interact I, Draft frame D and Sketch P, in
 * their own island left of the composer. The active tool is in ink; each button's tooltip names its key. While the
 * composer is expanded the island folds to the active tool and opens on hover or keyboard focus.
 *
 * The buttons call the existing handlers and never bind the keys again: V and I stay `useOverlayKeys.ts`'s
 * (`setInteract`, OV-14, #487), P and Esc `useSketchKeys.ts`'s (the sketch store's `setOn`, OV-12, #561), C the
 * rail's (E08 PN-9: open Comments with its field focused, through `railCounts.startComment`), Space the canvas's.
 * Comment is an action like Draft frame, left out while the host can't add a comment (never shown disabled). Space held
 * is the hand: the canvas marks itself `data-space` and the active tool's slot shows the hand until Space is let go.
 * Without an overlay store above (no live frames), there are no tools at all.
 */
import { useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactElement } from "react";
import { toCanvas } from "../camera.js";
import { useFrameCommands } from "../frames/facts.js";
import { useFidelityKey } from "../drafts/FidelityDial.js";
import { isTextField } from "../keys.js";
import { OverlayContext } from "../overlay/selection.js";
import { sketchOf } from "../overlay/sketch-marks.js";
import { useViewApi } from "../stores.js";
import { useStore } from "zustand";
import { railCounts } from "../panels/counts.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { tip } from "../surfaces/tips.js";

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

/** CM-2: every tool at rest or open; folded (the composer expanded, not hovered), only the active one. */
export function visibleTools(tools: readonly ComposerTool[], active: ToolId, folded: boolean): readonly ComposerTool[] {
  return folded ? tools.filter((t) => t.id === active) : tools;
}

const noSubscribe = () => () => {};

/** Space held over the canvas (Canvas.tsx sets `data-space` on the canvas element while it is): the hand. */
export function useSpaceHand(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!el) return;
    const read = () => setHeld(el.dataset.space !== undefined);
    read();
    const obs = new MutationObserver(read);
    obs.observe(el, { attributes: true, attributeFilter: ["data-space"] });
    return () => obs.disconnect();
  }, []);
  return held;
}

// An open hand: Space held pans the canvas.
const HAND = (
  <path
    d="M5.5 8.5V4a1 1 0 0 1 2 0v3.5M7.5 7V3a1 1 0 0 1 2 0v4m0-.5V4a1 1 0 0 1 2 0v5.5a4.5 4.5 0 0 1-4.5 4.5h-.3a4 4 0 0 1-3.3-1.8L2.6 9.8a1 1 0 0 1 1.6-1.2l1.3 1.6"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);

// A speech bubble: a comment pinned on what you click.
const COMMENT = (
  <path
    d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h.5"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);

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
  // A role that can't edit (a reviewer, PP-10) makes no frames: no button and no D.
  const canEdit = can(useRole(), "edit");
  const blank = useFrameCommands().blank?.create;
  const create = canEdit ? blank : undefined;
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

/** CM-2 hover timings (E10 state 8): open after 120 ms of hover, fold 300 ms after the pointer leaves. */
export const OPEN_AFTER_MS = 120;
export const FOLD_AFTER_MS = 300;

/**
 * The tools island (E10 CM-2, #883): its own 48 px island left of the composer. While the composer is expanded it
 * folds to the active tool with a grip line under it; 120 ms of hover, or keyboard focus, opens all of them leftward
 * over the canvas (sh-3, right edge fixed). The folded island keeps its place and width, so the composer beside it never
 * moves under the pointer. It folds 300 ms after the pointer leaves, or at once when a tool is picked; a pick while the
 * composer is expanded leaves the input (the composer collapses and keeps its text as a draft), so the canvas has the
 * keys again.
 */
export function ComposerTools({ folded }: { folded: boolean }) {
  const overlay = useContext(OverlayContext);
  const draftFrame = useDraftFrame();
  const canPrompt = can(useRole(), "prompt");
  const startComment = useStore(railCounts, (s) => s.startComment);
  const hand = useSpaceHand();
  useFidelityKey();
  const interact = useSyncExternalStore(overlay ? overlay.subscribe : noSubscribe, () => overlay?.getState().interact ?? false);
  const sketch = overlay ? sketchOf(overlay) : null;
  const sketching = useSyncExternalStore(sketch ? sketch.subscribe : noSubscribe, () => sketch?.getState().on ?? false);
  const [opened, setOpened] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const later = (ms: number, next: boolean) => {
    clear();
    timer.current = setTimeout(() => {
      timer.current = null;
      setOpened(next);
    }, ms);
  };
  // Not folded: nothing to open; a stale hover or timer never carries into the next fold.
  useEffect(() => {
    if (!folded) {
      clear();
      setOpened(false);
    }
  }, [folded]);
  useEffect(() => clear, []);
  if (!overlay || !sketch) return null;
  const active = activeTool(interact, sketching);
  const open = folded && opened;
  const tools = visibleTools(TOOLS, active, folded && !opened);
  const done = () => {
    clear();
    setOpened(false);
    // A pick while the composer is expanded gives the keys back to the canvas; its text stays as a draft.
    if (folded) (document.activeElement as HTMLElement | null)?.blur();
  };
  // Each tool turns the others off: Sketch ends on Select or Interact; Interact ends on Select or Sketch.
  const choose = (id: ToolId) => {
    sketch.getState().setOn(id === "sketch" ? !sketching : false);
    overlay.getState().setInteract(id === "interact");
    done();
  };
  const keepComposer = (e: MouseEvent) => {
    // The capsule opens on a press; a press on a tool is the tool's, so the composer stays as it was until the click.
    e.stopPropagation();
    e.preventDefault();
  };
  // E10's order: Select, Interact, Draft frame, Sketch.
  const toolButton = (t: ComposerTool) => {
    const on = t.id === active;
    // Space held: the active tool's slot is the hand until it is let go (no slot moves, so nothing shifts).
    const asHand = on && hand;
    return (
      <button
        key={t.id}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={asHand ? "Hand" : t.name}
        className={`v-ib${on ? " v-ib--ink" : ""}`}
        {...(asHand ? tip("Hand", "Hold Space") : tip(t.name, t.key))}
        data-testid={`composer-tool-${t.id}`}
        data-hand={asHand ? "" : undefined}
        onMouseDown={keepComposer}
        onClick={() => choose(t.id)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          {asHand ? HAND : GLYPH[t.id]}
        </svg>
      </button>
    );
  };
  const showDraft = draftFrame && !(folded && !opened);
  const showComment = startComment && !(folded && !opened);
  return (
    <div
      className={`ed-tisl${folded ? " ed-tisl--fold" : ""}`}
      data-testid="composer-tools-island"
      data-folded={folded ? "" : undefined}
      data-open={open ? "" : undefined}
      onPointerEnter={() => folded && later(OPEN_AFTER_MS, true)}
      onPointerLeave={() => folded && later(FOLD_AFTER_MS, false)}
      onFocus={() => {
        if (!folded) return;
        clear();
        setOpened(true);
      }}
      onBlur={(e) => {
        if (folded && !e.currentTarget.contains(e.relatedTarget as Node | null)) later(0, false);
      }}
    >
      <div className="ed-tbar" role="radiogroup" aria-label="Tools" data-testid="composer-tools">
        {tools.filter((t) => t.id !== "sketch").map(toolButton)}
        {showDraft && (
          <button
            key="draft"
            type="button"
            aria-label="Draft frame"
            className="v-ib"
            {...tip("Draft frame", "D")}
            data-testid="composer-tool-draft"
            onMouseDown={keepComposer}
            onClick={() => {
              draftFrame();
              done();
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="3.5" width="11" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" />
            </svg>
          </button>
        )}
        {/* Sketch marks only travel with a prompt, so a role that can't prompt (a reviewer) has no Sketch. */}
        {canPrompt && tools.filter((t) => t.id === "sketch").map(toolButton)}
        {/* Comment C (E10 CM-2, E08 PN-9): an action, like Draft frame; it opens Comments with the field focused. */}
        {showComment && (
          <button
            key="comment"
            type="button"
            aria-label="Comment"
            className="v-ib"
            {...tip("Comment", "C")}
            data-testid="composer-tool-comment"
            onMouseDown={keepComposer}
            onClick={() => {
              done();
              startComment();
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {COMMENT}
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
