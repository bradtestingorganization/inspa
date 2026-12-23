/**
 * The drawn layers in the Layers panel (WF-3, E16 › DR-3): the canvas scene as a tree above the screen's own layers. A click
 * picks one, ⇧ adds (or takes it out), through the same setter the marquee uses (`pickMany`), so frames and layers are
 * picked together. Drag a row to reorder it or drop it into a frame (one atomic move, one undo step); double-click renames;
 * each row's eye hides it and its lock keeps the canvas from picking it (Layers still can). Tab moves through the rows,
 * Enter or Space picks, F2 renames.
 */
import type { SceneOp } from "@inspa/protocol";
import { keyText } from "../keyText.js";
import { useEffect, useState, type DragEvent } from "react";
import { useView, useViewApi } from "../stores.js";
import { renameOps, toggleFlagOps, treeDropOps, type TreeDrop } from "./arrange.js";
import { CANVAS_ORIGIN, canvasScene } from "./canvasScene.js";
import { refOf } from "./CanvasDraw.js";
import { applyOp, readScene } from "./yscene.js";

const DRAG_TYPE = "application/x-inspa-layer";

export function DrawnLayers() {
  const view = useViewApi();
  const { doc, undo } = canvasScene();
  const [scene, setScene] = useState(() => readScene(doc));
  const picked = useView((s) => s.drawSelection);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: TreeDrop } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  useEffect(() => {
    const sync = () => setScene(readScene(doc));
    doc.on("afterTransaction", sync);
    sync();
    return () => doc.off("afterTransaction", sync);
  }, [doc]);

  const rows: { id: string; depth: number }[] = [];
  const walk = (parent: string, depth: number) => {
    // Topmost first, like the Layers panel.
    for (const id of [...(scene.children[parent] ?? [])].reverse()) {
      if (!scene.layers[id]) continue;
      rows.push({ id, depth });
      walk(id, depth + 1);
    }
  };
  walk("", 0);
  if (!rows.length) return null;

  // One transaction per command: one undo step, on the canvas's own undo.
  const run = (ops: SceneOp[]) => {
    if (ops.length) doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN);
  };

  const pick = (id: string, add: boolean) => {
    const s = view.getState();
    const on = s.drawSelection.some((r) => r.id === id);
    const next = add ? (on ? s.drawSelection.filter((r) => r.id !== id) : [...s.drawSelection, refOf(scene.layers[id]!)]) : [refOf(scene.layers[id]!)];
    s.pickMany(add ? s.selection : [], next);
  };

  // A row's flag button works on the whole selection when the row is in it, else on that row alone.
  const toggle = (id: string, flag: "hidden" | "locked") => {
    const ids = picked.some((r) => r.id === id) ? picked.map((r) => r.id) : [id];
    run(toggleFlagOps(readScene(doc), ids, flag));
  };

  const whereAt = (e: DragEvent<HTMLElement>, id: string): TreeDrop => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientY - r.top) / Math.max(1, r.height);
    if (scene.layers[id]?.kind === "frame") return f < 0.25 ? "above" : f > 0.75 ? "below" : "inside";
    return f < 0.5 ? "above" : "below";
  };

  return (
    <div className="v-list v-tree ed-drawn-layers" role="tree" aria-label="Drawn layers" aria-multiselectable="true" data-testid="layers-drawn">
      {rows.map(({ id, depth }) => {
        const l = scene.layers[id]!;
        const on = picked.some((r) => r.id === id);
        const name = l.name || l.kind;
        return (
          <div
            key={id}
            className={`v-li${on ? " v-li--sel" : ""}${l.hidden ? " ed-drawn-hidden" : ""}`}
            role="treeitem"
            aria-selected={on}
            aria-level={depth + 1}
            tabIndex={0}
            draggable={renaming !== id}
            data-testid="layers-drawn-row"
            data-layer-id={id}
            data-kind={l.kind}
            data-hidden={l.hidden ? "" : undefined}
            data-locked={l.locked ? "" : undefined}
            data-drop={drop?.id === id ? drop.where : undefined}
            data-dragging={dragging === id ? "" : undefined}
            style={{ ["--v-depth" as string]: depth }}
            onClick={(e) => pick(id, e.shiftKey)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setRenaming(id);
            }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              // The canvas leaves keys in a tree to the tree, so ⌘Z and ⇧⌘Z undo a Layers drag, hide or rename from here.
              const k = e.key.toLowerCase();
              if ((e.metaKey || e.ctrlKey) && !e.altKey && (k === "z" || k === "y")) {
                const redo = k === "y" || e.shiftKey;
                if (!(redo ? undo.redoStack.length : undo.undoStack.length)) return;
                e.preventDefault();
                e.stopPropagation();
                if (redo) undo.redo();
                else undo.undo();
                return;
              }
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                pick(id, e.shiftKey);
              } else if (e.key === "F2") {
                e.preventDefault();
                setRenaming(id);
              }
            }}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, id);
              e.dataTransfer.effectAllowed = "move";
              setDragging(id);
            }}
            onDragEnd={() => {
              setDragging(null);
              setDrop(null);
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              const where = whereAt(e, id);
              if (drop?.id !== id || drop.where !== where) setDrop({ id, where });
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null) && drop?.id === id) setDrop(null);
            }}
            onDrop={(e) => {
              const from = e.dataTransfer.getData(DRAG_TYPE);
              if (!from) return;
              e.preventDefault();
              const where = whereAt(e, id);
              setDrop(null);
              setDragging(null);
              run(treeDropOps(readScene(doc), from, id, where));
            }}
          >
            <span className="v-tw" aria-hidden="true" />
            <span className="v-kind" aria-hidden="true" />
            {renaming === id ? (
              <input
                className="ed-drawn-rename"
                aria-label={`Rename ${name}`}
                data-testid="layers-drawn-rename"
                defaultValue={l.name ?? ""}
                placeholder={l.kind}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    run(renameOps(readScene(doc), id, e.currentTarget.value));
                    setRenaming(null);
                  } else if (e.key === "Escape") setRenaming(null);
                }}
                onBlur={(e) => {
                  run(renameOps(readScene(doc), id, e.currentTarget.value));
                  setRenaming(null);
                }}
              />
            ) : (
              <span className="ed-pan-name">{name}</span>
            )}
            <button
              type="button"
              className={`ed-layer-eye ed-layer-lock${l.locked ? " ed-layer-eye--on" : ""}`}
              aria-label={`${l.locked ? "Unlock" : "Lock"} ${name}`}
              aria-pressed={!!l.locked}
              title={keyText(l.locked ? "Unlock (⇧⌘L)" : "Lock: the canvas can't pick it (⇧⌘L)")}
              tabIndex={-1}
              draggable={false}
              data-testid="layers-drawn-lock"
              onClick={(e) => {
                e.stopPropagation();
                toggle(id, "locked");
              }}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3.5" y="7.5" width="9" height="6" rx="1.2" />
                <path d={l.locked ? "M5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2" : "M5.5 7.5V5.5a2.5 2.5 0 0 1 4.8-1"} />
              </svg>
            </button>
            <button
              type="button"
              className={`ed-layer-eye${l.hidden ? " ed-layer-eye--on" : ""}`}
              aria-label={`${l.hidden ? "Show" : "Hide"} ${name}`}
              aria-pressed={!!l.hidden}
              title={keyText(l.hidden ? "Show (⇧⌘H)" : "Hide (⇧⌘H)")}
              tabIndex={-1}
              draggable={false}
              data-testid="layers-drawn-eye"
              onClick={(e) => {
                e.stopPropagation();
                toggle(id, "hidden");
              }}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
                <circle cx="8" cy="8" r="1.8" />
                {l.hidden && <path d="M2.5 13.5l11-11" />}
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
