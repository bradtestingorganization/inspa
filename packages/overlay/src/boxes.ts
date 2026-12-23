/**
 * Draw on the page (#734): the visible stamped elements and their viewport rects, so the UI
 * can tell which element each drawn mark is on. Pure DOM reading, so it is unit tested directly.
 */
import type { MarkBox } from "./protocol.js";

/** At most this many boxes are sent (document order); the rest is cut and `truncated` set. */
export const MAX_MARK_BOXES = 3000;

const OVERLAY_ATTRIBUTE = "data-inspa-overlay";

/**
 * Every stamped element that is at least partly inside the viewport and has a size, with its rect, in document order:
 * the elements `inspa:boxes` lists, so an editor's `nth` (OV-8's `inspa:reorder-room`) counts the same ones.
 */
export function* visibleStamped(doc: Document): Generator<{ el: Element; r: DOMRect; copy: number }> {
  const copies = new Map<string, number>();
  const win = doc.defaultView;
  const vw = win?.innerWidth ?? 0;
  const vh = win?.innerHeight ?? 0;
  for (const el of Array.from(doc.querySelectorAll("[data-inspa-src]"))) {
    if (el.closest(`[${OVERLAY_ATTRIBUTE}]`)) continue;
    const src = el.getAttribute("data-inspa-src") ?? "";
    const copy = copies.get(src) ?? 0;
    copies.set(src, copy + 1);
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (vw && vh && (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh)) continue;
    yield { el, r, copy };
  }
}

/** Every stamped element that is at least partly inside the viewport and has a size. */
export function collectMarkBoxes(doc: Document, max = MAX_MARK_BOXES): { boxes: MarkBox[]; truncated: boolean } {
  const boxes: MarkBox[] = [];
  let truncated = false;
  for (const { el, r, copy } of visibleStamped(doc)) {
    if (boxes.length >= max) {
      truncated = true;
      break;
    }
    const component = el.getAttribute("data-inspa-component");
    const usage = el.getAttribute("data-inspa-usage");
    boxes.push({
      src: el.getAttribute("data-inspa-src") ?? "",
      tag: el.tagName.toLowerCase(),
      ...(component ? { component } : {}),
      ...(usage ? { usage } : {}),
      ...(copy ? { copy } : {}),
      x: Math.round(r.left * 100) / 100,
      y: Math.round(r.top * 100) / 100,
      width: Math.round(r.width * 100) / 100,
      height: Math.round(r.height * 100) / 100,
    });
  }
  return { boxes, truncated };
}
