/**
 * Scratch on the canvas (Ink v8, ui-revamp §12.11), drawn in canvas coordinates inside the zoomed layer: sticky notes
 * for the team and draft frames the designer blocks out. Neither is code; both are saved with the canvas layout. A
 * draft's Build asks the agent for a real route from its name and blocks (`draftPrompt`) and leaves the canvas.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "./Icon.js";
import { addBlock, removeBlock, removeItem, updateBlock, updateItem, type ScratchItem } from "./scratchModel.js";

export interface CanvasScratchProps {
  items: readonly ScratchItem[];
  zoom: number;
  onChange: (items: ScratchItem[]) => void;
  /** Build a draft (omitted = the agent can't write new screens here). */
  onBuild?: ((draft: ScratchItem) => void) | undefined;
  /**
   * The canvas shows the drag (the Canvas grouping docs page): `items` already come moved, so the item and the box of the
   * section it is joining or leaving move in the same frame. `onDrag` reports the offset (null when it ends without a
   * move) and `onDrop` the move; without them, the item is moved here and saved with `onChange`.
   */
  onDrag?: ((id: string, dx: number, dy: number) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
  onDrop?: ((id: string, dx: number, dy: number) => void) | undefined;
  /** Drafts an agent is writing (ids): their sheet takes the kit's agent comet (`.k-agent`) and holds still until it lands. */
  writing?: readonly string[] | undefined;
}

/**
 * A draft's sheet is the kit's new sheet (DS-Canvas "Pending: generating and new", `.k-new` in @inspa/kit/canvas.css):
 * white, with a dashed placement line where the content will go. The line is `.k-new`'s ::after, so `.k-agent`'s comet
 * (its ::before) composes on the same box. The sheet fills the draft (inline, so the kit's `:where` defaults yield) and
 * keeps the draft's outline.
 */
export const DRAFT_SHEET_STYLE = { position: "absolute", inset: 0, boxShadow: "0 0 0 1px var(--line), var(--sh-1)" } as const;
export const draftSheetClass = (writing: boolean): string => (writing ? "k-new k-agent" : "k-new");

