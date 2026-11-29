// @inspa/kit/reorder: drag to reorder, one primitive for every list (layers, pages, screens, frame sets) (#298,
// master doc › Polish › POL-Motion › Every moment, specified › "Drag to reorder": "Lifted item gets sh-2; neighbours
// make room. 180 ms, --ease-out. Neighbours FLIP; the dragged item follows the pointer with no lag.").
//
// The lifted item follows the pointer by writing `transform` on every pointermove, outside React, with no transition.
// The neighbours slide into their new slots with the Web Animations API, on `transform` only. The list's DOM is not
// touched during the drag: the drop calls `onMove(from, to)` and the caller reorders its own data; on the next frame
// every item FLIPs from where it was drawn to where it now is. Plain ESM, like motion.js. Style with reorder.css.

import { ease, prefersReducedMotion } from "./motion.js";

/** POL-Motion's 180 ms for drag to reorder. tokens.css has no 180 ms duration: reorder.css names it --reorder-dur. */
export const REORDER_MS = 180;

/** The pointer travels this far (px) before a press becomes a drag, so a click on an item stays a click. */
const THRESHOLD = 3;
/** Presses on these never start a drag: they are the item's own controls. */
const INTERACTIVE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/**
 * Make the items of `list` reorderable by pointer drag and by ⌥↑ / ⌥↓ (⌥← / ⌥→ on a horizontal list).
 * @param {HTMLElement} list
 * @param {{
 *   onMove: (from: number, to: number) => void,
 *   items?: string | (() => HTMLElement[]),
 *   axis?: "y" | "x",
 *   announce?: (to: number, count: number, item: HTMLElement) => string,
 *   reducedMotion?: boolean | (() => boolean),
 * }} options
 * @returns {{ destroy(): void }}
 */
