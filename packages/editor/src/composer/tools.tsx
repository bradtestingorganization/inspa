/**
 * The composer's tools (master doc › E10 Composer, CM-2; #883): Select V, Interact I and Draw (E16), in
 * their own island left of the composer. The active tool is in ink; each button's tooltip names its key. While the
 * composer is expanded the island folds to the active tool and opens on hover or keyboard focus.
 *
 * The buttons call the existing handlers and never bind the keys again: V and I stay `useOverlayKeys.ts`'s
 * (`setInteract`, OV-14, #487), the Draw keys `scene/CanvasDraw.tsx`'s (E16), C the
 * rail's (E08 PN-9: show or hide the comments, through `railCounts.startComment`), Space the canvas's.
 * Comment is a show/hide switch (role="switch", never pressed beside the active tool, #1192), left out while the host can't add a comment (never shown disabled). Space held
 * is the hand: the canvas marks itself `data-space` and the active tool's slot shows the hand until Space is let go.
 * Without an overlay store above (no live frames), there are no tools at all.
 */
import { useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactElement } from "react";
import { OverlayContext } from "../overlay/selection.js";
import { useView, useViewApi } from "../stores.js";
import { TOOLS as DRAW_TOOLS } from "../scene/draw.js";
import { DrawIcon } from "../scene/drawIcons.js";
import { useStore } from "zustand";
import { railCounts } from "../panels/counts.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { tip } from "../surfaces/tips.js";
import { useSegThumb } from "../inspector/segThumb.js";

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

/** The active tool: Interact while it is on, else Select. */
export function activeTool(interact: boolean): ToolId {
  return interact ? "interact" : "select";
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
    d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h-.5A1.5 1.5 0 0 1 3 9.5z"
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
};

/**
 * The tools segment (master doc › V3-08 Composer, CM-2; MO-CM-1): the first segment of the composer capsule itself,
 * divided from the input by a hairline (V3-08 replaces E10's separate island that folded beside the composer). The
 * active tool sits on one ink pill (`[data-glide="tool-pill"]`) that glides to the next tool on snap and keeps its
 * velocity when retargeted. While the card is open the segment steps aside (the tools are one key away: V, I, C).
 */
export function ComposerTools({ hidden: hiddenIn }: { hidden: boolean }) {
  const overlay = useContext(OverlayContext);
  const role = useRole();
  // E16 Draw: a mode of the whole canvas. A role that can't edit (a reviewer, PP-10) has no Draw.
  const canDraw = can(role, "edit");
  const view = useViewApi();
  const draw = useView((st) => st.draw);
  const drawLocked = useView((st) => st.drawLocked);
  // The Draw strip is the whole row: it stays while the card is open.
  const hidden = hiddenIn && draw === null;
  const startComment = useStore(railCounts, (s) => s.startComment);
  const hand = useSpaceHand();
  const interact = useSyncExternalStore(overlay ? overlay.subscribe : noSubscribe, () => overlay?.getState().interact ?? false);
  const track = useRef<HTMLDivElement>(null);
  const active = activeTool(interact);
  // MO-CM-1: one ink pill glides under the active tool (snap), retargeting from where it is.
  useSegThumb(track, hidden || draw !== null ? null : active, "tool-pill");
  if (!overlay) return null;
  const tools = TOOLS;
  const done = () => undefined;
  const choose = (id: ToolId) => {
    overlay.getState().setInteract(id === "interact");
    done();
  };
  const keepComposer = (e: MouseEvent) => {
    // The capsule opens on a press; a press on a tool is the tool's, so the composer stays as it was until the click.
    e.stopPropagation();
    e.preventDefault();
  };
  // E10's order: Select, Interact, Draw.
  const toolButton = (t: ComposerTool) => {
    const on = t.id === active;
    // Space held: the active tool's slot is the hand until it is let go (no slot moves, so nothing shifts).
    const asHand = on && hand;
    return (
      <button
        key={t.id}
        type="button"
        aria-pressed={on}
        aria-label={asHand ? "Hand" : t.name}
        className="v-ib"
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
  const showDraw = canDraw;
  const showComment = !!startComment;
  const showComments = useView((st) => st.showComments);
  return (
    <div className="ed-tisl" data-testid="composer-tools-island" data-hidden={hidden ? "" : undefined} aria-hidden={hidden ? true : undefined} inert={hidden}>
      {draw !== null ? (
        <div key="draw" className="ed-tbar ed-tbar--draw" role="toolbar" aria-label="Draw tools" data-testid="composer-draw-strip">
          <button
            type="button"
            className="v-ib ed-draw-mode"
            aria-label="Leave Draw (Esc)"
            {...tip("Leave Draw", "Esc")}
            data-testid="composer-tool-draw"
            onMouseDown={keepComposer}
            onClick={() => view.getState().leaveDraw()}
          >
            <DrawIcon tool="draw" />
          </button>
          <span className="ed-tdiv" aria-hidden="true" />
          {DRAW_TOOLS.map(({ tool: t, label, key }) => (
            <button
              key={t}
              type="button"
              className="v-ib"
              aria-pressed={draw === t}
              aria-label={label}
              {...tip(label, key)}
              data-testid={`composer-draw-${t}`}
              onMouseDown={keepComposer}
              onClick={() => view.getState().setDraw(t)}
              // A double-click locks the tool (Q or ⇧ at the end of a gesture do too); the dot says it is locked.
              onDoubleClick={() => view.getState().setDraw(t, true)}
              data-locked={draw === t && drawLocked ? "" : undefined}
            >
              <DrawIcon tool={t} />
            </button>
          ))}
        </div>
      ) : (
        <div key="tools" ref={track} className="ed-tbar" role="toolbar" aria-label="Tools" data-testid="composer-tools">
          <span className="ed-tool-pill" data-glide="tool-pill" aria-hidden="true" />
          {tools.map(toolButton)}
          {showDraw && (
            <button
              key="draw"
              type="button"
              aria-label="Draw"
              aria-pressed="false"
              className="v-ib"
              {...tip("Draw", "R")}
              data-testid="composer-tool-draw"
              onMouseDown={keepComposer}
              onClick={() => {
                done();
                view.getState().setDraw("rect");
              }}
            >
              <DrawIcon tool="draw" />
            </button>
          )}
          {/* Comment C (E10 CM-2, E08 PN-9; V3-08: "C shows or hides comments", not a tool): a show/hide switch, so it is never
              pressed or filled beside the active tool (#1192). Its glyph is struck through while the comments are hidden. */}
          {showComment && (
            <button
              key="comment"
              type="button"
              role="switch"
              aria-checked={showComments}
              aria-label="Show comments"
              className="v-ib"
              {...tip("Show comments", "C")}
              data-testid="composer-tool-comment"
              data-off={showComments ? undefined : ""}
              onMouseDown={keepComposer}
              onClick={() => {
                done();
                startComment();
              }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                {COMMENT}
                {!showComments && <path d="M2.5 2.5l11 11" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
              </svg>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
