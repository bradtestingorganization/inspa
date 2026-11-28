/**
 * Select matching (#445): every element on the page that matches one, for one batch edit.
 *
 * Two scopes, widest last:
 * - `line` (the default): the same stamped source location (`data-inspa-src`, file:line:col)
 *   AND the same call site (`data-inspa-usage`, or none). E.g. every row a `.map` renders,
 *   or every `<Button>` rendered by one call site.
 * - `component`: the same source location from ANY call site: every instance of the component
 *   (`<StatusPill>` from any page or call site). For an element that is not a component
 *   instance (no `data-inspa-usage`) this is the same set as `line`.
 *
 * Only elements of `doc` itself: nothing across iframes or other canvas screens. An element
 * is included whenever it is rendered (in the DOM), even if it is hidden or scrolled off
 * screen; the overlay's own elements never are. Pure (DOM reads only), unit-tested on jsdom.
 */

export type MatchScope = "line" | "component";

const SRC = "data-inspa-src";
const USAGE = "data-inspa-usage";
const OVERLAY = "data-inspa-overlay";

/** Every element matching `el` in its document, in page order (`el` itself included). Empty when `el` isn't stamped. */
export function findMatching(el: Element, scope: MatchScope = "line"): Element[] {
  const src = el.getAttribute(SRC);
  if (!src) return [];
  const usage = el.getAttribute(USAGE) ?? "";
  const doc = el.ownerDocument;
  const out: Element[] = [];
  for (const e of doc.querySelectorAll(`[${SRC}]`)) {
    if (e.getAttribute(SRC) !== src) continue;
    if (scope === "line" && (e.getAttribute(USAGE) ?? "") !== usage) continue;
    if (e.closest(`[${OVERLAY}]`)) continue;
    out.push(e);
  }
  return out;
}

/** The scope a parsed message asks for: `component` only when said so, else `line`. */
export function parseMatchScope(v: unknown): MatchScope {
  return v === "component" ? "component" : "line";
}
