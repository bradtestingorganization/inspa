/** Reading computed styles, the box model and the spacing scale; inspector preview CSS (#189). */
import { PREVIEW_ATTRIBUTE } from "./constants.js";
import { type BoxModel, SIDES, type Sides, type SpacingToken, spacingScale } from "./design.js";
import { FORCED_STATES, INSPECTED_PROPERTIES, THEME_ATTRIBUTES, type StyleChange } from "./protocol.js";
import { rulesOf, splitSelectors, statePreviewSelector, type RuleLike, type SheetLike } from "./states.js";
import { usesColorScheme } from "./theme.js";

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

/** What the Design panel edits besides `STYLE_PROPERTIES`; read when it asks, not with every selection. */
const PANEL_PROPERTIES = [
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "aspect-ratio",
  "overflow",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "background-image",
  "object-fit",
  "object-position",
  "font-style",
  "rotate",
] as const;

export function readPanelStyles(el: Element, win: Window = window): Record<string, string> {
  const cs = win.getComputedStyle(el);
  const out: Record<string, string> = { "text-decoration": cs.getPropertyValue("text-decoration-line").trim() || "none" };
  for (const prop of PANEL_PROPERTIES) out[prop] = cs.getPropertyValue(prop).trim();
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
 * CSS Fill needs and whether the element already fills; for a `content-box` element, the padding and borders its CSS
 * size leaves out (`edges-width`, `edges-height`). Empty without a parent.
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
  // What a `width` in the CSS leaves out of the box on the page: its padding and borders, unless it counts them.
  const own = win.getComputedStyle(el);
  if (own.getPropertyValue("box-sizing").trim() === "content-box") {
    const sum = (...props: string[]) => Math.round(props.reduce((n, p) => n + num(own.getPropertyValue(p)), 0) * 100) / 100;
    out["edges-width"] = `${sum("padding-left", "padding-right", "border-left-width", "border-right-width")}px`;
    out["edges-height"] = `${sum("padding-top", "padding-bottom", "border-top-width", "border-bottom-width")}px`;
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

/** What the browser gives in px, whatever the CSS says: sizes (their authored value tells Hug from Fixed, #1133) and their limits, offsets, columns. */
const AUTHORED_SIZE_PROPS = [
  "width",
  "height",
  "flex-basis",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "top",
  "right",
  "bottom",
  "left",
  "grid-template-columns",
] as const;

/**
 * What the app's CSS says for `width` / `height` / `flex-basis` and the offsets on `el` (#1133),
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

/** `(min-width: …)`, `(max-width: …)` or a range `(width >= …)` in a media query: a size breakpoint. */
const WIDTH_MEDIA = /\(\s*(?:(?:min|max)-)?width\s*[:<>=]|[<>=]\s*width\s*\)/i;
/** A theme scope in a selector: `.dark` / `.light`, or a theme attribute (`[data-theme=dark]`, …). */
const THEME_SCOPE = new RegExp(
  `\\.(?:dark|light)(?![\\w-])|\\[\\s*(?:${THEME_ATTRIBUTES.join("|")})(?:\\s*[~|^$*]?=\\s*(?:"[^"]*"|'[^']*'|[^\\s\\]]+))?\\s*(?:[is]\\s*)?\\]`,
  "gi",
);
/** Tailwind size variants: `sm:` … `2xl:`, `max-md:`, `min-[900px]:`, `max-[…]:`. */
const TW_SIZE_VARIANT = /^(?:sm|md|lg|xl|2xl|max-(?:sm|md|lg|xl|2xl)|min-\[[^\]]+\]|max-\[[^\]]+\])$/;

/** The variants of a Tailwind class (`md:hover:px-4` → `md`, `hover`), split on `:` outside brackets. */
function classVariants(cls: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of cls) {
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    if (ch === ":" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  return parts; // the last part (the utility itself) is never pushed
}

/** Where a selector's subject (its last compound) starts: after the last combinator outside `()`, `[]` and quotes. */
function subjectStart(selector: string): number {
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const sel = selector.trimEnd();
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (/\s/.test(ch) || ch === ">" || ch === "+" || ch === "~")) start = i + 1;
  }
  return start;
}

