/**
 * OV-8 reorder, neighbours make room (master doc › E06 Overlay; POL-Motion's "Drag to reorder": 180 ms, --ease-out,
 * neighbours FLIP). The editor draws the drag over the frame (its ReorderDrag) and posts `inspa:reorder-room` on every
 * drop change: the dragged element (`src` + `usage` + `nth`, as the editor's box tree names it) would land before or
 * after `target`. The frame's own elements are the app's, so only the overlay can move them: it slides the element and
 * its siblings into the order the drop would make, with the CSS `translate` property only (it composes with the app's
 * own `transform`), over REORDER_MS from where each is drawn now, so a new drop index retargets mid-slide. Reduced
 * motion: they jump. Only the elements named move: two instances of one component (one `src`) are told apart by `nth`.
 *
 * No `target` puts them back (animated); with `landed` the move was written, so the preview is held until the page
 * re-renders (a mutation inside the parent, at most LANDED_WAIT_MS) and then dropped at once: nothing jumps back first.
 * `reset()` (the design previews' discard, present mode, destroy) drops it at once.
 */
import { OVERLAY_ATTRIBUTE, REORDER_EASE, REORDER_MS, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { visibleStamped } from "../boxes.js";
import type { MessageHandlers } from "../features.js";
import type { BoxRef, ReorderRoomMessage } from "../protocol.js";

/** How long a landed move keeps its preview while waiting for the page to re-render. */
export const LANDED_WAIT_MS = 2000;

type Axis = "x" | "y";
interface Home {
  start: number;
  size: number;
}

/**
 * Where each of `n` items (home slots `homes`, in order along the axis) is drawn, as an offset from its home, when the
 * item at `from` moves to index `to`: the items are packed in the new order from the first slot's start, each followed
 * by the gap that followed that slot at home. Pure.
 */
export function roomOffsets(homes: readonly Home[], from: number, to: number): number[] {
  const n = homes.length;
  const order = homes.map((_, i) => i).filter((i) => i !== from);
  order.splice(Math.max(0, Math.min(to, order.length)), 0, from);
  const gaps = homes.slice(0, -1).map((h, i) => homes[i + 1]!.start - (h.start + h.size));
  const out = new Array<number>(n).fill(0);
  let pos = homes[0]?.start ?? 0;
  order.forEach((item, k) => {
    out[item] = pos - homes[item]!.start;
    pos += homes[item]!.size + (gaps[Math.min(k, gaps.length - 1)] ?? 0);
  });
  return out;
}

export type ReorderRoom = ReturnType<typeof installReorderRoom>;

export function installReorderRoom(ctx: Pick<OverlayContext, "win" | "doc" | "schedule">) {
  const { win, doc } = ctx;
  /** The preview in progress: the parent, its siblings at home (measured before anything moved) and the axis. */
  let room: { parent: Element; items: HTMLElement[]; homes: Home[]; axis: Axis } | null = null;
  /** Each moved element's own inline `translate` (to put back), its current offset and its running slide. */
  const moved = new Map<HTMLElement, { was: string; at: number; anim: Animation | null }>();
  let waiting: { observer: MutationObserver | null; timer: ReturnType<typeof setTimeout> } | null = null;

  const reduced = () => {
    try {
      return !!win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  };
  const fmt = (axis: Axis, px: number) => (axis === "y" ? `0px ${px}px` : `${px}px 0px`);

  /** The element the editor means: the `nth` visible element stamped `src` (and `usage`, when given). */
  function find(ref: BoxRef): HTMLElement | null {
    let n = 0;
    for (const { el } of visibleStamped(doc)) {
      if (el.getAttribute(SRC_ATTRIBUTE) !== ref.src) continue;
      if (n++ !== ref.nth) continue;
      return ref.usage === undefined || el.getAttribute(USAGE_ATTRIBUTE) === ref.usage ? (el as HTMLElement) : null;
    }
    return null;
  }

  /** The offset `el` is drawn at now (mid-slide too), along `axis`. */
  function drawn(el: HTMLElement, axis: Axis, fallback: number): number {
    let raw: string | undefined;
    try {
      raw = win.getComputedStyle?.(el)?.translate;
    } catch {
      raw = undefined;
    }
    if (!raw) return fallback; // no computed `translate` (old engines, test DOMs): where it was last sent
    if (raw === "none") return 0;
    const [x, y] = raw.split(/\s+/).map((v) => parseFloat(v) || 0);
    return axis === "y" ? (y ?? 0) : (x ?? 0);
  }

  function slide(el: HTMLElement, axis: Axis, to: number, animate: boolean) {
    const m = moved.get(el) ?? { was: el.style.getPropertyValue("translate"), at: 0, anim: null };
    if (!moved.has(el)) moved.set(el, m);
    if (m.at === to && !m.anim) return;
    const from = drawn(el, axis, m.at);
    m.anim?.cancel();
    m.anim = null;
    m.at = to;
    if (to) el.style.setProperty("translate", fmt(axis, to));
    else if (m.was) el.style.setProperty("translate", m.was);
    else el.style.removeProperty("translate");
    if (animate && from !== to && typeof el.animate === "function") {
      const a = el.animate([{ translate: fmt(axis, from) }, { translate: fmt(axis, to) }], { duration: REORDER_MS, easing: REORDER_EASE });
      m.anim = a;
      a.onfinish = () => {
        if (m.anim === a) m.anim = null;
        if (!m.at && moved.get(el) === m) moved.delete(el);
        ctx.schedule();
      };
    } else if (!to) moved.delete(el);
  }

  /** Drop the preview at once: every element back to its own inline `translate`, nothing animated. */
  function reset() {
    if (waiting) {
      waiting.observer?.disconnect();
      clearTimeout(waiting.timer);
      waiting = null;
    }
    for (const [el, m] of moved) {
      m.anim?.cancel();
      if (m.was) el.style.setProperty("translate", m.was);
      else el.style.removeProperty("translate");
    }
    moved.clear();
    room = null;
    ctx.schedule();
  }

  /** Measure `el`'s siblings at home (before anything of this preview moved them). */
  function measure(el: HTMLElement) {
    const parent = el.parentElement;
    if (!parent) return null;
    const items = (Array.from(parent.children) as HTMLElement[]).filter((c) => {
      if (c.hasAttribute(OVERLAY_ATTRIBUTE)) return false;
      const r = c.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    });
    if (items.length < 2 || !items.includes(el)) return null;
    const rects = items.map((c) => c.getBoundingClientRect());
    // As the editor reads a level (ReorderDrag's reorderDrop): stacked down a column, else laid along a row.
    const axis: Axis = rects[0]!.bottom <= rects[1]!.top + 1 ? "y" : "x";
    const homes = rects.map((r) => (axis === "y" ? { start: r.top, size: r.height } : { start: r.left, size: r.width }));
    return { parent, items, homes, axis };
  }

  function preview(msg: ReorderRoomMessage) {
    const el = find(msg);
    if (!msg.target) {
      if (msg.landed && room && moved.size) {
        // The move is in the source: keep the new order showing until the page draws it itself.
        if (waiting) return;
        const done = () => reset();
        const MO = (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
        const observer = typeof MO === "function" ? new MO(done) : null;
        if (observer) {
          // Not `style`: the preview's own writes would end it. A re-render moves nodes, restamps or retexts them.
          observer.observe(room.parent, { childList: true, subtree: true, characterData: true, attributeFilter: [SRC_ATTRIBUTE, USAGE_ATTRIBUTE] });
        }
        waiting = { observer, timer: setTimeout(done, LANDED_WAIT_MS) };
        return;
      }
      if (!room) return;
      const r = room;
      const animate = !reduced();
      for (const item of r.items) slide(item, r.axis, 0, animate);
      room = null;
      ctx.schedule();
      return;
    }
    const target = find(msg.target);
    if (!el || !target || el === target) return;
    if (waiting || (room && room.parent !== el.parentElement)) reset();
    if (!room || !room.items.includes(el) || !room.items.includes(target)) {
      if (moved.size) reset();
      room = measure(el);
    }
    const r = room;
    if (!r || !r.items.includes(target)) return;
    const from = r.items.indexOf(el);
    const others = r.items.filter((c) => c !== el);
    const to = others.indexOf(target) + (msg.target.where === "after" ? 1 : 0);
    const offsets = roomOffsets(r.homes, from, to);
    const animate = !reduced();
    r.items.forEach((item, i) => slide(item, r.axis, offsets[i]!, animate));
    ctx.schedule();
  }

  const onMessage: MessageHandlers = {
    "inspa:reorder-room": (data) => {
      if (typeof data.src === "string" && typeof data.nth === "number") preview(data);
    },
  };

  return {
    onMessage,
    reset,
    /** True while a preview (or a landed one waiting for the page) is showing. */
    get active() {
      return moved.size > 0 || waiting !== null;
    },
    dispose: reset,
  };
}
