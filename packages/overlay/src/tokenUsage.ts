/**
 * Tokens tab "Where used" (#356): which elements on the page resolve to a design token.
 *
 * The token is resolved in the page itself (its custom property on `<html>`, so a
 * forced theme counts), turned into a computed value per CSS property with a hidden
 * probe element, then compared with every stamped element's computed style. Inherited
 * properties (color, font-*) only count where they change, so a page's text color
 * outlines the element that sets it, not every span below it.
 */

/** Properties a child inherits from its parent by default. */
const INHERITED = new Set(["color", "fill", "stroke", "font-size", "font-family", "font-weight", "line-height", "letter-spacing"]);

/** Computed values that mean "nothing set": never a match (a `0` token would match everything). */
const EMPTY = new Set(["", "0px", "0", "normal", "none", "auto", "rgba(0, 0, 0, 0)", "transparent", "initial", "inherit", "unset"]);

/**
 * Border and outline colours default to `currentColor`, so an element that only sets
 * `color` would also "use" the token as its border/outline colour. Those count only
 * where the border side / outline is actually drawn (a style other than none/hidden
 * and a non-zero width).
 */
function drawn(s: StyleLike, prop: string): boolean {
  const m = /^(border-(?:top|right|bottom|left)|outline)-color$/.exec(prop);
  if (!m) return true;
  const style = normalizeValue(s.getPropertyValue(`${m[1]}-style`));
  const width = normalizeValue(s.getPropertyValue(`${m[1]}-width`));
  if (style === "none" || style === "hidden") return false;
  return !(width === "0px" || width === "0");
}

export interface StyleLike {
  getPropertyValue(prop: string): string;
}

/** Compare computed values loosely: whitespace collapsed, lower case, quotes dropped (`"Geist"` = `Geist`). */
export function normalizeValue(v: string): string {
  return v.trim().replace(/["']/g, "").replace(/\s*,\s*/g, ", ").replace(/\s+/g, " ").toLowerCase();
}

/** True when a computed value is a real value worth matching. */
export function meaningful(v: string): boolean {
  return !EMPTY.has(normalizeValue(v));
}

/**
 * The computed value of the token for each property, e.g. `{ "background-color": "rgb(43, 89, 255)" }`.
 * Properties the token's value isn't valid for (or that resolve to nothing) are left out.
 */
export function resolveTokenTargets(
  doc: Document,
  win: Window,
  name: string,
  fallback: string | undefined,
  properties: readonly string[],
  probeAttribute: string,
): Record<string, string> {
  let raw = "";
  if (name.startsWith("--") && doc.documentElement) {
    try {
      raw = win.getComputedStyle(doc.documentElement).getPropertyValue(name).trim();
    } catch {
      raw = "";
    }
  }
  const literal = raw || (fallback ?? "").trim();
  const out: Record<string, string> = {};
  if (!literal || !doc.body) return out;
  const probe = doc.createElement("div");
  probe.setAttribute(probeAttribute, "token-probe");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;left:-9999px;top:0;border-style:solid;";
  doc.body.appendChild(probe);
  try {
    for (const prop of properties) {
      probe.style.setProperty(prop, literal);
      if (!probe.style.getPropertyValue(prop)) continue; // not a valid value for this property
      let v = "";
      try {
        v = win.getComputedStyle(probe).getPropertyValue(prop);
      } catch {
        v = "";
      }
      probe.style.removeProperty(prop);
      if (meaningful(v)) out[prop] = normalizeValue(v);
    }
  } finally {
    probe.remove();
  }
  return out;
}

export interface TokenMatch {
  el: Element;
  /** The properties whose computed value is the token's. */
  properties: string[];
}

/**
 * Every element of `els` (document order) whose computed style equals a target in at
 * least one property. An inherited property only counts when the nearest candidate
 * ancestor doesn't have the same value (it was set here, not inherited).
 */
export function matchTokenUsage(
  els: readonly Element[],
  read: (el: Element) => StyleLike | null,
  targets: Readonly<Record<string, string>>,
): TokenMatch[] {
  const props = Object.keys(targets);
  if (!props.length) return [];
  const candidates = new Set(els);
  const cache = new Map<Element, StyleLike | null>();
  const style = (el: Element) => {
    if (!cache.has(el)) {
      let s: StyleLike | null;
      try {
        s = read(el);
      } catch {
        s = null;
      }
      cache.set(el, s);
    }
    return cache.get(el)!;
  };
  const candidateParent = (el: Element): Element | null => {
    for (let p = el.parentElement; p; p = p.parentElement) if (candidates.has(p)) return p;
    return null;
  };
  const out: TokenMatch[] = [];
  for (const el of els) {
    const s = style(el);
    if (!s) continue;
    const hit: string[] = [];
    for (const prop of props) {
      const target = targets[prop]!;
      if (normalizeValue(s.getPropertyValue(prop)) !== target) continue;
      if (!drawn(s, prop)) continue;
      if (INHERITED.has(prop)) {
        const parent = candidateParent(el);
        const ps = parent ? style(parent) : null;
        if (ps && normalizeValue(ps.getPropertyValue(prop)) === target) continue;
      }
      hit.push(prop);
    }
    if (hit.length) out.push({ el, properties: hit });
  }
  return out;
}
