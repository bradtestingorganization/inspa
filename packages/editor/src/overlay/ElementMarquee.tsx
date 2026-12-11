/**
 * OV-4 / OV-9 marquee (master doc › E06 Overlay; V3-03 Selection, "Marquee follows pointer, then snap"): a drag
 * inside a frame draws a box and selects the elements it holds (the outermost ones, not their insides). A plain drag
 * replaces the selection; ⇧-drag adds to what was selected before the press. A drag that starts on the one selected
 * element stays that element's drag (ReorderDrag.tsx); a click with no movement is the canvas's (SR-4). The result is
 * one multi-selection on that frame; the drag ends on release, Esc drops it. Rings appear on release only (MO-SEL-10):
 * a press this marquee may grow from is `onArm`ed, and the overlay holds that press's own select until `onRelease`
 * says the pointer never moved (a click).
 */
import { useEffect, useRef } from "react";
import { useDoc, useViewApi } from "../stores.js";
import { hitTest, type BoxTree } from "./hit.js";
import type { MarqueePreview } from "./LikeRings.js";
import { textEditingOf } from "./text-editing.js";
import { elementKey, useOverlay, type ElementRef, type OverlayStore } from "./selection.js";

/** How far (px) the pointer moves before a press becomes a marquee drag. */
export const THRESHOLD = 5;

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

/** The marquee's result: a plain drag's own hits; a ⇧-drag adds them to what was selected before the press. */
export function marqueeResult(before: readonly ElementRef[], hits: readonly ElementRef[], add: boolean): ElementRef[] {
  if (!add) return [...hits];
  const out = before.filter((e) => e.frameId === hits[0]?.frameId);
  const keys = new Set(out.map(elementKey));
  for (const h of hits) if (!keys.has(elementKey(h))) out.push(h);
  return out;
}

/** Whether a press at (px, py) in frame px lands on the selected element `sel` or inside it: that drag is the element's. */
export function onSelected(tree: BoxTree, sel: ElementRef, px: number, py: number): boolean {
  const node = tree.nodes.find((n) => n.box.src === sel.src && n.box.x === sel.box.x && n.box.y === sel.box.y && n.box.width === sel.box.width);
  if (!node) return false;
  for (let n = hitTest(tree, px, py, true); n; n = n.parent === null ? null : tree.nodes[n.parent]!) if (n === node) return true;
  return false;
}

