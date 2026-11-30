/**
 * OV-8 reorder (master doc › E06 Overlay): drag the selected child within its parent. A 2 px blue insertion line (the
 * kit's .k-insert) shows where it will land; on release the host writes the JSX in the new order (`reorder`, the
 * daemon's `/api/move`, no agent, one History step). Within one parent only; Esc cancels. ⌘↑ ⌘↓ (useDirectEdit.ts) move
 * one place. A press on an element that is not selected selects it, as always; only a selected one drags.
 */
import "@inspa/kit/overlay.css";
import { useEffect, useRef } from "react";
import { useDoc, useViewApi } from "../stores.js";
import { useOverlayCommands } from "./commands.js";
import { hitTest, type BoxTree } from "./hit.js";
import { useOverlay, type ElementRef, type OverlayStore } from "./selection.js";

type Box = { x: number; y: number; width: number; height: number };
export interface Drop {
  /** Where it lands among the other children (0 = first). */
  index: number;
  /** The sibling it goes next to, and on which side; null when it would not move. */
  target: { i: number; where: "before" | "after" } | null;
  /** The insertion line in the frame's px. */
  line: { x: number; y: number; length: number; vertical: boolean };
}

/**
 * Where the pointer (frame px) would drop the child `from` among `siblings` (their boxes, in order): children stacked
 * down a column are placed by y, laid along a row by x. Pure.
 */
export function reorderDrop(siblings: readonly Box[], from: number, px: number, py: number): Drop | null {
  const others = siblings.map((b, i) => ({ b, i })).filter((s) => s.i !== from);
  if (!others.length) return null;
  const probe = others.length > 1 ? [others[0]!.b, others[1]!.b] : [siblings[from]!, others[0]!.b].sort((a, b) => a.y - b.y || a.x - b.x);
  const column = probe[0]!.y + probe[0]!.height <= probe[1]!.y + 1;
  const p = column ? py : px;
  const mid = (b: Box) => (column ? b.y + b.height / 2 : b.x + b.width / 2);
  const start = (b: Box) => (column ? b.y : b.x);
  const end = (b: Box) => (column ? b.y + b.height : b.x + b.width);
  const index = others.filter((o) => mid(o.b) < p).length;
  const at = index < others.length ? start(others[index]!.b) : end(others[others.length - 1]!.b);
  const prev = index > 0 ? end(others[index - 1]!.b) : at;
  const pos = Math.min(prev, at) + Math.abs(at - prev) / 2;
  const across = siblings.map((b) => (column ? [b.x, b.x + b.width] : [b.y, b.y + b.height]));
  const lo = Math.min(...across.map((a) => a[0]!));
  const hi = Math.max(...across.map((a) => a[1]!));
  const line = column ? { x: lo, y: pos, length: hi - lo, vertical: false } : { x: pos, y: lo, length: hi - lo, vertical: true };
  const same = index === others.filter((o) => o.i < from).length;
  const target = same
    ? null
    : index < others.length
      ? { i: others[index]!.i, where: "before" as const }
      : { i: others[others.length - 1]!.i, where: "after" as const };
  return { index, target, line };
}

const THRESHOLD = 5;
const srcOf = (b: { usage?: string; src: string }) => b.usage ?? b.src;

