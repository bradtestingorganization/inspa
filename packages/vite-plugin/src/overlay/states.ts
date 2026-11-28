/**
 * Forcing interaction states in the canvas (#265), without touching app source.
 *
 * Every stylesheet rule whose selector uses the state's pseudo-class is copied
 * with that pseudo-class rewritten to an attribute selector the overlay sets on
 * the selection: `.btn--primary:hover` → `.btn--primary[data-inspa-force~="hover"]`.
 * An attribute selector has the same specificity as a pseudo-class, and the
 * copies come after the app's own styles, so the forced element renders exactly
 * as if it were hovered (focused, pressed, disabled).
 *
 * The rewrite covers every compound of the selector, so a rule where the
 * selection is the *ancestor* (`.card:hover .title` with `.card` selected) is
 * forced too (#368). ARIA/form states (#368) work the same way: `:checked` /
 * `[aria-checked="true"]`, `:invalid` / `[aria-invalid="true"]`,
 * `[aria-expanded="true"]` and `[aria-selected="true"]` become the attribute,
 * so the app's own `checked`/`aria-*` state is never touched.
 *
 * Pure apart from reading `CSSRule`s and matching elements: no overlay state.
 * client.ts wires it up.
 */
import { ARIA_STATES, FORCE_ATTRIBUTE, supportsState, type AriaState, type ForcedState, type StateRule } from "./protocol.js";

/** The attribute selector that stands in for `state`. */
export function forcedAttr(state: ForcedState): string {
  return `[${FORCE_ATTRIBUTE}~="${state}"]`;
}

/** `[aria-x="true"]` as browsers serialize it (`selectorText` normalizes `[aria-x=true]` to quotes). */
const ariaTrue = (name: string) => `\\[${name}=(?:"true"|'true'|true)\\]`;

/**
 * The selectors each state stands in for. Focus-visible also forces plain
 * `:focus` (a keyboard focus matches both), never `:focus-within`.
 */
const PSEUDO: Record<ForcedState, RegExp> = {
  hover: /:hover(?![\w-])/g,
  "focus-visible": /:focus(?:-visible)?(?![\w-])/g,
  active: /:active(?![\w-])/g,
  disabled: /:disabled(?![\w-])/g,
  checked: new RegExp(`:checked(?![\\w-])|${ariaTrue("aria-checked")}`, "g"),
  invalid: new RegExp(`:(?:user-)?invalid(?![\\w-])|${ariaTrue("aria-invalid")}`, "g"),
  expanded: new RegExp(ariaTrue("aria-expanded"), "g"),
  selected: new RegExp(ariaTrue("aria-selected"), "g"),
};

/** The opposite selectors a forced state switches off in its copies: `:enabled` when disabled, `:valid` when invalid. */
const OPPOSITE: Partial<Record<ForcedState, RegExp>> = {
  disabled: /:enabled(?![\w-])/g,
  invalid: /:(?:user-)?valid(?![\w-])/g,
};

/** Split a selector list on its top-level commas (`:is(a, b), c` → [`:is(a, b)`, `c`]). */
export function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (const ch of list) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** One selector of a list that uses the state, before and after rewriting. */
export interface ForcedPart {
  original: string;
  forced: string;
}

/**
 * The parts of a selector list that use `state`'s pseudo-class, rewritten to the
 * forced attribute. Empty when no part uses it. For `disabled`, `:enabled`
 * becomes `:not([…~="disabled"])` too, so enabled-only styles switch off (and
 * `:valid` for `invalid`).
 */
export function forceParts(selector: string, state: ForcedState): ForcedPart[] {
  const attr = forcedAttr(state);
  const re = PSEUDO[state];
  const out: ForcedPart[] = [];
  for (const part of splitSelectors(selector)) {
    re.lastIndex = 0;
    if (!re.test(part)) continue;
    re.lastIndex = 0;
    let forced = part.replace(re, attr);
    const opposite = OPPOSITE[state];
    if (opposite) forced = forced.replace(opposite, `:not(${attr})`);
    out.push({ original: part, forced });
  }
  return out;
}

/** `.a:hover, .b` → `.a[data-inspa-force~="hover"]`, or null when the selector doesn't use the state. */
export function forceSelector(selector: string, state: ForcedState): string | null {
  const parts = forceParts(selector, state);
  return parts.length ? parts.map((p) => p.forced).join(", ") : null;
}

/** A rule the forced stylesheet copied, so the overlay can tell which ones style the selection. */
export interface ForcedRule extends ForcedPart {
  /** Root-relative file of the rule's stylesheet, if known. */
  file?: string;
}

/** What `forcedCss` returns: the CSS for the overlay's `<style>`, and every copied rule. */
export interface ForcedSheet {
  css: string;
  rules: ForcedRule[];
}

export type RuleLike = {
  type?: number;
  selectorText?: string;
  style?: { cssText: string };
  cssRules?: ArrayLike<RuleLike>;
  conditionText?: string;
  media?: { mediaText: string };
  styleSheet?: unknown;
  cssText?: string;
  constructor?: { name?: string };
};

