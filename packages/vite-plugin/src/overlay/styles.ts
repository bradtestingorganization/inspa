/** Reading computed styles, the box model and the spacing scale; inspector preview CSS (#189). */
import { PREVIEW_ATTRIBUTE } from "./constants.js";
import { type BoxModel, SIDES, type Sides, type SpacingToken, spacingScale } from "./design.js";
import { FORCED_STATES, INSPECTED_PROPERTIES, type StyleChange } from "./protocol.js";
import { rulesOf, statePreviewSelector, type RuleLike, type SheetLike } from "./states.js";

export const BOX_SIDES = ["top", "right", "bottom", "left"] as const;

/** `12px 12px 12px 12px` → `12px`, `8px 16px 8px 16px` → `8px 16px` (CSS shorthand collapse). */
export function collapseSides(v: string[]): string {
  const [t, r, b, l] = v;
  if (t === r && r === b && b === l) return t ?? "";
  if (t === b && r === l) return `${t} ${r}`;
  if (r === l) return `${t} ${r} ${b}`;
  return v.join(" ");
}

/**
 * Computed values of `INSPECTED_PROPERTIES` for an element (#189). Shorthands
 * the browser doesn't serialise (empty string) are rebuilt from their longhands.
 */
export function readComputedStyle(el: Element, win: Window = window): Record<string, string> {
  const cs = win.getComputedStyle(el);
  const get = (p: string) => cs.getPropertyValue(p).trim();
  const out: Record<string, string> = {};
  for (const prop of INSPECTED_PROPERTIES) {
    let v = get(prop);
    if (!v && (prop === "padding" || prop === "margin")) {
      const sides = BOX_SIDES.map((s) => get(`${prop}-${s}`));
      if (sides.every(Boolean)) v = collapseSides(sides);
    } else if (!v && prop === "border-radius") {
      const corners = ["top-left", "top-right", "bottom-right", "bottom-left"].map((c) => get(`border-${c}-radius`));
      if (corners.every(Boolean)) v = collapseSides(corners);
    } else if (!v && prop === "gap") {
      const rg = get("row-gap");
      const cg = get("column-gap");
      if (rg && cg) v = rg === cg ? rg : `${rg} ${cg}`;
    } else if (!v && prop === "border") {
      const w = get("border-top-width");
      const st = get("border-top-style");
      const c = get("border-top-color");
      if (w && st) v = [w, st, c].filter(Boolean).join(" ");
    }
    out[prop] = v;
  }
  Object.assign(out, readSizingContext(el, win), readGridContext(el, win));
  return out;
}

/** At most this many child boxes go into `child-boxes` (enough to see the first row). */
export const MAX_CHILD_BOXES = 48;

/**
 * Grid controls (#429): the parent's grid tracks (`parent-grid-template-columns` /
 * `-rows`, so a grid child's Span knows its limits), and the element's visible
 * children as `child-boxes` = `x,y,w,h;…` (rounded px), so Convert to grid can
 * count the columns the children already sit in.
 */
export function readGridContext(el: Element, win: Window = window): Record<string, string> {
  const out: Record<string, string> = {};
  const parent = el.parentElement;
  if (parent) {
    const ps = win.getComputedStyle(parent);
    if (/grid/.test(ps.getPropertyValue("display"))) {
      out["parent-grid-template-columns"] = ps.getPropertyValue("grid-template-columns").trim();
      out["parent-grid-template-rows"] = ps.getPropertyValue("grid-template-rows").trim();
    }
  }
  const boxes: string[] = [];
  for (const child of Array.from(el.children).slice(0, MAX_CHILD_BOXES)) {
    if (typeof child.getBoundingClientRect !== "function") continue;
    const r = child.getBoundingClientRect();
    boxes.push([r.left, r.top, r.width, r.height].map((n) => Math.round(n)).join(","));
  }
  out["child-count"] = String(el.children.length);
  out["child-boxes"] = boxes.join(";");
  return out;
}

/**
 * Hug / Fill / Fixed (#422): the parent's layout and content-box size, and the
 * element's outer (border box + margins) size, so the inspector can tell which
 * CSS Fill needs and whether the element already fills. Empty without a parent.
 */
export function readSizingContext(el: Element, win: Window = window): Record<string, string> {
  const parent = el.parentElement;
  if (!parent) return {};
  const ps = win.getComputedStyle(parent);
  const pget = (p: string) => ps.getPropertyValue(p).trim();
  const num = (v: string) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0);
  const out: Record<string, string> = {
    "parent-display": pget("display"),
    "parent-flex-direction": pget("flex-direction"),
    "parent-align-items": pget("align-items"),
  };
  const r = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
  if (r && (parent.clientWidth || parent.clientHeight)) {
    const cs = win.getComputedStyle(el);
    const get = (p: string) => num(cs.getPropertyValue(p));
    out["parent-width"] = `${parent.clientWidth - num(pget("padding-left")) - num(pget("padding-right"))}px`;
    out["parent-height"] = `${parent.clientHeight - num(pget("padding-top")) - num(pget("padding-bottom"))}px`;
    out["outer-width"] = `${Math.round((r.width + get("margin-left") + get("margin-right")) * 100) / 100}px`;
    out["outer-height"] = `${Math.round((r.height + get("margin-top") + get("margin-bottom")) * 100) / 100}px`;
  }
  const authored = readAuthoredSizes(el, win);
  if (authored) {
    for (const prop of AUTHORED_SIZE_PROPS) out[`authored-${prop}`] = authored[prop] ?? "";
  }
  return out;
}

