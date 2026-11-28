/**
 * Sections on the canvas (the Canvas grouping docs page; the model is canvasModel's): a named box that holds screens,
 * component nodes and Scratch items. Its name tag sits above its top-left at one size on screen (`chrome`, like a
 * screen's title): drag it to move the section with everything in it, double-click it to rename, ⋯ for Rename, Fit to
 * content, Ungroup and Delete. Eight handles resize it (never smaller than what it holds). While something is dragged
 * over a section it would join, the section is marked `data-drop`.
 *
 * Drawn from the layout as shown (a drag or resize already applied by the canvas), so the box and what it holds move
 * in the same frame.
 */
import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import { groupSub, KIND_INFO, sectionKind, sectionMembers } from "./canvasGroupsModel.js";
import { type Bounds, type Section, TITLE_HEIGHT, type WorkspaceDoc } from "./canvasModel.js";
import { Icon } from "./Icon.js";
import { Menu } from "./kit/index.js";

/** A resize handle: which edges it moves. */
export type SectionHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: readonly SectionHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The box after dragging `handle` by (dx, dy), in canvas px. */
export function resizeBox(b: Bounds, handle: SectionHandle, dx: number, dy: number): Bounds {
  let { x, y, w, h } = b;
  if (handle.includes("w")) {
    x += dx;
    w -= dx;
  }
  if (handle.includes("e")) w += dx;
  if (handle.includes("n")) {
    y += dy;
    h -= dy;
  }
  if (handle.includes("s")) h += dy;
  // An edge dragged past the opposite one stops there (the model then keeps it around what the section holds).
  if (w < 0) {
    if (handle.includes("w")) x = b.x + b.w;
    w = 0;
  }
  if (h < 0) {
    if (handle.includes("n")) y = b.y + b.h;
    h = 0;
  }
  return { x, y, w, h };
}

export interface CanvasSectionsProps {
  /** The layout as shown (a drag or resize applied). */
  doc: WorkspaceDoc;
  zoom: number;
  /** Undoes the zoom for the name tag and the handles (canvasModel's `titleScale`). */
  chrome: number;
  selected: string | null;
  renaming: string | null;
  /** Sections something being dragged would join. */
  dropOn: readonly string[];
  /** Pointer down on a name tag: the canvas starts moving the section. */
  onLabelDown: (e: ReactPointerEvent, id: string) => void;
  onStartRename: (id: string | null) => void;
  onRename: (id: string, name: string) => void;
  onFit: (id: string) => void;
  onUngroup: (id: string) => void;
  onDelete: (id: string) => void;
  /** A resize in progress (the canvas shows it), or null when it ends without a change. */
  onResizing: (id: string, box: Bounds | null) => void;
  /** A resize dropped. */
  onResize: (id: string, box: Bounds) => void;
}

export function CanvasSections(p: CanvasSectionsProps) {
  const grab = useRef<{ id: string; handle: SectionHandle; from: Bounds; sx: number; sy: number; box: Bounds | null } | null>(null);
  /** Esc in the rename field: the blur that follows must not save. */
  const cancel = useRef(false);
  const handleDown = (sec: Section, handle: SectionHandle) => (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    grab.current = { id: sec.id, handle, from: { x: sec.x, y: sec.y, w: sec.w, h: sec.h }, sx: e.clientX, sy: e.clientY, box: null };
  };
  const handleMove = (e: ReactPointerEvent) => {
    const g = grab.current;
    if (!g) return;
    e.stopPropagation();
    g.box = resizeBox(g.from, g.handle, (e.clientX - g.sx) / p.zoom, (e.clientY - g.sy) / p.zoom);
    p.onResizing(g.id, g.box);
  };
  const handleUp = (e: ReactPointerEvent) => {
    const g = grab.current;
    grab.current = null;
    if (!g) return;
    e.stopPropagation();
    if (g.box) p.onResize(g.id, g.box);
    else p.onResizing(g.id, null);
  };
  return (
    <>
      {(p.doc.sections ?? []).map((sec) => {
        const kind = sectionKind(sec);
        return (
          <div
            key={sec.id}
            className="ip-section"
            data-testid="canvas-section"
            data-section={sec.id}
            data-name={sec.name}
            data-kind={kind}
            data-hug={sec.hug || undefined}
            data-selected={p.selected === sec.id || undefined}
            data-drop={p.dropOn.includes(sec.id) || undefined}
            style={{ left: sec.x, top: sec.y, width: sec.w, height: sec.h }}
          >
            <div
              className="ip-section-label"
              data-testid="canvas-section-label"
              title="Drag to move the section with everything in it; double-click to rename"
              style={{ width: sec.w / p.chrome, height: TITLE_HEIGHT, transform: `scale(${p.chrome})` }}
              onPointerDown={(e) => p.renaming !== sec.id && p.onLabelDown(e, sec.id)}
              onDoubleClick={() => p.onStartRename(sec.id)}
            >
              {kind !== "pages" && <Icon name={KIND_INFO[kind].icon} />}
              {p.renaming === sec.id ? (
                <input
                  autoFocus
                  aria-label="Section name"
                  defaultValue={sec.name}
                  onPointerDown={(e) => e.stopPropagation()}
                  onFocus={(e) => e.target.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") {
                      cancel.current = true;
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  onBlur={(e) => {
                    if (!cancel.current && e.target.value.trim() && e.target.value.trim() !== sec.name) p.onRename(sec.id, e.target.value);
                    cancel.current = false;
                    p.onStartRename(null);
                  }}
                />
              ) : (
                <span className="ip-section-name">{sec.name}</span>
              )}
              {kind === "scratch" && <span className="ip-kind-badge">Not in repo</span>}
              <span className="ip-screen-meta">{groupSub(p.doc, kind, sectionMembers(p.doc, sec))}</span>
              <span className="ip-title-actions" onPointerDown={(e) => e.stopPropagation()}>
                <Menu
                  align="start"
                  aria-label={`Section actions: ${sec.name}`}
                  trigger={
                    <button type="button" className="ip-icon-btn ip-section-more" aria-label={`Section actions: ${sec.name}`} title="More actions" onPointerDown={(e) => e.stopPropagation()}>
                      <Icon name="more" />
                    </button>
                  }
                  items={[
                    { label: "Rename", onSelect: () => p.onStartRename(sec.id) },
                    { label: "Fit to content", disabled: !!sec.hug, onSelect: () => p.onFit(sec.id) },
                    { label: "Ungroup (keep what is in it)", onSelect: () => p.onUngroup(sec.id) },
                    { separator: true },
                    { label: "Delete with what is in it", danger: true, onSelect: () => p.onDelete(sec.id) },
                  ]}
                />
              </span>
            </div>
            {HANDLES.map((h) => (
              <span
                key={h}
                className="ip-section-handle"
                data-handle={h}
                data-testid="section-handle"
                aria-hidden="true"
                style={{ ["--ip-handle-k" as string]: String(p.chrome) }}
                onPointerDown={handleDown(sec, h)}
                onPointerMove={handleMove}
                onPointerUp={handleUp}
                onPointerCancel={() => {
                  grab.current = null;
                  p.onResizing(sec.id, null);
                }}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}