/** Whether `el`'s own styles differ across sizes and themes (#1800), for the Inspector's scope chip. */
export interface StyleScope {
  size: boolean;
  theme: boolean;
}

/**
 * Whether the rules that style `el` differ across sizes or themes (#1800, master doc › V3-07: the scope
 * chip shows only when they matter). Walks every rule of the readable stylesheets, inside every `@media`,
 * matched or not:
 *  - `size`: a rule matching `el` sits in a width `@media` (min-/max-width or a width range), or `el` has
 *    a Tailwind size variant class (`md:px-4`, `max-lg:…`, `min-[900px]:…`);
 *  - `theme`: a rule matching `el` (with its theme scope set aside) is theme-scoped (`.dark .pill`,
 *    `[data-theme=dark] .pill`) or sits in `@media (prefers-color-scheme)`, or `el` has a `dark:` class.
 * A token that swaps per theme (`:root[data-theme=dark] { --x }`) is no difference: that rule styles the
 * root, not `el`, and `el`'s own rule names the same token in both themes.
 * Undefined when it can't be told: no stylesheets API, or no sheet could be read at all and no class says
 * so. Unreadable sheets beside readable ones are skipped (a font CDN's), as `readAuthoredSizes` does.
 */
export function readStyleScope(el: Element): StyleScope | undefined {
  const sheets = el.ownerDocument?.styleSheets;
  if (!sheets || typeof el.matches !== "function") return undefined;
  const out: StyleScope = { size: false, theme: false };
  for (const cls of Array.from(el.classList ?? [])) {
    for (const v of classVariants(cls)) {
      if (TW_SIZE_VARIANT.test(v)) out.size = true;
      else if (v === "dark") out.theme = true;
    }
  }
  let unreadable = false;
  let readableAny = false;
  const visit = (rules: readonly RuleLike[], inSize: boolean, inScheme: boolean) => {
    for (const r of rules) {
      if (out.size && out.theme) return;
      if (typeof r.selectorText === "string" && r.style) {
        for (const sel of splitSelectors(r.selectorText)) {
          // Only an ancestor's theme scope counts: `.dark .pill`, `:root[data-theme=dark] .pill`. It matches
          // the pill in either theme once that part matches anything. A bare `.dark { --x }` styles `.dark`.
          const cut = subjectStart(sel);
          const scope = sel.slice(0, cut);
          THEME_SCOPE.lastIndex = 0;
          const themed = THEME_SCOPE.test(scope);
          THEME_SCOPE.lastIndex = 0;
          const probe = themed ? scope.replace(THEME_SCOPE, ":where(*)") + sel.slice(cut) : sel;
          if (!matchesSafely(el, probe)) continue;
          if (inSize) out.size = true;
          if (inScheme || themed) out.theme = true;
        }
        continue;
      }
      if (r.styleSheet) {
        const imported = r.styleSheet as SheetLike;
        visit(readable(imported), inSize, inScheme);
        continue;
      }
      if (!r.cssRules) continue;
      const media = r.media?.mediaText ?? "";
      visit(rulesOf(r), inSize || WIDTH_MEDIA.test(media), inScheme || usesColorScheme(media));
    }
  };
  const readable = (sheet: SheetLike): RuleLike[] => {
    try {
      const rules = sheet.cssRules ? Array.from(sheet.cssRules) : [];
      readableAny = true;
      return rules;
    } catch {
      unreadable = true; // a cross-origin stylesheet (a font CDN's, usually): skipped, as readAuthoredSizes does
      return [];
    }
  };
  for (const sheet of Array.from(sheets)) visit(readable(sheet as unknown as SheetLike), false, false);
  if (unreadable && !readableAny && !out.size && !out.theme) return undefined;
  return out;
}