/** `el.matches(selector)`, false for a selector this engine can't parse (nested `&…`, vendor pseudo). */
function matchesSafely(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

/** The size properties whose authored value tells Hug from Fixed (#1133). */
const AUTHORED_SIZE_PROPS = ["width", "height", "flex-basis"] as const;

/**
 * What the app's CSS says for `width` / `height` / `flex-basis` on `el` (#1133),
 * not the computed px box: "" when no rule or inline style sets it, so the
 * Inspector can show an `h1` with no height as Hug rather than Fixed.
 * Matching rules from readable stylesheets (inside `@media` only when it
 * matches) and the inline style; per property the last declaration wins,
 * `!important` over normal, inline over rules. Specificity isn't compared,
 * which is right for the usual one-class-per-rule component CSS (same as the
 * library harness). Undefined when the stylesheets can't be read at all.
 */
export function readAuthoredSizes(el: Element, win: Window = window): Partial<Record<(typeof AUTHORED_SIZE_PROPS)[number], string>> | undefined {
  const sheets = el.ownerDocument?.styleSheets;
  if (!sheets || typeof el.matches !== "function") return undefined;
  const won = new Map<string, { value: string; important: boolean }>();
  const take = (style: CSSStyleDeclaration | undefined) => {
    if (!style || typeof style.getPropertyValue !== "function") return;
    for (const prop of AUTHORED_SIZE_PROPS) {
      const value = style.getPropertyValue(prop).trim();
      if (!value) continue;
      const important = style.getPropertyPriority?.(prop) === "important";
      const cur = won.get(prop);
      if (!cur || !cur.important || important) won.set(prop, { value, important });
    }
  };
  const visit = (rules: readonly RuleLike[]) => {
    for (const r of rules) {
      if (typeof r.selectorText === "string" && r.style) {
        if (matchesSafely(el, r.selectorText)) take(r.style as unknown as CSSStyleDeclaration);
        continue;
      }
      if (!r.cssRules || r.styleSheet) continue;
      const media = r.media?.mediaText;
      if (media && (typeof win.matchMedia !== "function" || !win.matchMedia(media).matches)) continue;
      visit(rulesOf(r));
    }
  };
  for (const sheet of Array.from(sheets)) visit(rulesOf(sheet as unknown as SheetLike));
  take((el as HTMLElement).style);
  const out: Partial<Record<(typeof AUTHORED_SIZE_PROPS)[number], string>> = {};
  for (const [prop, d] of won) out[prop as (typeof AUTHORED_SIZE_PROPS)[number]] = d.value;
  return out;
}

/**
 * The CSS for one inspector preview: `[data-inspa-preview="id"] { prop: value !important; }`.
 * Only inspected properties are allowed, and values that could break out of the
 * declaration (`;`, braces, `<`, `!`) are dropped. The design check (#1376) passes its own
 * `properties` (the audited longhands), since its fixes are not always Inspector fields.
 */
export function previewCss(id: string, changes: readonly StyleChange[], properties: readonly string[] = INSPECTED_PROPERTIES): string {
  const allowed = new Set<string>(properties);
  const base = `[${PREVIEW_ATTRIBUTE}="${id}"]`;
  const blocks: string[] = [];
  // Resting-state changes first; a state's changes (#265) only apply in that state (real or forced).
  for (const state of [undefined, ...FORCED_STATES]) {
    const decls = changes
      .filter((c) => (c.state ?? undefined) === state)
      .filter((c) => allowed.has(c.prop) && typeof c.value === "string" && c.value.trim() && !/[;{}<>!\\]/.test(c.value))
      .map((c) => `${c.prop}: ${c.value.trim()} !important;`);
    if (decls.length) blocks.push(`${state ? statePreviewSelector(base, state) : base} { ${decls.join(" ")} }`);
  }
  return blocks.join("\n");
}

export function px(v: string | null | undefined): number {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : 0;
}

export function sidesOf(cs: CSSStyleDeclaration, kind: "padding" | "margin"): Sides {
  const out = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const side of SIDES) out[side] = px(cs.getPropertyValue(`${kind}-${side}`));
  return out;
}

/** Border box + padding + margin of `el`, for placing the design handles. */
export function boxModel(el: Element, win: Window): BoxModel {
  const r = el.getBoundingClientRect();
  const cs = win.getComputedStyle(el);
  return { left: r.left, top: r.top, width: r.width, height: r.height, padding: sidesOf(cs, "padding"), margin: sidesOf(cs, "margin") };
}

/**
 * The app's spacing scale: every `--space-*` custom property declared in its
 * stylesheets, resolved on the root element when possible.
 */
export function readSpacingScale(win: Window): SpacingToken[] {
  const doc = win.document;
  const raw = new Map<string, string>();
  const collect = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      const style = (rule as CSSStyleRule).style;
      if (style) {
        for (let i = 0; i < style.length; i++) {
          const name = style[i]!;
          if (name.startsWith("--space-") && !raw.has(name)) raw.set(name, style.getPropertyValue(name));
        }
      }
      const nested = (rule as CSSGroupingRule).cssRules;
      if (nested) collect(nested);
    }
  };
  for (const sheet of Array.from(doc.styleSheets ?? [])) {
    try {
      collect(sheet.cssRules);
    } catch {
      // Cross-origin stylesheet: its rules can't be read.
    }
  }
  const root = doc.documentElement ? win.getComputedStyle(doc.documentElement) : null;
  const entries: [string, string][] = [...raw].map(([name, value]) => [name, root?.getPropertyValue(name).trim() || value.trim()]);
  return spacingScale(entries, px(root?.fontSize) || 16);
}