export function ReorderDrag({
  store,
  treeOf,
  notify,
}: {
  store: OverlayStore;
  treeOf: (frameId: string) => BoxTree | undefined;
  notify: (text: string, failed?: boolean) => void;
}) {
  const view = useViewApi();
  const commands = useOverlayCommands();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const reorder = commands.reorder;
  const interact = useOverlay((s) => s.interact);
  const line = useRef<HTMLSpanElement>(null);
  const ghost = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = line.current?.closest(".ed-ov")?.parentElement;
    if (!root || !reorder || interact) return;
    let cand: { ref: ElementRef; x: number; y: number; node: number; frame: string } | null = null;
    let dragging: { drop: Drop | null; level: number[] } | null = null;
    const hide = () => {
      if (line.current) line.current.hidden = true;
      if (ghost.current) ghost.current.hidden = true;
      delete root.dataset.reordering;
    };
    const toFrame = (e: PointerEvent, frameId: string) => {
      const f = framesRef.current.find((x) => x.id === frameId);
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      return f ? { f, zoom, px: (e.clientX - r.left - x) / zoom - f.x, py: (e.clientY - r.top - y) / zoom - f.y } : null;
    };
    const onDown = (e: PointerEvent) => {
      cand = null;
      const sel = store.getState().selection;
      const t = e.target as Element | null;
      if (
        e.button !== 0 ||
        sel.length !== 1 ||
        e.shiftKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        !t?.closest?.(".ed-frame") ||
        root.dataset.space !== undefined
      )
        return;
      const ref = sel[0]!;
      const tree = treeOf(ref.frameId);
      const p = toFrame(e, ref.frameId);
      if (!tree || !p) return;
      const hit = hitTest(tree, p.px, p.py, true);
      const node = tree.nodes.find((n) => n.box.src === ref.src && n.box.x === ref.box.x && n.box.y === ref.box.y && n.box.width === ref.box.width);
      // The press must be on the selected element itself (or inside it), not on a neighbour.
      let inSel = false;
      for (let n = hit; n; n = n.parent === null ? null : tree.nodes[n.parent]!) if (n === node) inSel = true;
      if (node && inSel) cand = { ref, x: e.clientX, y: e.clientY, node: node.i, frame: ref.frameId };
    };
    const onMove = (e: PointerEvent) => {
      if (!cand) return;
      if (!dragging && Math.hypot(e.clientX - cand.x, e.clientY - cand.y) < THRESHOLD) return;
      const tree = treeOf(cand.frame);
      const p = toFrame(e, cand.frame);
      const me = tree?.nodes[cand.node];
      if (!tree || !p || !me) return;
      const level = me.parent === null ? tree.roots : tree.nodes[me.parent]!.children;
      if (level.length < 2) return void (cand = null);
      const drop = reorderDrop(
        level.map((i) => tree.nodes[i]!.box),
        level.indexOf(cand.node),
        p.px,
        p.py,
      );
      dragging = { drop, level };
      root.dataset.reordering = "";
      const { x, y, zoom } = view.getState().camera;
      const l = line.current;
      if (l && drop) {
        l.hidden = !drop.target;
        l.classList.toggle("k-insert--v", drop.line.vertical);
        l.style.left = `${x + (p.f.x + drop.line.x) * zoom}px`;
        l.style.top = `${y + (p.f.y + drop.line.y) * zoom}px`;
        l.style.width = drop.line.vertical ? "" : `${drop.line.length * zoom}px`;
        l.style.height = drop.line.vertical ? `${drop.line.length * zoom}px` : "";
      }
      // The lifted element's box follows the pointer.
      const g = ghost.current;
      if (g) {
        g.hidden = false;
        const b = cand.ref.box;
        const rr = root.getBoundingClientRect();
        g.style.width = `${b.width * zoom}px`;
        g.style.height = `${b.height * zoom}px`;
        g.style.transform = `translate(${e.clientX - rr.left - (b.width * zoom) / 2}px, ${e.clientY - rr.top - (b.height * zoom) / 2}px)`;
      }
    };
    const onUp = () => {
      const c = cand;
      const d = dragging;
      cand = null;
      dragging = null;
      hide();
      if (!c || !d?.drop?.target) return;
      const tree = treeOf(c.frame);
      const me = tree?.nodes[c.node];
      const to = tree?.nodes[d.level[d.drop.target.i]!];
      if (!tree || !me || !to) return;
      if (srcOf(me.box) === srcOf(to.box)) return notify("These are the same item repeated from a list: reorder the data, or ask in the prompt.", true);
      void reorder(c.frame, srcOf(me.box), srcOf(to.box), d.drop.target.where).then(
        (m) => notify(m || "Moved"),
        (x) => notify(`Couldn't move: ${x instanceof Error ? x.message : String(x)}`, true),
      );
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dragging) return;
      e.stopPropagation();
      cand = null;
      dragging = null;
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
  }, [view, store, treeOf, reorder, interact, notify]);

  return (
    <>
      <span ref={line} className="k-insert ed-ov-at" data-testid="editor-reorder-line" hidden />
      <div ref={ghost} className="k-sel ed-ov-at ed-reorder-ghost" data-testid="editor-reorder-ghost" hidden />
    </>
  );
}
