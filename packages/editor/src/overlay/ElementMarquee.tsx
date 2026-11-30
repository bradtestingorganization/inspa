/**
 * OV-4 marquee (master doc › E06 Overlay: "⇧-click, or Select all like this" and the canvas's own marquee, SH-1, one
 * level down): ⇧-drag inside a frame draws a box and selects the elements it holds (the outermost ones, not their
 * insides). The result is one multi-selection on that frame; the drag ends on release, Esc drops it.
 */
import { useEffect, useRef } from "react";
import { useDoc, useViewApi } from "../stores.js";
import type { BoxTree } from "./hit.js";
import { useOverlay, type ElementRef, type OverlayStore } from "./selection.js";

const THRESHOLD = 5;

/** The elements of `tree` that lie wholly inside the rectangle (frame px), outermost first, none inside another. */
export function boxesInside(tree: BoxTree, x1: number, y1: number, x2: number, y2: number): number[] {
  const [l, r] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [t, b] = [Math.min(y1, y2), Math.max(y1, y2)];
  const held = (i: number) => {
    const o = tree.nodes[i]!.box;
    return o.x >= l && o.y >= t && o.x + o.width <= r && o.y + o.height <= b && o.width > 0 && o.height > 0;
  };
  return tree.nodes.filter((n) => held(n.i) && !(n.parent !== null && held(n.parent))).map((n) => n.i);
}

export function ElementMarquee({
  store,
  treeOf,
  refOf,
}: {
  store: OverlayStore;
  treeOf: (frameId: string) => BoxTree | undefined;
  refOf: (frameId: string, tree: BoxTree, i: number) => ElementRef;
}) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const interact = useOverlay((s) => s.interact);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = box.current?.closest(".ed-ov")?.parentElement;
    if (!root || interact) return;
    let drag: { frameId: string; x: number; y: number; moved: boolean } | null = null;
    const hide = () => {
      if (box.current) box.current.hidden = true;
    };
    const onDown = (e: PointerEvent) => {
      drag = null;
      const t = e.target as Element | null;
      if (e.button !== 0 || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || !t?.closest?.(".ed-frame")) return;
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      const wx = (e.clientX - r.left - x) / zoom;
      const wy = (e.clientY - r.top - y) / zoom;
      const f = [...framesRef.current].reverse().find((f) => !f.draft && f.src && wx >= f.x && wy >= f.y && wx < f.x + f.w && wy < f.y + f.h);
      if (f) drag = { frameId: f.id, x: e.clientX, y: e.clientY, moved: false };
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < THRESHOLD) return;
      drag.moved = true;
      const r = root.getBoundingClientRect();
      const b = box.current;
      if (!b) return;
      b.hidden = false;
      b.style.left = `${Math.min(drag.x, e.clientX) - r.left}px`;
      b.style.top = `${Math.min(drag.y, e.clientY) - r.top}px`;
      b.style.width = `${Math.abs(e.clientX - drag.x)}px`;
      b.style.height = `${Math.abs(e.clientY - drag.y)}px`;
    };
    const onUp = (e: PointerEvent) => {
      const d = drag;
      drag = null;
      hide();
      if (!d?.moved) return;
      const tree = treeOf(d.frameId);
      const f = framesRef.current.find((x) => x.id === d.frameId);
      if (!tree || !f) return;
      const { x, y, zoom } = view.getState().camera;
      const r = root.getBoundingClientRect();
      const to = (cx: number, cy: number) => [(cx - r.left - x) / zoom - f.x, (cy - r.top - y) / zoom - f.y] as const;
      const [x1, y1] = to(d.x, d.y);
      const [x2, y2] = to(e.clientX, e.clientY);
      const els = boxesInside(tree, x1, y1, x2, y2).map((i) => refOf(d.frameId, tree, i));
      if (els.length) store.getState().setSelection(els);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !drag) return;
      e.stopPropagation();
      drag = null;
      hide();
    };
    root.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey, true);
    return () => {
      root.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey, true);
      hide();
    };
  }, [view, store, treeOf, refOf, interact]);

  return <div ref={box} className="ed-marquee" data-testid="editor-element-marquee" hidden />;
}
