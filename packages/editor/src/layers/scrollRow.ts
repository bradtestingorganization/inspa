/**
 * V3-06 MO-LS-8: when the canvas selection changes, the Layers tree scrolls the selected row into view with a smooth
 * scroll. Only the tree's own scroller moves: `scrollIntoView` also scrolls every overflow box around the row.
 */

/**
 * The scroller's new `scrollTop` that brings `row` (its top in the scroller's content, and its height) into a view
 * `height` tall scrolled to `scrollTop`, moving as little as it can; `null` when the row is already in view.
 */
export function nearestScrollTop(view: { scrollTop: number; height: number }, row: { top: number; height: number }): number | null {
  const top = view.scrollTop;
  const bottom = top + view.height;
  if (row.top >= top && row.top + row.height <= bottom) return null;
  if (row.top < top || row.height > view.height) return Math.max(0, row.top);
  return Math.max(0, row.top + row.height - view.height);
}

/** The closest ancestor of `el`, below `stop`, that scrolls vertically. */
function scrollerOf(el: HTMLElement, stop: Element | null): HTMLElement | null {
  for (let p = el.parentElement; p && p !== stop; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** Scrolls `row` into view inside its own list's scroller (smooth unless `reduced`); nothing outside it moves. */
export function revealRow(row: HTMLElement, stop: Element | null, reduced: boolean): void {
  const scroller = scrollerOf(row, stop);
  if (!scroller) return;
  const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  const next = nearestScrollTop({ scrollTop: scroller.scrollTop, height: scroller.clientHeight }, { top, height: row.offsetHeight });
  if (next === null) return;
  if (typeof scroller.scrollTo === "function") scroller.scrollTo({ top: next, behavior: reduced ? "auto" : "smooth" });
  else scroller.scrollTop = next;
}