export function createReorder(list, options) {
  const { onMove } = options;
  const axis = options.axis ?? "y";
  const doc = list.ownerDocument;
  const win = /** @type {Window} */ (doc.defaultView);
  const announce = options.announce ?? ((to, count) => `Moved to position ${to + 1} of ${count}.`);
  // The view store's switch when the caller has one, else the media query (read once per window, motion.js).
  const reduced = () => {
    const r = options.reducedMotion;
    return typeof r === "function" ? r() : (r ?? prefersReducedMotion(win));
  };
  const raf = (/** @type {() => void} */ fn) => (typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame(fn) : win.setTimeout(fn, 16));

  /** @returns {HTMLElement[]} */
  const items = () => {
    const pick = options.items;
    if (typeof pick === "function") return pick();
    if (typeof pick === "string") return /** @type {HTMLElement[]} */ (Array.from(list.querySelectorAll(pick)));
    return /** @type {HTMLElement[]} */ (Array.from(list.children));
  };
  /**
   * The duration from reorder.css's --reorder-dur when it is loaded, else POL-Motion's 180 ms. Reduced motion is decided
   * here only (`reducedMotion`, else the OS setting), so a caller's `reducedMotion: false` wins over the OS (#375).
   */
  const duration = () => {
    if (reduced()) return 0;
    const raw = win.getComputedStyle?.(list).getPropertyValue("--reorder-dur").trim();
    const m = raw ? /^(\d+(?:\.\d+)?)(ms|s)$/.exec(raw) : null;
    return m ? Number(m[1]) * (m[2] === "s" ? 1000 : 1) : REORDER_MS;
  };
  const start = (/** @type {DOMRectReadOnly} */ r) => (axis === "y" ? r.top : r.left);
  const size = (/** @type {DOMRectReadOnly} */ r) => (axis === "y" ? r.height : r.width);
  const shift = (/** @type {number} */ px) => (px ? (axis === "y" ? `translate(0px, ${px}px)` : `translate(${px}px, 0px)`) : "");

  /** @type {WeakMap<HTMLElement, Animation>} */
  const running = new WeakMap();
  /** Slide `el` to `to` px off its slot over the reorder duration, from where it is drawn now (`from`). */
  function slide(/** @type {HTMLElement} */ el, /** @type {number} */ from, /** @type {number} */ to, ms = duration()) {
    running.get(el)?.cancel();
    running.delete(el);
    el.style.transform = shift(to);
    if (!ms || from === to || typeof el.animate !== "function") return null;
    const a = el.animate([{ transform: shift(from) || "none" }, { transform: shift(to) || "none" }], { duration: ms, easing: ease.out });
    running.set(el, a);
    a.onfinish = () => running.get(el) === a && running.delete(el);
    return a;
  }

  // The polite live region that says where a keyboard move put the item. Outside the list, so it is never an item.
  const live = doc.createElement("div");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("data-reorder-live", "");
  Object.assign(live.style, { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" });
  doc.body.append(live);
  const say = (/** @type {string} */ text) => {
    live.textContent = "";
    raf(() => (live.textContent = text));
  };

  /**
   * After `onMove`, FLIP every item from where it was drawn (`before`) into where it now is, on the next frame so
   * the caller's re-render (sync DOM moves, or React's commit) has landed first.
   * @param {Map<HTMLElement, number>} before
   * @param {HTMLElement} moved
   * @param {() => void} [done]
   */
  function settle(before, moved, done) {
    raf(() => {
      // A new drag lifted before this frame: it owns every item's transform now (lift() cleared the old state).
      if (drag?.lifted) return;
      const ms = duration();
      let last = /** @type {Animation | null} */ (null);
      for (const el of before.keys()) {
        running.get(el)?.cancel();
        running.delete(el);
        el.style.transform = "";
        el.style.transition = "";
      }
      for (const [el, was] of before) {
        if (!el.isConnected) continue;
        const a = slide(el, was - start(el.getBoundingClientRect()), 0, ms);
        if (el === moved) last = a;
      }
      if (last?.finished) last.finished.then(done, done);
      else done?.();
    });
  }

  /** @type {null | { el: HTMLElement, id: number, from: number, to: number, at: number, lifted: boolean, all: HTMLElement[], slots: DOMRectReadOnly[], space: number, offsets: number[] }} */
  let drag = null;

  function onDown(/** @type {PointerEvent} */ e) {
    const target = /** @type {Element | null} */ (e.target);
    if (drag || e.button !== 0 || typeof target?.closest !== "function" || target.closest(INTERACTIVE)) return;
    const all = items();
    const el = all.find((it) => it.contains(target));
    if (!el) return;
    drag = {
      el,
      id: e.pointerId,
      from: all.indexOf(el),
      to: all.indexOf(el),
      at: axis === "y" ? e.clientY : e.clientX,
      lifted: false,
      all,
      slots: [],
      space: 0,
      offsets: [],
    };
    win.addEventListener("pointermove", onMovePointer, true);
    win.addEventListener("pointerup", onUp, true);
    win.addEventListener("pointercancel", onCancel, true);
    win.addEventListener("keydown", onEsc, true);
  }

  function lift() {
    const d = /** @type {NonNullable<typeof drag>} */ (drag);
    // A drop or Esc may still be settling: drop its lift so only this item is lifted.
    for (const it of d.all) it.removeAttribute("data-lifted");
    for (const it of d.all) {
      running.get(it)?.cancel();
      running.delete(it);
      it.style.transform = "";
    }
    d.slots = d.all.map((it) => it.getBoundingClientRect());
    d.offsets = d.all.map(() => 0);
    const mine = d.slots[d.from];
    const next = d.slots[d.from + 1];
    const prev = d.slots[d.from - 1];
    // Neighbours make room by the lifted item's own size plus the list's gap, so the drop gap matches the item.
    const gap = next ? start(next) - (start(mine) + size(mine)) : prev ? start(mine) - (start(prev) + size(prev)) : 0;
    d.space = size(mine) + Math.max(0, gap);
    d.lifted = true;
    d.el.setAttribute("data-lifted", "");
    d.el.style.transition = "none";
    list.setAttribute("data-reordering", "");
    list.style.setProperty("--reorder-gap", `${d.space}px`);
    try {
      d.el.setPointerCapture?.(d.id);
    } catch {
      // The pointer is already gone; the window listeners still end the drag.
    }
  }

  function onMovePointer(/** @type {PointerEvent} */ e) {
    if (!drag || e.pointerId !== drag.id) return;
    const delta = (axis === "y" ? e.clientY : e.clientX) - drag.at;
    if (!drag.lifted) {
      if (Math.abs(delta) < THRESHOLD) return;
      lift();
    }
    e.preventDefault();
    const d = drag;
    // No lag: the item is wherever the pointer is, written straight to the style this event, no transition.
    d.el.style.transform = shift(delta);
    const centre = start(d.slots[d.from]) + size(d.slots[d.from]) / 2 + delta;
    let to = d.from;
    for (let i = d.from + 1; i < d.slots.length; i++) if (centre > start(d.slots[i]) + size(d.slots[i]) / 2) to = i;
    for (let i = d.from - 1; i >= 0; i--) if (centre < start(d.slots[i]) + size(d.slots[i]) / 2) to = i;
    if (to === d.to) return;
    d.to = to;
    const ms = duration();
    d.all.forEach((it, i) => {
      if (i === d.from) return;
      const want = d.from < i && i <= to ? -d.space : to <= i && i < d.from ? d.space : 0;
      if (want === d.offsets[i]) return;
      // Mid-flight, start from where it is drawn (the rect includes the running animation's transform).
      const from = running.has(it) ? start(it.getBoundingClientRect()) - start(d.slots[i]) : d.offsets[i];
      d.offsets[i] = want;
      slide(it, from, want, ms);
    });
  }

  /**
   * @param {boolean} commit drop (true) or put it back (false)
   * @param {boolean} [released] the pointer is up already (pointerup, pointercancel); false for Esc and destroy, where
   *   the button is still down and its release is still to come
   */
  function end(/** @type {boolean} */ commit, released = false) {
    const d = /** @type {NonNullable<typeof drag>} */ (drag);
    drag = null;
    win.removeEventListener("pointermove", onMovePointer, true);
    win.removeEventListener("pointerup", onUp, true);
    win.removeEventListener("pointercancel", onCancel, true);
    win.removeEventListener("keydown", onEsc, true);
    if (!d.lifted) return;
    try {
      d.el.releasePointerCapture?.(d.id);
    } catch {
      // Already released.
    }
    // The drag ends in a click on the item: swallow that one, it was not a click. The browser fires it right after the
    // pointerup, so the guard stays armed until one task after the release. After Esc the button is still down: wait
    // for its release (#375: a 0 ms guard from the Esc let the later release click the row).
    const swallow = (/** @type {Event} */ e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    win.addEventListener("click", swallow, { capture: true, once: true });
    const disarm = () => win.setTimeout(() => win.removeEventListener("click", swallow, true), 0);
    if (released) disarm();
    else {
      const id = d.id;
      const release = (/** @type {PointerEvent} */ e) => {
        if (e.pointerId !== id) return;
        win.removeEventListener("pointerup", release, true);
        win.removeEventListener("pointercancel", release, true);
        disarm();
      };
      win.addEventListener("pointerup", release, true);
      win.addEventListener("pointercancel", release, true);
    }
    const before = new Map(d.all.map((it) => [it, start(it.getBoundingClientRect())]));
    const moved = commit && d.to !== d.from;
    if (moved) {
      onMove(d.from, d.to);
      say(announce(d.to, d.all.length, d.el));
    }
    settle(before, d.el, () => {
      // Lifting again cancels this settle (its `finished` rejects): leave the new lift's attributes alone.
      if (drag?.lifted) return;
      d.el.removeAttribute("data-lifted");
      list.removeAttribute("data-reordering");
      list.style.removeProperty("--reorder-gap");
    });
  }
  const onUp = (/** @type {PointerEvent} */ e) => drag && e.pointerId === drag.id && end(true, true);
  const onCancel = (/** @type {PointerEvent} */ e) => drag && e.pointerId === drag.id && end(false, true);
  function onEsc(/** @type {KeyboardEvent} */ e) {
    if (e.key !== "Escape" || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    end(false);
  }

  function onKey(/** @type {KeyboardEvent} */ e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || drag) return;
    const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step || (axis === "y") !== (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
    const all = items();
    const from = all.indexOf(/** @type {HTMLElement} */ (e.target));
    const to = from + step;
    if (from < 0 || to < 0 || to >= all.length) return;
    e.preventDefault();
    const el = all[from];
    const before = new Map(all.map((it) => [it, start(it.getBoundingClientRect())]));
    onMove(from, to);
    say(announce(to, all.length, el));
    // Moving a node in the DOM can blur it: keep the focus on the item that moved.
    raf(() => el.isConnected && doc.activeElement !== el && el.focus({ preventScroll: true }));
    settle(before, el);
  }

  list.addEventListener("pointerdown", onDown);
  list.addEventListener("keydown", onKey);
  // The axis, so reorder.css can leave the browser only the cross-axis pan (touch-action) and keep the drag axis.
  list.setAttribute("data-reorder", axis);
  return {
    destroy() {
      if (drag) end(false);
      list.removeEventListener("pointerdown", onDown);
      list.removeEventListener("keydown", onKey);
      list.removeAttribute("data-reorder");
      live.remove();
    },
  };
}