export type SheetLike = { cssRules?: ArrayLike<RuleLike>; ownerNode?: unknown; href?: string | null };

/** Root-relative path of a dev stylesheet: Vite marks its `<style>` with the absolute `data-vite-dev-id`. */
export function sheetFile(sheet: SheetLike, root?: string): string | undefined {
  const owner = sheet.ownerNode as { getAttribute?: (n: string) => string | null } | null | undefined;
  const id = owner?.getAttribute?.("data-vite-dev-id")?.split("?")[0];
  if (!id) return undefined;
  const norm = id.replace(/\\/g, "/");
  if (!root) return undefined;
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  return norm.startsWith(base) ? norm.slice(base.length) : undefined;
}

/** A sheet's (or grouping rule's) rules; empty when they can't be read. */
export function rulesOf(x: { cssRules?: ArrayLike<RuleLike> }): RuleLike[] {
  try {
    return x.cssRules ? Array.from(x.cssRules) : [];
  } catch {
    return []; // a cross-origin stylesheet: its rules can't be read
  }
}

/**
 * Visit every rule in `rules`, depth first, with the grouping rules (`@media`,
 * `@supports`, …) it sits in, outermost first. Shared by the states preview
 * and the theme preview (#289), which both rewrite the app's rules overlay-side.
 */
export function eachRule(rules: readonly RuleLike[], visit: (rule: RuleLike, groups: readonly RuleLike[]) => void, groups: readonly RuleLike[] = []): void {
  for (const r of rules) {
    visit(r, groups);
    if (r.cssRules && !r.styleSheet) eachRule(rulesOf(r), visit, [...groups, r]);
  }
}

function walk(rules: RuleLike[], state: ForcedState, file: string | undefined, found: ForcedRule[]): string[] {
  const out: string[] = [];
  for (const r of rules) {
    if (typeof r.selectorText === "string" && r.style) {
      const parts = forceParts(r.selectorText, state);
      if (!parts.length) continue;
      const body = r.style.cssText;
      if (!body.trim()) continue;
      out.push(`${parts.map((p) => p.forced).join(", ")} { ${body} }`);
      for (const p of parts) found.push({ ...p, ...(file ? { file } : {}) });
      continue;
    }
    if (!r.cssRules) continue;
    const inner = walk(rulesOf(r), state, file, found);
    if (!inner.length) continue;
    const cond = r.media?.mediaText ?? r.conditionText;
    const kind = /supports/i.test(r.constructor?.name ?? "") || (r.cssText ?? "").startsWith("@supports") ? "@supports" : "@media";
    out.push(cond ? `${kind} ${cond} { ${inner.join(" ")} }` : inner.join(" "));
  }
  return out;
}

/** The forced copy of every rule in `sheets` that uses `state` (skipping the overlay's own `<style>`s). */
export function forcedCss(sheets: ArrayLike<SheetLike>, state: ForcedState, root?: string, skip?: (sheet: SheetLike) => boolean): ForcedSheet {
  const rules: ForcedRule[] = [];
  const css: string[] = [];
  for (const sheet of Array.from(sheets)) {
    if (skip?.(sheet)) continue;
    css.push(...walk(rulesOf(sheet), state, sheetFile(sheet, root), rules));
  }
  return { css: css.join("\n"), rules };
}

/**
 * A forced selector with the force attribute put back as `:scope`, so it can be
 * asked of one element whether it is the one in the state:
 * `.card[…~="hover"] .title` → `.card:scope .title`.
 */
export function scopeProbe(forced: string, state: ForcedState): string {
  return forced.split(forcedAttr(state)).join(":scope");
}

/** How a forced rule reaches `el` when `el` is the element in the state (#368): as its subject, inside it, or not at all. */
export function ruleReach(el: Element, forced: string, state: ForcedState): "self" | "inside" | null {
  const probe = scopeProbe(forced, state);
  try {
    if (el.matches(probe)) return "self";
    if (el.querySelector(probe)) return "inside";
  } catch {
    // a selector this engine can't parse
  }
  return null;
}

/**
 * The copied rules that style `el` in the forced state, as the UI shows them
 * (original selector + file), in cascade order: its own rules, and those where
 * it is the ancestor (`inside: true`, #368).
 */
export function matchingRules(el: Element, rules: readonly ForcedRule[], state: ForcedState): StateRule[] {
  const out: StateRule[] = [];
  for (const r of rules) {
    const reach = ruleReach(el, r.forced, state);
    if (reach && !out.some((o) => o.selector === r.original && o.file === r.file)) {
      out.push({ selector: r.original, ...(r.file ? { file: r.file } : {}), ...(reach === "inside" ? { inside: true as const } : {}) });
    }
  }
  return out;
}

/** A single class selector (`.btn--secondary`): the kind of resting rule a state rule is added beside. */
const ONE_CLASS = /^\.-?[_a-zA-Z][\w-]*$/;

