/**
 * The bottom tool bar: Move (V), Edit (E), Comment (C) and Draw (D), centred in the canvas the side panels leave. One
 * tool is in hand (`toolOf`): Move picks and moves pages, and uses the open page like the real app; Edit picks what is
 * on a page; Comment pins a note on what you click; Draw sketches over everything, with its shapes in a strip above.
 *
 * A role that can't edit has no Edit or Draw, and a host that can't add a comment has no Comment (never shown
 * disabled). Space held is the hand: the tool in use shows it until Space is let go.
 */
import { useEffect, useState, type ReactElement } from "react";
import { isTextField } from "./keys.js";
import { PickBar } from "./frames/PickBar.js";
import { can } from "./people/roles.js";
import { useRole } from "./people/useRole.js";
import { TOOLS as DRAW_TOOLS } from "./scene/draw.js";
import { DrawIcon } from "./scene/drawIcons.js";
import { useCommands, useView, useViewApi } from "./stores.js";
import { tip } from "./surfaces/tips.js";
import { toolOf, type Tool, type ViewStore } from "./view.js";
import "./toolbar.css";

type AnyTool = Tool | "draw";

/** In bar order. The letters are matched on `key`, so they follow the keyboard's layout as the labels do. */
export const TOOLS: ReadonlyArray<{ id: AnyTool; label: string; key: string }> = [
  { id: "move", label: "Move", key: "V" },
  { id: "edit", label: "Edit", key: "E" },
  { id: "comment", label: "Comment", key: "C" },
  { id: "draw", label: "Draw", key: "D" },
];

function pickTool(view: ViewStore, id: AnyTool): void {
  if (id === "draw") view.getState().setDraw("pencil");
  else view.getState().setTool(id);
}

/** The tool a key press takes in hand, or null: a bare letter, outside text fields. */
export function toolForKey(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "defaultPrevented" | "isComposing" | "target">,
): AnyTool | null {
  if (e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTextField(e.target)) return null;
  return TOOLS.find((t) => t.key === e.key.toUpperCase())?.id ?? null;
}

const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const GLYPH: Record<AnyTool | "hand", ReactElement> = {
  move: <path d="M3 2l10 5-4.5 1.5L7 13z" {...line} />,
  edit: (
    <g {...line}>
      <path d="M2.5 5V2.5H5M8 2.5h1M12 2.5h1.5V4M2.5 8v1M2.5 12v1.5H5M13.5 7v.5" />
      <path d="M7.5 7.5l6 2.4-2.7 1-1 2.7z" />
    </g>
  ),
  comment: <path d="M8 2.5a5.5 5.5 0 1 1-2.7 10.3L2.5 13.5l.8-2.7A5.5 5.5 0 0 1 8 2.5z" {...line} />,
  draw: <path d="M2.5 13.5l2.5-.6 8-8L11.1 3l-8 8z" {...line} />,
  hand: (
    <path
      d="M5.5 8.5V4a1 1 0 0 1 2 0v3.5M7.5 7V3a1 1 0 0 1 2 0v4m0-.5V4a1 1 0 0 1 2 0v5.5a4.5 4.5 0 0 1-4.5 4.5h-.3a4 4 0 0 1-3.3-1.8L2.6 9.8a1 1 0 0 1 1.6-1.2l1.3 1.6"
      {...line}
    />
  ),
};

/** Space held over the canvas (Canvas.tsx sets `data-space` on the canvas element while it is): the hand. */
function useSpaceHand(): boolean {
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

export function ToolBar() {
  const view = useViewApi();
  const role = useRole();
  const { panels } = useCommands();
  const tool = useView(toolOf);
  const draw = useView((s) => s.draw);
  const drawLocked = useView((s) => s.drawLocked);
  const hidden = useView((s) => s.chromeHidden);
  const hand = useSpaceHand();
  const canEdit = can(role, "edit");
  const canComment = can(role, "comment") && !!panels?.addNote;
  const shown = TOOLS.filter((t) => (t.id === "move" ? true : t.id === "comment" ? canComment : canEdit));
  const ids = shown.map((t) => t.id).join();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const id = toolForKey(e);
      if (!id || !ids.split(",").includes(id)) return;
      e.preventDefault();
      pickTool(view, id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view, ids]);

  return (
    <div className="ed-tools" data-testid="editor-tools" data-tool={tool} data-hidden={hidden ? "" : undefined} inert={hidden}>
      {draw !== null && (
        <div className="ed-tools-row ed-tools-draw" role="toolbar" aria-label="Draw tools" data-testid="composer-draw-strip">
          {DRAW_TOOLS.map(({ tool: t, label, key }) => (
            <button
              key={t}
              type="button"
              className="v-ib"
              aria-pressed={draw === t}
              aria-label={label}
              {...tip(label, key)}
              data-testid={`composer-draw-${t}`}
              onClick={() => view.getState().setDraw(t)}
              // A double-click locks the tool (Q or ⇧ at the end of a gesture do too); the dot says it is locked.
              onDoubleClick={() => view.getState().setDraw(t, true)}
              data-locked={draw === t && drawLocked ? "" : undefined}
            >
              <DrawIcon tool={t} />
            </button>
          ))}
        </div>
      )}
      <PickBar />
      <div className="ed-tools-row" role="toolbar" aria-label="Tools" data-testid="composer-tools">
        {shown.map((t) => (
          <button
            key={t.id}
            type="button"
            className="ed-tool"
            aria-pressed={t.id === tool}
            aria-keyshortcuts={t.key}
            {...tip(t.label, t.key)}
            data-testid={`composer-tool-${t.id}`}
            data-hand={t.id === tool && hand ? "" : undefined}
            onClick={() => pickTool(view, t.id)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {GLYPH[t.id === tool && hand ? "hand" : t.id]}
            </svg>
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}
