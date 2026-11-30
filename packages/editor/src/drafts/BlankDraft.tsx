/**
 * A blank draft frame's inside (#236, FR-9, P0-7): the dashed "Drag components here, or describe it" area while it is
 * empty, and the placed Library components on it. Drop a Library card on it to place the component (the host resolves
 * its props defaults); drag an item to move it, the corner to resize it, Delete (or ×) to remove it. One change is
 * committed on release (`blank.setItems`). A draft with no `blank` facts (a screen draft) keeps the plain empty area.
 */
import { useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from "react";
import type { Frame } from "../doc.js";
import { DraftEmpty } from "../frames/FrameEdges.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { useViewApi } from "../stores.js";
import { COMPONENT_DRAG_TYPE, deleteItem, moveItem, resizeItem, type BlankItem } from "./blank.js";
import { isWireframe, WireframeItem } from "./wireframe.js";
import "./blank-draft.css";

function parseDrag(raw: string): { name?: string; file?: string } | null {
  try {
    return JSON.parse(raw || "null");
  } catch {
    return null;
  }
}

type Grab = { kind: "move" | "resize"; id: string; sx: number; sy: number; dx: number; dy: number };

export function BlankDraft({ frame }: { frame: Frame }) {
  const facts = useFrameFacts(frame.id);
  const cmd = useFrameCommands().blank;
  const view = useViewApi();
  const blank = facts?.blank;
  const grab = useRef<Grab | null>(null);
  const [drag, setDrag] = useState<Grab | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  if (!blank) return <DraftEmpty />;
  const box = { w: frame.w, h: frame.h };

  let items: readonly BlankItem[] = blank.items;
  if (drag && (drag.dx || drag.dy)) {
    const it = blank.items.find((i) => i.id === drag.id);
    if (drag.kind === "move") items = moveItem(blank.items, box, drag.id, drag.dx, drag.dy);
    else if (it) items = resizeItem(blank.items, box, drag.id, { w: it.w + drag.dx, h: it.h + drag.dy });
  }

  const down = (kind: Grab["kind"], id: string) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    grab.current = { kind, id, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 };
    setSelected(id);
    view.getState().select(frame.id);
  };
  const move = (e: PointerEvent) => {
    const g = grab.current;
    if (!g) return;
    const k = Math.max(view.getState().camera.zoom, 0.01);
    g.dx = (e.clientX - g.sx) / k;
    g.dy = (e.clientY - g.sy) / k;
    setDrag({ ...g });
  };
  const up = () => {
    const g = grab.current;
    grab.current = null;
    setDrag(null);
    if (g && (Math.round(g.dx) || Math.round(g.dy))) cmd?.setItems?.(frame.id, [...items]);
  };
  const handlers = (kind: Grab["kind"], id: string) => ({ onPointerDown: down(kind, id), onPointerMove: move, onPointerUp: up, onPointerCancel: up });

  const isDrop = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes(COMPONENT_DRAG_TYPE);
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!isDrop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const k = r.width > 0 ? r.width / frame.w : 1;
    const c = parseDrag(e.dataTransfer.getData(COMPONENT_DRAG_TYPE));
    if (c?.name && c.file) void cmd?.drop?.(frame.id, { name: c.name, file: c.file }, { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k });
  };
  const remove = (id: string) => {
    cmd?.setItems?.(frame.id, deleteItem(blank.items, id));
    setSelected(null);
  };
  const onKey = (i: BlankItem) => (e: KeyboardEvent) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      remove(i.id);
    } else if (e.key === "Escape") setSelected(null);
  };

  return (
    <div
      className="ed-bd"
      data-testid="editor-blank-draft"
      onDragOver={(e) => {
        if (!isDrop(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={onDrop}
      onPointerDown={() => setSelected(null)}
    >
      {!items.length && <DraftEmpty />}
      {items.map((i) => (
        <div
          key={i.id}
          className="ed-bd-item"
          data-testid="editor-blank-item"
          data-component={i.component}
          data-selected={selected === i.id ? "" : undefined}
          tabIndex={0}
          role="group"
          aria-label={`${i.component} in the draft`}
          title={`${i.component} · ${i.import}`}
          style={{ left: i.x, top: i.y, width: i.w, height: i.h }}
          {...handlers("move", i.id)}
          onKeyDown={onKey(i)}
        >
          {isWireframe(i) ? (
            <WireframeItem item={i} />
          ) : i.src ? (
            <iframe className="ed-bd-render" src={i.src} title={`${i.component} render`} tabIndex={-1} sandbox="allow-scripts allow-same-origin" />
          ) : (
            <span className="ed-bd-name">{i.component}</span>
          )}
          {selected === i.id && (
            <>
              <button
                type="button"
                className="ed-bd-x"
                aria-label={`Delete ${i.component} from the draft`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => remove(i.id)}
              >
                ×
              </button>
              <button
                type="button"
                className="ed-bd-grip"
                data-testid="editor-blank-resize"
                aria-label={`Resize ${i.component}`}
                {...handlers("resize", i.id)}
              />
            </>
          )}
        </div>
      ))}
    </div>
  );
}
