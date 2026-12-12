/**
 * OV-8 reorder (master doc › E06 Overlay): drag the selected child within its parent. A 2 px blue insertion line (the
 * kit's .k-insert) shows where it will land; on release the host writes the JSX in the new order (`reorder`, the
 * daemon's `/api/move`, no agent, one History step). Within one parent only; Esc cancels. ⌘↑ ⌘↓ (useDirectEdit.ts) move
 * one place. A press on an element that is not selected selects it, as always; only a selected one drags.
 * While it drags, the frame's own elements make room (#906): every drop change posts `inspa:reorder-room` to the frame,
 * which slides the neighbours (180 ms, transform only; they jump under reduced motion). Esc, a drop back in place or a
 * failed move sends it without a target (they slide back); a landed move sends `landed`, so the new order stays drawn
 * until hot reload re-renders the parent.
 */
import "@inspa/kit/overlay.css";
import { PROTOCOL_VERSION, type ReorderRoomMessage } from "@inspa/protocol";
import { useEffect, useRef } from "react";
import type { Bridge } from "./bridge.js";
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

/** The frame's count for `nth`: how many nodes before node `i` carry the same `src` (as the overlay's `inspa:boxes`). */
export function nthOf(tree: BoxTree, i: number): number {
  const src = tree.nodes[i]!.box.src;
  let n = 0;
  for (let k = 0; k < i; k++) if (tree.nodes[k]!.box.src === src) n++;
  return n;
}

/**
 * The `inspa:reorder-room` message for dragging node `node` of `tree`: with `target` (a node index and side) the
 * frame makes room there; without one the neighbours slide back, or with `landed` the new order stays drawn. Pure.
 */
export function roomMessage(
  tree: BoxTree,
  node: number,
  target: { node: number; where: "before" | "after" } | null,
  landed = false,
): ReorderRoomMessage {
  const ref = (i: number) => {
    const b = tree.nodes[i]!.box;
    return { src: b.src, ...(b.usage ? { usage: b.usage } : {}), nth: nthOf(tree, i) };
  };
  return {
    type: "inspa:reorder-room",
    version: PROTOCOL_VERSION,
    ...ref(node),
    ...(target ? { target: { ...ref(target.node), where: target.where } } : {}),
    ...(landed ? { landed: true } : {}),
  };
}

const THRESHOLD = 5;
const srcOf = (b: { usage?: string; src: string }) => b.usage ?? b.src;

export function ReorderDrag({
  store,
  treeOf,
  bridgeOf,
  notify,
}: {
  store: OverlayStore;
  treeOf: (frameId: string) => BoxTree | undefined;
  /** The frame's bridge, for the neighbours making room (OV-8, `inspa:reorder-room`). */
  bridgeOf?: (frameId: string) => Bridge | undefined;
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
    // The box tree is kept from the press: while the frame makes room its elements are drawn offset, so a fresh
    // `inspa:boxes` mid-drag would carry those offsets.
    let cand: { ref: ElementRef; x: number; y: number; node: number; frame: string; tree: BoxTree } | null = null;
    let dragging: { drop: Drop | null; level: number[] } | null = null;
    /** The drop the frame was last told about ("" = none), so it is posted only when it changes. */
    let roomed = "";
    const room = (c: { frame: string; node: number; tree: BoxTree }, target: { node: number; where: "before" | "after" } | null, landed = false) => {
      const key = target ? `${target.node}:${target.where}` : "";
      if (key === roomed && !landed) return;
      roomed = key;
      bridgeOf?.(c.frame)?.post(roomMessage(c.tree, c.node, target, landed));
    };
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
      if (node && inSel) cand = { ref, x: e.clientX, y: e.clientY, node: node.i, frame: ref.frameId, tree };
    };
    const onMove = (e: PointerEvent) => {
      if (!cand) return;
      if (!dragging && Math.hypot(e.clientX - cand.x, e.clientY - cand.y) < THRESHOLD) return;
      const tree = cand.tree;
      const p = toFrame(e, cand.frame);
      const me = tree.nodes[cand.node];
      if (!p || !me) return;
      const level = me.parent === null ? tree.roots : tree.nodes[me.parent]!.children;
      if (level.length < 2) return void (cand = null);
      const drop = reorderDrop(
        level.map((i) => tree.nodes[i]!.box),
        level.indexOf(cand.node),
        p.px,
        p.py,
      );
      dragging = { drop, level };
      room(cand, drop?.target ? { node: level[drop.target.i]!, where: drop.target.where } : null);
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
      if (!c || !d) return;
      const back = () => room(c, null);
      if (!d.drop?.target) return back();
      const tree = c.tree;
      const me = tree.nodes[c.node];
      const to = tree.nodes[d.level[d.drop.target.i]!];
      if (!me || !to) return back();
      if (srcOf(me.box) === srcOf(to.box)) {
        back();
        return notify("These are the same item repeated from a list: reorder the data, or ask in the prompt.", true);
      }
      void reorder(c.frame, srcOf(me.box), srcOf(to.box), d.drop.target.where).then(
        (m) => {
          room(c, null, true);
          notify(m || "Moved");
        },
        (x) => {
          back();
          notify(`Couldn't move: ${x instanceof Error ? x.message : String(x)}`, true);
        },
      );
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dragging) return;
      e.stopPropagation();
      if (cand) room(cand, null);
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
  }, [view, store, treeOf, bridgeOf, reorder, interact, notify]);

  return (
    <>
      <span ref={line} className="k-insert ed-ov-at" data-testid="editor-reorder-line" hidden />
      <div ref={ghost} className="k-sel ed-ov-at ed-reorder-ghost" data-testid="editor-reorder-ghost" hidden />
    </>
  );
}