export function CanvasScratch({ items, zoom, onChange, onBuild, onDrag, onDragEnd, onDrop, writing }: CanvasScratchProps) {
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const grab = useRef<{ id: string; sx: number; sy: number; dx: number; dy: number } | null>(null);
  const down = (id: string) => (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, button")) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    grab.current = { id, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 };
  };
  const move = (e: ReactPointerEvent) => {
    const g = grab.current;
    if (!g) return;
    g.dx = (e.clientX - g.sx) / zoom;
    g.dy = (e.clientY - g.sy) / zoom;
    if (onDrag) onDrag(g.id, g.dx, g.dy);
    else setDrag({ id: g.id, dx: g.dx, dy: g.dy });
  };
  const up = () => {
    const g = grab.current;
    grab.current = null;
    if (g && (Math.round(g.dx) || Math.round(g.dy))) {
      const item = items.find((i) => i.id === g.id);
      if (onDrop) onDrop(g.id, g.dx, g.dy);
      else if (item) onChange(updateItem(items, g.id, { x: Math.round(item.x + g.dx), y: Math.round(item.y + g.dy) }));
    } else onDragEnd?.();
    setDrag(null);
  };
  const at = (i: ScratchItem) => (drag?.id === i.id ? { left: i.x + drag.dx, top: i.y + drag.dy } : { left: i.x, top: i.y });
  const stop = (e: ReactPointerEvent) => e.stopPropagation();

  return (
    <>
      {/* Sketches (H3) are drawn by ./CanvasSketch.tsx. */}
      {items
        .filter((i) => i.kind !== "sketch" && i.kind !== "proposal")
        .map((i) =>
          i.kind === "image" ? (
            <div
              key={i.id}
              className="ip-scratch-image"
              data-testid="scratch-image"
              style={{ ...at(i), width: i.w, height: i.h }}
              onPointerDown={down(i.id)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
            >
              <img src={`/api/scratch/images/${encodeURIComponent(i.image ?? "")}`} alt={i.text || "Reference image"} draggable={false} />
              <span className="ip-scratch-by">Reference</span>
              <button
                type="button"
                className="ip-scratch-x"
                aria-label="Delete the image"
                onPointerDown={stop}
                onClick={() => onChange(removeItem(items, i.id))}
              >
                <Icon name="close" />
              </button>
            </div>
          ) : i.kind === "note" ? (
            <div
              key={i.id}
              className="ip-scratch-note"
              data-testid="scratch-note"
              style={{ ...at(i), width: i.w, height: i.h }}
              onPointerDown={down(i.id)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
            >
              <textarea
                className="ip-scratch-note-text"
                aria-label="Note for the team"
                placeholder="Write a note for the team"
                defaultValue={i.text ?? ""}
                onPointerDown={stop}
                onBlur={(e) => e.target.value !== (i.text ?? "") && onChange(updateItem(items, i.id, { text: e.target.value }))}
              />
              <button
                type="button"
                className="ip-scratch-x"
                aria-label="Delete the note"
                onPointerDown={stop}
                onClick={() => onChange(removeItem(items, i.id))}
              >
                <Icon name="close" />
              </button>
            </div>
          ) : (
            <div key={i.id} className="ip-scratch-draft" data-testid="scratch-draft" data-scratch={i.id} style={{ ...at(i), width: i.w, height: i.h }}>
              <div
                className="ip-scratch-head"
                style={{ transform: `scale(${1 / Math.max(zoom, 0.25)})` }}
                onPointerDown={down(i.id)}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
              >
                <input
                  className="ip-scratch-name"
                  aria-label="Draft name"
                  defaultValue={i.name ?? ""}
                  onPointerDown={stop}
                  onBlur={(e) => e.target.value !== (i.name ?? "") && onChange(updateItem(items, i.id, { name: e.target.value }))}
                />
                <span className="v-chip v-chip--draft" data-testid="draft-chip">Draft</span>
                <span className="ip-scratch-meta">{(i.blocks ?? []).length} blocks · not code yet</span>
                <button type="button" className="ip-toggle" onPointerDown={stop} onClick={() => onChange(addBlock(items, i.id))}>
                  <Icon name="plus" />
                  Block
                </button>
                {onBuild && (
                  <button type="button" className="ip-submit" data-testid="scratch-build" onPointerDown={stop} onClick={() => onBuild(i)}>
                    Build
                  </button>
                )}
                <button
                  type="button"
                  className="ip-icon-btn"
                  aria-label="Delete the draft"
                  onPointerDown={stop}
                  onClick={() => onChange(removeItem(items, i.id))}
                >
                  <Icon name="close" />
                </button>
              </div>
              <div className={draftSheetClass(!!writing?.includes(i.id))} data-testid="scratch-sheet" style={DRAFT_SHEET_STYLE} onPointerDown={stop}>
                {!(i.blocks ?? []).length && (
                  <div className="ip-scratch-hint">
                    <strong>A new screen</strong>
                    <span>Add blocks and name them (a table, a form, a chart), then Build: your agent writes the route with your components.</span>
                  </div>
                )}
                {(i.blocks ?? []).map((b) => (
                  <div key={b.id} className="ip-scratch-block" data-testid="scratch-block" style={{ left: b.x, top: b.y, width: b.w, height: b.h }}>
                    <input
                      className="ip-scratch-block-label"
                      aria-label="Block"
                      placeholder="Name it: table, form, chart…"
                      defaultValue={b.label}
                      onBlur={(e) => e.target.value !== b.label && onChange(updateBlock(items, i.id, b.id, e.target.value))}
                    />
                    <button type="button" className="ip-scratch-x" aria-label="Remove the block" onClick={() => onChange(removeBlock(items, i.id, b.id))}>
                      <Icon name="close" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ),
        )}
    </>
  );
}
