/**
 * The element a pointer event is on (#1585, #1763), for every overlay tool that picks an element under
 * the pointer: hover and click (./client.ts), the eyedropper, insert, presence and the design-mode drag.
 *
 * It is the event's target, the element the browser hit, with one correction. Chromium's hit test
 * (the one behind an event's target and `elementFromPoint`) gives generated quote marks
 * (`content: open-quote` / `close-quote` in `::before` / `::after`, which every `<q>` has) to the
 * block that holds them, past any inline, inline-block, button or `display: contents` wrapper on the
 * way: pointing at the opening quote of `<div><span><q>deep</q></span></div>`, or of
 * `<div><button><q>deep</q></button></div>`, hits the `<div>`. Its list hit test,
 * `elementsFromPoint`, gets the same point right: the `<q>` comes first. Firefox gets both right.
 *
 * The correction: ask `elementsFromPoint` at the same point. When the first element it lists is
 * inside the hit (not the hit itself), is HTML, is not the overlay's, and draws quote marks, that
 * element is what the pointer is on. Otherwise the hit stands. So:
 * - the work is one more hit test of the browser's, whatever the page holds (#1763: no walk over
 *   the hit's children, which cost 19 ms over a block of 20,000 inline elements), and it is exact:
 *   the 300th `<q>` of a paragraph is found as surely as the first;
 * - `pointer-events: none` and hidden elements are not listed, so an icon inside a button stays the
 *   button, as the browser has it;
 * - a box the browser draws over the quote, such as a link's positioned `::after` that lies over its
 *   `<q>`, comes first in the list as the element it belongs to, which is the hit: the hit stands;
 * - every hit the browser gets right is listed first, so it picks what it picked before.
 */
import { OVERLAY_ATTRIBUTE } from "./constants.js";

const XHTML = "http://www.w3.org/1999/xhtml";
/** A computed `content` that draws a quote mark (`no-open-quote` draws nothing). */
const QUOTE_CONTENT = /(^|\s)(open|close)-quote(\s|$)/;

function drawsQuotes(el: Element): boolean {
  const view = el.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return false;
  return ["::before", "::after"].some((pseudo) => {
    try {
      return QUOTE_CONTENT.test(view.getComputedStyle(el, pseudo).content ?? "");
    } catch {
      return false;
    }
  });
}

/** The element at viewport point (`x`, `y`), given `hit`, the element the browser hit there. See the top of this file. */
export function pointedElement(hit: Element, x: number, y: number): Element {
  if (!Number.isFinite(x) || !Number.isFinite(y) || hit.namespaceURI !== XHTML || !hit.firstElementChild) return hit;
  const doc = hit.ownerDocument;
  if (!doc || typeof doc.elementsFromPoint !== "function") return hit;
  let top: Element | undefined;
  try {
    top = doc.elementsFromPoint(x, y)[0];
  } catch {
    return hit;
  }
  if (!top || top === hit || !hit.contains(top) || top.namespaceURI !== XHTML || top.closest(`[${OVERLAY_ATTRIBUTE}]`)) return hit;
  return drawsQuotes(top) ? top : hit;
}

/** `pointedElement` for any event target: a node that is not an element, or no point, passes through. */
export function pointedNode(target: EventTarget | null, x: number, y: number): EventTarget | null {
  if (!target || (target as Node).nodeType !== 1 || typeof x !== "number" || typeof y !== "number") return target;
  return pointedElement(target as Element, x, y);
}

/** The element a mouse or pointer event is on: its target, corrected by `pointedElement`. Other targets pass through. */
export function pointedTarget(e: Event): EventTarget | null {
  const me = e as MouseEvent;
  return pointedNode(e.target, me.clientX, me.clientY);
}
