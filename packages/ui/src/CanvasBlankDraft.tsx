/**
 * Blank-canvas drafts on the canvas (#236, master doc › MODE-Drafts and C03-Canvas, P0-7): empty draft frames drawn in
 * canvas coordinates inside the zoomed layer. Drag a library component (from System or + Component) into one and it is
 * placed where it was dropped, with its default props, as a live render through the Library's harness page. Placed
 * items move (drag), resize (the corner) and delete (×, or Delete); each is one step the canvas's Undo takes back.
 * "Make code" sends the arrangement to the draft codegen port (./draftCodegen.ts). The model is ./blankDraftModel.ts.
 */
import { type DragEvent as ReactDragEvent, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import {
  type BlankDraft,
  type BlankDraftItem,
  deleteItem,
  draftLayout,
  dropItem,
  moveDraft,
  moveItem,
  removeDraft,
  renameDraft,
  resizeItem,
} from "./blankDraftModel.js";
import { COMPONENT_DRAG_TYPE, readComponentDrag } from "./CanvasComponentNode.js";
import type { ComponentView } from "./components.js";
import type { DraftCodegen } from "./draftCodegen.js";
import { Icon } from "./Icon.js";
import { type LibraryProps, libraryUrl } from "./library.js";

export interface CanvasBlankDraftsProps {
  drafts: readonly BlankDraft[];
  zoom: number;
  appUrl: string | null | undefined;
  /** The component a drag carries, as it is placed (its import and default props); null = it can't be placed here. */
  resolve: (c: ComponentView) => { component: string; import: string; props: LibraryProps } | null;
  onChange: (drafts: BlankDraft[]) => void;
  codegen: DraftCodegen;
}

type Grab = { kind: "draft"; id: string } | { kind: "move" | "resize"; id: string; item: string };
type Status = { kind: "busy" } | { kind: "done"; text: string } | { kind: "error"; text: string };

const isDrop = (e: ReactDragEvent) => Array.from(e.dataTransfer?.types ?? []).includes(COMPONENT_DRAG_TYPE);

export function CanvasBlankDrafts({ drafts, zoom, appUrl, resolve, onChange, codegen }: CanvasBlankDraftsProps) {
  const grab = useRef<(Grab & { sx: number; sy: number; dx: number; dy: number }) | null>(null);
  const [drag, setDrag] = useState<(Grab & { dx: number; dy: number }) | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const scale = Math.max(zoom, 0.01);

  /** The drafts as drawn: the one being dragged (or its item) shown moved, nothing saved until the pointer is up. */
  const apply = (list: readonly BlankDraft[], g: (Grab & { dx: number; dy: number }) | null): readonly BlankDraft[] => {
    if (!g || (!g.dx && !g.dy)) return list;
    if (g.kind === "draft") return moveDraft(list, g.id, g.dx, g.dy);
    if (g.kind === "move") return moveItem(list, g.id, g.item, g.dx, g.dy);
    const it = list.find((d) => d.id === g.id)?.items.find((i) => i.id === g.item);
    return it ? resizeItem(list, g.id, g.item, { w: it.w + g.dx, h: it.h + g.dy }) : list;
  };
  const shown = apply(drafts, drag);

  const down = (g: Grab) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("input, button:not([data-grip])")) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    grab.current = { ...g, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 };
    if (g.kind !== "draft") setSelected(g.item);
  };
  const move = (e: ReactPointerEvent) => {
    const g = grab.current;
    if (!g) return;
    g.dx = (e.clientX - g.sx) / scale;
    g.dy = (e.clientY - g.sy) / scale;
    setDrag({ ...g });
  };
  const up = () => {
    const g = grab.current;
    grab.current = null;
    setDrag(null);
    if (g && (Math.round(g.dx) || Math.round(g.dy))) onChange([...apply(drafts, g)]);
  };
  const pointer = (g: Grab) => ({ onPointerDown: down(g), onPointerMove: move, onPointerUp: up, onPointerCancel: up });

  const onDrop = (d: BlankDraft) => (e: ReactDragEvent<HTMLDivElement>) => {
    if (!isDrop(e)) return;
    // The draft takes the drop: the canvas under it would make a component node.
    e.preventDefault();
    e.stopPropagation();
    const c = readComponentDrag(e.dataTransfer);
    const placed = c && resolve(c);
    if (!placed) return;
    const r = e.currentTarget.getBoundingClientRect();
    const k = r.width > 0 ? r.width / d.w : scale;
    const out = dropItem(drafts, d.id, placed, { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k });
    if (!out.id) return;
    onChange(out.drafts);
    setSelected(out.id);
  };

  const onItemKey = (d: BlankDraft, i: BlankDraftItem) => (e: ReactKeyboardEvent) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      // The canvas's own Delete removes the selected screen: this one is the item's.
      e.preventDefault();
      e.stopPropagation();
      onChange(deleteItem(drafts, d.id, i.id));
      setSelected(null);
    } else if (e.key === "Escape") setSelected(null);
  };

  const makeCode = async (d: BlankDraft) => {
    setStatus((s) => ({ ...s, [d.id]: { kind: "busy" } }));
    try {
      const r = await codegen.makeCode(draftLayout(d));
      const what = `${r.items} component${r.items === 1 ? "" : "s"}`;
      const text = r.written ? `Code for ${what}: ${r.file}` : `Laid out ${what} for ${r.file}. Not written yet: draft code generation isn't connected.`;
      setStatus((s) => ({ ...s, [d.id]: { kind: "done", text } }));
    } catch (e) {
      setStatus((s) => ({ ...s, [d.id]: { kind: "error", text: `Couldn't make code: ${e instanceof Error ? e.message : String(e)}` } }));
    }
  };

  return (
    <>
      {shown.map((d) => {
        const st = status[d.id];
        return (
          <div key={d.id} className="ip-scratch-draft" data-testid="blank-draft" data-draft={d.draft} style={{ left: d.x, top: d.y, width: d.w, height: d.h }}>
            <div className="ip-scratch-head" style={{ transform: `scale(${1 / Math.max(zoom, 0.25)})` }} {...pointer({ kind: "draft", id: d.id })}>
              <input
                key={d.draft}
                className="ip-scratch-name"
                aria-label="Draft name"
                defaultValue={d.draft}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={(e) => {
                  const next = renameDraft(drafts, d.id, e.target.value);
                  if (next.some((x, k) => x !== drafts[k])) onChange(next);
                  else e.target.value = d.draft;
                }}
              />
              <span className="ip-scratch-meta" data-testid="blank-draft-meta">
                Blank draft · {d.items.length} component{d.items.length === 1 ? "" : "s"}
              </span>
              <button
                type="button"
                className="ip-submit"
                data-testid="blank-draft-make-code"
                disabled={!d.items.length || st?.kind === "busy"}
                title="Turn this arrangement into flex/grid code with your tokens, in inspa/drafts/"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => void makeCode(d)}
              >
                Make code
              </button>
              <button type="button" className="ip-icon-btn" aria-label="Delete the draft" onPointerDown={(e) => e.stopPropagation()} onClick={() => onChange(removeDraft(drafts, d.id))}>
                <Icon name="close" />
              </button>
              {st && st.kind !== "busy" && (
                <span className="ip-scratch-meta" role={st.kind === "error" ? "alert" : "status"} data-testid="blank-draft-status">
                  {st.text}
                </span>
              )}
            </div>
            <div
              className="ip-scratch-body"
              data-testid="blank-draft-body"
              onPointerDown={(e) => {
                e.stopPropagation();
                setSelected(null);
              }}
              onDragOver={(e) => {
                if (!isDrop(e)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "copy";
              }}
              onDrop={onDrop(d)}
            >
              {!d.items.length && (
                <div className="ip-scratch-hint">
                  <strong>An empty draft</strong>
                  <span>Drag components here from System or + Component, place and size them freely, then Make code: it becomes flex and grid code with your tokens.</span>
                </div>
              )}
              {d.items.map((i) => (
                <PlacedItem
                  key={i.id}
                  item={i}
                  appUrl={appUrl}
                  selected={selected === i.id}
                  zoom={zoom}
                  grip={pointer({ kind: "move", id: d.id, item: i.id })}
                  corner={pointer({ kind: "resize", id: d.id, item: i.id })}
                  onKeyDown={onItemKey(d, i)}
                  onDelete={() => {
                    onChange(deleteItem(drafts, d.id, i.id));
                    setSelected(null);
                  }}
                />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

type Handlers = Pick<HTMLAttributes<HTMLElement>, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;

/** One placed component: its live render (not interactive: the box is what you grab), a corner to resize, and ×. */
function PlacedItem({
  item,
  appUrl,
  selected,
  zoom,
  grip,
  corner,
  onKeyDown,
  onDelete,
}: {
  item: BlankDraftItem;
  appUrl: string | null | undefined;
  selected: boolean;
  zoom: number;
  grip: Handlers;
  corner: Handlers;
  onKeyDown: (e: ReactKeyboardEvent) => void;
  onDelete: () => void;
}) {
  const url = libraryUrl(appUrl ?? null, { name: item.component, file: item.import }, item.props, null);
  const k = 1 / Math.max(zoom, 0.25);
  return (
    <div
      className="ip-bdraft-item"
      data-testid="blank-draft-item"
      data-component={item.component}
      data-selected={selected || undefined}
      tabIndex={0}
      role="group"
      aria-label={`${item.component} in the draft`}
      title={`${item.component} · ${item.import}`}
      style={{
        position: "absolute",
        left: item.x,
        top: item.y,
        width: item.w,
        height: item.h,
        cursor: "grab",
        touchAction: "none",
        outline: selected ? `${2 * k}px solid var(--ip-accent)` : `${k}px dashed var(--ip-border-strong)`,
        outlineOffset: 0,
      }}
      {...grip}
      onKeyDown={onKeyDown}
    >
      {url ? (
        <iframe
          src={url}
          title={`${item.component} render`}
          data-testid="blank-draft-render"
          tabIndex={-1}
          sandbox="allow-scripts allow-same-origin"
          style={{ display: "block", width: "100%", height: "100%", border: 0, pointerEvents: "none", background: "transparent" }}
        />
      ) : (
        <span className="ip-scratch-meta" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
          {item.component}
        </span>
      )}
      {selected && (
        <>
          <button type="button" className="ip-scratch-x" aria-label={`Delete ${item.component} from the draft`} style={{ transform: `scale(${k})`, transformOrigin: "100% 0" }} onPointerDown={(e) => e.stopPropagation()} onClick={onDelete}>
            <Icon name="close" />
          </button>
          <button
            type="button"
            data-grip=""
            data-testid="blank-draft-resize"
            aria-label={`Resize ${item.component}`}
            style={{
              position: "absolute",
              right: -5 * k,
              bottom: -5 * k,
              width: 10 * k,
              height: 10 * k,
              padding: 0,
              background: "var(--ip-bg)",
              border: `${k}px solid var(--ip-accent)`,
              cursor: "nwse-resize",
              touchAction: "none",
            }}
            {...corner}
          />
        </>
      )}
    </div>
  );
}