export function ElementMarquee({
  store,
  treeOf,
  refOf,
  onPreview,
  onCommitRect,
  onArm,
  onRelease,
}: {
  store: OverlayStore;
  treeOf: (frameId: string) => BoxTree | undefined;
  refOf: (frameId: string, tree: BoxTree, i: number) => ElementRef;
  onPreview?: (p: MarqueePreview | null) => void;
  onCommitRect?: (r: { x: number; y: number; width: number; height: number } | null) => void;
  /** Every primary press, before the overlay's own: whether this press may grow into a marquee. */
  onArm?: (armed: boolean) => void;
  /** An armed press ended: `moved` false is a click (release with no drag), true a drag or an Esc. */
  onRelease?: (moved: boolean) => void;
}) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const interact = useOverlay((s) => s.interact);
  const box = useRef<HTMLDivElement>(null);
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  const commitRectRef = useRef(onCommitRect);
  commitRectRef.current = onCommitRect;
  const armRef = useRef(onArm);
  armRef.current = onArm;
  const releaseRef = useRef(onRelease);
  releaseRef.current = onRelease;

  useEffect(() => {
    const root = box.current?.closest(".ed-ov")?.parentElement;
    if (!root || interact) return;
    let drag: { frameId: string; wx: number; wy: number; sx: number; sy: number; moved: boolean; add: boolean; before: ElementRef[] } | null = null;
    const hide = () => {
      if (box.current) box.current.hidden = true;
      previewRef.current?.(null);
    };
    const toFrame = (f: { x: number; y: number }, cx: number, cy: number) => {
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      return [(cx - r.left - x) / zoom - f.x, (cy - r.top - y) / zoom - f.y] as const;
    };
    const toRoot = (f: { x: number; y: number }, wx: number, wy: number) => {
      const { x, y, zoom } = view.getState().camera;
      return [x + (f.x + wx) * zoom, y + (f.y + wy) * zoom] as const;
    };
    // In the window's capture phase, before the overlay's own press selects (or ⇧-toggles) the element under the
    // pointer: the selection as it was is what a ⇧-drag adds to, and what decides whether this drag is the element's.
    const onDown = (e: PointerEvent) => {
      drag = null;
      armRef.current?.(false);
      const t = e.target as Element | null;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || !t || !root.contains(t) || !t.closest?.(".ed-frame")) return;
      // A press on the overlay's own handles (resize, padding, gap) or while Space pans is theirs, not a marquee.
      if (root.dataset.space !== undefined || t.closest(".ed-ov")) return;
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      const wx = (e.clientX - r.left - x) / zoom;
      const wy = (e.clientY - r.top - y) / zoom;
      const f = [...framesRef.current].reverse().find((f) => !f.draft && f.src && wx >= f.x && wy >= f.y && wx < f.x + f.w && wy < f.y + f.h);
      if (!f) return;
      // Text being edited in place keeps its presses (a drag there selects words).
      if (textEditingOf(store).getState().editing !== null) return;
      const before = [...store.getState().selection];
      if (!e.shiftKey && before.length === 1 && before[0]!.frameId === f.id) {
        const tree = treeOf(f.id);
        if (tree && onSelected(tree, before[0]!, wx - f.x, wy - f.y)) return;
      }
      drag = { frameId: f.id, wx: wx - f.x, wy: wy - f.y, sx: e.clientX, sy: e.clientY, moved: false, add: e.shiftKey, before };
      armRef.current?.(true);
    };
    const hitsFor = (d: NonNullable<typeof drag>, clientX: number, clientY: number) => {
      const tree = treeOf(d.frameId);
      const f = framesRef.current.find((x) => x.id === d.frameId);
      if (!tree || !f) return [];
      const [wx2, wy2] = toFrame(f, clientX, clientY);
      return boxesInside(tree, d.wx, d.wy, wx2, wy2).map((i) => refOf(d.frameId, tree, i));
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < THRESHOLD) return;
      drag.moved = true;
      const f = framesRef.current.find((x) => x.id === drag!.frameId);
      const r = root.getBoundingClientRect();
      const b = box.current;
      if (!b || !f) return;
      const [x1, y1] = toRoot(f, drag.wx, drag.wy);
      const x2 = e.clientX - r.left;
      const y2 = e.clientY - r.top;
      b.hidden = false;
      b.style.left = `${Math.min(x1, x2)}px`;
      b.style.top = `${Math.min(y1, y2)}px`;
      b.style.width = `${Math.abs(x2 - x1)}px`;
      b.style.height = `${Math.abs(y2 - y1)}px`;
      const els = hitsFor(drag, e.clientX, e.clientY);
      previewRef.current?.({
        frameId: drag.frameId,
        boxes: els.map((el) => ({ key: elementKey(el), box: el.box })),
      });
    };
    const onUp = (e: PointerEvent) => {
      const d = drag;
      drag = null;
      const f = d ? framesRef.current.find((x) => x.id === d.frameId) : undefined;
      const r = root.getBoundingClientRect();
      let marqRect: { x: number; y: number; width: number; height: number } | null = null;
      if (d?.moved && f) {
        const [x1, y1] = toRoot(f, d.wx, d.wy);
        const x2 = e.clientX - r.left;
        const y2 = e.clientY - r.top;
        marqRect = { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
      }
      const els = d?.moved ? hitsFor(d, e.clientX, e.clientY) : [];
      hide();
      if (d) releaseRef.current?.(d.moved);
      if (!d?.moved || !els.length) return;
      commitRectRef.current?.(marqRect);
      store.getState().setSelection(marqueeResult(d.before, els, d.add));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !drag) return;
      e.stopPropagation();
      drag = null;
      hide();
      releaseRef.current?.(true);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey, true);
      hide();
    };
  }, [view, store, treeOf, refOf, interact]);

  return <div ref={box} className="ed-marquee" data-testid="editor-element-marquee" hidden />;
}