/**
 * State-scoped edits (#453): the element's own resting class rule that a new state rule
 * goes beside: the last top-level rule (cascade order, so `.btn--secondary` after `.btn`)
 * whose selector is one class the element has, in a stylesheet of the app's own files.
 * `.btn--secondary` in `src/components/Button.css` → Apply adds `.btn--secondary:hover`
 * there. Null when no stylesheet rule styles it that way (inline styles only).
 */
export function baseRule(el: Element, sheets: ArrayLike<SheetLike>, root?: string, skip?: (sheet: SheetLike) => boolean): StateRule | null {
  let found: StateRule | null = null;
  for (const sheet of Array.from(sheets)) {
    if (skip?.(sheet)) continue;
    const file = sheetFile(sheet, root);
    if (!file || file.includes("node_modules/")) continue;
    for (const r of rulesOf(sheet)) {
      if (typeof r.selectorText !== "string" || !r.style) continue;
      for (const part of splitSelectors(r.selectorText)) {
        if (!ONE_CLASS.test(part)) continue;
        try {
          if (el.matches(part)) found = { selector: part, file };
        } catch {
          // a selector this engine can't parse
        }
      }
    }
  }
  return found;
}

/** The CSS selector a state-specific inspector preview uses: the real pseudo-class (attribute) or the forced attribute. */
export function statePreviewSelector(base: string, state: ForcedState): string {
  const real = state === "expanded" || state === "selected" ? `[aria-${state}="true"]` : `:${state}`;
  return `${base}${real}, ${base}${forcedAttr(state)}`;
}

// ── ARIA/form states (#368) ──

const INPUT_ROLES: Record<string, string> = {
  checkbox: "checkbox",
  radio: "radio",
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  range: "slider",
  number: "spinbutton",
  search: "searchbox",
};

/** The element's role: its `role` attribute's first token, else the implicit role of common native elements. */
export function roleOf(el: Element): string {
  const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) return explicit.toLowerCase();
  const tag = el.tagName.toLowerCase();
  if (tag === "input") {
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    return type === "hidden" ? "" : (INPUT_ROLES[type] ?? "textbox");
  }
  if (tag === "select") return el.hasAttribute("multiple") || Number(el.getAttribute("size")) > 1 ? "listbox" : "combobox";
  const implicit: Record<string, string> = { button: "button", summary: "button", textarea: "textbox", option: "option", tr: "row", td: "cell", th: "columnheader" };
  if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : "";
  return implicit[tag] ?? "";
}

/** The roles that support each ARIA state (WAI-ARIA 1.2), plus native elements that take it. */
const ROLES: Record<AriaState, readonly string[]> = {
  checked: ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"],
  invalid: ["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider", "checkbox", "radio", "radiogroup", "switch", "gridcell", "tree", "treegrid", "grid", "application"],
  expanded: ["button", "combobox", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "row", "tab", "treeitem", "gridcell", "columnheader", "rowheader", "switch", "checkbox", "application"],
  selected: ["option", "tab", "gridcell", "row", "treeitem", "columnheader", "rowheader"],
};

/** True when `el` can really take `state`: the role (or native element) supports it, or the app already sets its `aria-*`. */
export function canForce(el: Element, state: ForcedState): boolean {
  if (!(ARIA_STATES as readonly string[]).includes(state)) return supportsState(el.tagName, state);
  const aria = state as AriaState;
  if (el.hasAttribute(`aria-${aria}`)) return true;
  const tag = el.tagName.toLowerCase();
  if (aria === "invalid" && (tag === "form" || tag === "fieldset" || tag === "select" || tag === "textarea")) return true;
  return ROLES[aria].includes(roleOf(el));
}

/** Every forced selector per ARIA/form state in `sheets`, for `offeredStates`: one walk of the app's rules. */
export type AriaIndex = Record<AriaState, string[]>;

export function ariaIndex(sheets: ArrayLike<SheetLike>, skip?: (sheet: SheetLike) => boolean): AriaIndex {
  const index = Object.fromEntries(ARIA_STATES.map((st) => [st, [] as string[]])) as unknown as AriaIndex;
  for (const sheet of Array.from(sheets)) {
    if (skip?.(sheet)) continue;
    eachRule(rulesOf(sheet), (r) => {
      if (typeof r.selectorText !== "string" || !r.style) return;
      for (const st of ARIA_STATES) for (const p of forceParts(r.selectorText, st)) index[st].push(p.forced);
    });
  }
  return index;
}

/**
 * The ARIA/form states to offer for `el` (#368): those it can take (`canForce`)
 * and that its styles use, as subject or ancestor, or whose `aria-*` it already
 * carries (so a designer can add the first rule for it).
 */
export function offeredStates(el: Element, index: AriaIndex): AriaState[] {
  return ARIA_STATES.filter(
    (st) => canForce(el, st) && (el.hasAttribute(`aria-${st}`) || index[st].some((sel) => ruleReach(el, sel, st) !== null)),
  );
}
