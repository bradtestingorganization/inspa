/**
 * Page audit (#351): the raw style facts of every stamped element on the page,
 * read in the app by the overlay for `inspa:get-audit`. Which values are off
 * the design system (and the contrast maths) is decided by the UI
 * (`ui/src/pageAuditModel.ts`), which has the tokens.
 *
 * Inherited values (`color`, `font-size`) are only reported where they differ
 * from the parent's, so one hard-coded colour on a wrapper is one finding, not
 * one per descendant. `getComputedStyle` reports the used px for an `auto`
 * margin (`margin-top: auto` in a flex column, `margin: 0 auto`), so a margin
 * side is reported as `auto` when the Typed OM (`computedStyleMap`) says it is
 * (#1464). Where the Typed OM is missing, horizontal margins that are equal on
 * both sides are still treated as `auto`.
 * Identical elements from the same source location are reported once, with a
 * count (20 rows of one `<td>` are one entry with `count: 20`).
 */
import { backgroundLayers } from "./a11y.js";
import { AUDIT_PROPERTIES, type AuditElement, type AuditProperty } from "./protocol.js";

/** At most this many elements are read (very long pages are audited in part). */
export const MAX_AUDIT_ELEMENTS = 3000;

const OVERLAY_SELECTOR = "[data-inspa-overlay]";
const SRC = "data-inspa-src";
const COMPONENT = "data-inspa-component";
const USAGE = "data-inspa-usage";

const INHERITED: ReadonlySet<AuditProperty> = new Set(["color", "font-size"]);

const MARGINS = ["margin-top", "margin-right", "margin-bottom", "margin-left"] as const satisfies readonly AuditProperty[];

type TypedOmElement = Element & { computedStyleMap?: () => { get(prop: string): unknown } };

/** Report each non-zero margin side the Typed OM computes as `auto` as `auto` (no-op where the Typed OM is missing). */
function markAutoMargins(el: Element, values: Partial<Record<AuditProperty, string>>): void {
  const sides = MARGINS.filter((side) => {
    const v = values[side];
    return v !== undefined && v !== "0px";
  });
  const styleMap = (el as TypedOmElement).computedStyleMap;
  if (!sides.length || typeof styleMap !== "function") return;
  try {
    const map = styleMap.call(el);
    for (const side of sides) if (String(map.get(side)) === "auto") values[side] = "auto";
  } catch {
    // Typed OM unavailable for this element: keep the computed px.
  }
}

/** Has a non-whitespace text node of its own (so its text colour is actually painted). */
function hasOwnText(el: Element): boolean {
  for (const n of Array.from(el.childNodes)) if (n.nodeType === 3 && (n.textContent ?? "").trim()) return true;
  return false;
}

/** `display: none` (itself or an ancestor, memoised in `memo`), `hidden`, or `visibility: hidden`. */
export function hidden(el: Element, win: Window, memo: Map<Element, boolean>): boolean {
  const cs = win.getComputedStyle(el);
  if (cs.visibility === "hidden" || cs.visibility === "collapse") return true;
  return gone(el, win, memo);
}

function gone(el: Element, win: Window, memo: Map<Element, boolean>): boolean {
  const known = memo.get(el);
  if (known !== undefined) return known;
  const v = el.hasAttribute("hidden") || win.getComputedStyle(el).display === "none" || (!!el.parentElement && gone(el.parentElement, win, memo));
  memo.set(el, v);
  return v;
}

/** The audit facts of one element (no dedup, no count). */
export function readAuditFacts(el: Element, win: Window): Omit<AuditElement, "count"> {
  const cs = win.getComputedStyle(el);
  const parent = el.parentElement ? win.getComputedStyle(el.parentElement) : null;
  const values: Partial<Record<AuditProperty, string>> = {};
  for (const prop of AUDIT_PROPERTIES) {
    const v = cs.getPropertyValue(prop).trim();
    if (!v) continue;
    if (INHERITED.has(prop) && parent && parent.getPropertyValue(prop).trim() === v) continue;
    values[prop] = v;
  }
  markAutoMargins(el, values);
  const ml = values["margin-left"];
  if (ml && ml === values["margin-right"] && ml !== "0px") {
    values["margin-left"] = "auto";
    values["margin-right"] = "auto";
  }
  const src = el.getAttribute(SRC) ?? "";
  const usage = el.getAttribute(USAGE);
  const out: Omit<AuditElement, "count"> = {
    src,
    ...(usage ? { usage } : {}),
    component: el.getAttribute(COMPONENT) ?? "",
    tag: el.tagName.toLowerCase(),
    values,
  };
  if (hasOwnText(el)) {
    const { layers, image } = backgroundLayers(el, win);
    out.contrast = {
      color: cs.getPropertyValue("color").trim(),
      backgrounds: layers,
      ...(image ? { backgroundImage: true } : {}),
      fontSize: cs.getPropertyValue("font-size").trim(),
      fontWeight: cs.getPropertyValue("font-weight").trim(),
    };
  }
  return out;
}

/** Every rendered stamped element's audit facts, identical ones from one source location merged with a count. */
export function readAudit(doc: Document, win: Window, max = MAX_AUDIT_ELEMENTS): { elements: AuditElement[]; truncated: boolean } {
  const all = Array.from(doc.querySelectorAll(`[${SRC}]`)).filter((el) => !el.closest(OVERLAY_SELECTOR));
  const byKey = new Map<string, AuditElement>();
  const memo = new Map<Element, boolean>();
  let n = 0;
  for (const el of all) {
    if (n >= max) return { elements: [...byKey.values()], truncated: true };
    if (hidden(el, win, memo)) continue;
    n++;
    const facts = readAuditFacts(el, win);
    const key = JSON.stringify([facts.src, facts.values, facts.contrast ?? null]);
    const seen = byKey.get(key);
    if (seen) seen.count++;
    else byKey.set(key, { ...facts, count: 1 });
  }
  return { elements: [...byKey.values()], truncated: false };
}
