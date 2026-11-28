/**
 * Selection colours (#515), overlay side: every colour the style rules of the selected
 * element and its descendants use, with the rules (file + selector) that set it and how
 * many elements inside / outside the selection each rule styles.
 *
 * The scan walks the app's own stylesheets (each sheet's file comes from Vite's
 * `data-vite-dev-id`, see `sheetFile`), reads each style rule's declarations, and keeps
 * the colours in them: `var(--token)` where the token resolves to a colour, and raw
 * colour literals (hex, rgb/hsl functions, as the browser serialises them). A rule counts
 * when `element.matches(selector)` (pseudo-classes and pseudo-elements stripped) for at
 * least one element inside the selection. Custom property definitions are not uses.
 *
 * The live preview (`previewColourCss`) re-declares each affected declaration with the
 * new token, scoped to the selection's subtree, so nothing outside it changes on screen.
 */
import type { SelectionColour, SelectionColourRule } from "./protocol.js";
import { eachRule, rulesOf, type RuleLike, type SheetLike } from "./states.js";

/** Colour literals in a value. Named colours other than white/black aren't tracked. */
const LITERAL = /#[0-9a-fA-F]{3,8}(?![0-9A-Za-z_-])|\b(?:rgba?|hsla?)\([^()]*\)|(?<![A-Za-z0-9_-])(?:white|black)(?![A-Za-z0-9_-])/gi;
const VAR = /var\(\s*(--[A-Za-z0-9_-]+)/g;

export interface ColourDecl {
  prop: string;
  value: string;
  important: boolean;
  /** Token names (`--color-ink`) and raw literals used in the value. */
  colours: string[];
}

/** Split a rule's `cssText` body into its declarations (`;` outside parentheses). */
export function splitDecls(cssText: string): Array<{ prop: string; value: string; important: boolean }> {
  const out: Array<{ prop: string; value: string; important: boolean }> = [];
  let depth = 0;
  let start = 0;
  const push = (s: string) => {
    const i = s.indexOf(":");
    if (i <= 0) return;
    const prop = s.slice(0, i).trim();
    let value = s.slice(i + 1).trim();
    const important = /!\s*important\s*$/i.test(value);
    if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
    if (prop && value) out.push({ prop, value, important });
  };
  for (let i = 0; i < cssText.length; i++) {
    const c = cssText[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === ";" && depth <= 0) {
      push(cssText.slice(start, i));
      start = i + 1;
    }
  }
  push(cssText.slice(start));
  return out;
}

/**
 * The colours in one rule's declarations. `isColourToken(name)` says whether a custom
 * property resolves to a colour on this page (so `var(--space-3)` isn't one).
 */
export function colourDecls(cssText: string, isColourToken: (name: string) => boolean): ColourDecl[] {
  const out: ColourDecl[] = [];
  for (const d of splitDecls(cssText)) {
    if (d.prop.startsWith("--")) continue;
    const colours: string[] = [];
    for (const m of d.value.matchAll(VAR)) if (isColourToken(m[1]!) && !colours.includes(m[1]!)) colours.push(m[1]!);
    // Raw literals outside var() (a fallback isn't what renders).
    const bare = d.value.replace(/var\((?:[^()]|\([^()]*\))*\)/g, " ");
    for (const m of bare.matchAll(LITERAL)) {
      const lit = m[0].toLowerCase();
      if (!colours.includes(lit)) colours.push(lit);
    }
    if (colours.length) out.push({ ...d, colours });
  }
  return out;
}

/** The selector `element.matches` can test: pseudo-elements and state pseudo-classes removed. */
export function matchableSelector(selector: string): string {
  return selector
    .replace(/::?(?:before|after|placeholder|marker|selection|first-line|first-letter|backdrop|file-selector-button)\b/g, "")
    .replace(/:(?:hover|focus-visible|focus-within|focus|active|visited|link|target)\b/g, "")
    .trim();
}

export interface ScannedRule extends SelectionColourRule {
  decls: ColourDecl[];
  /** The selector as the preview uses it (null when it can't be scoped, e.g. a pseudo-element). */
  scoped: string | null;
}

export interface ColourScan {
  colours: SelectionColour[];
  rules: ScannedRule[];
}

export interface ScanInput {
  sheets: readonly SheetLike[];
  fileOf: (sheet: SheetLike) => string | undefined;
  /** The selected element and every element below it. */
  inside: readonly Element[];
  /** Every other element of the page. */
  outside: readonly Element[];
  isColourToken: (name: string) => boolean;
  /** The colour a token or literal renders as now (for the swatch). */
  resolve: (colour: string) => string;
  /** Whether a grouping rule (`@media`, `@supports`) applies now. */
  groupApplies?: (group: RuleLike) => boolean;
}

function matches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

/** Scan the stylesheets for the colours used inside the selection. */
export function scanSelectionColours(input: ScanInput): ColourScan {
  const rules: ScannedRule[] = [];
  const elsOf = new Map<ScannedRule, Element[]>();
  for (const sheet of input.sheets) {
    const file = input.fileOf(sheet);
    if (!file) continue;
    eachRule(rulesOf(sheet), (rule, groups) => {
      if (typeof rule.selectorText !== "string" || !rule.style) return;
      if (input.groupApplies && groups.some((g) => !input.groupApplies!(g))) return;
      const decls = colourDecls(rule.style.cssText, input.isColourToken);
      if (!decls.length) return;
      const sel = matchableSelector(rule.selectorText);
      if (!sel) return;
      const insideEls = input.inside.filter((el) => matches(el, sel));
      if (!insideEls.length) return;
      const outside = input.outside.filter((el) => matches(el, sel)).length;
      const pseudoEl = /::?(?:before|after|placeholder|marker|selection|first-line|first-letter|backdrop|file-selector-button)\b/.test(rule.selectorText);
      const scanned: ScannedRule = { file, selector: rule.selectorText, inside: insideEls.length, outside, decls, scoped: pseudoEl ? null : rule.selectorText };
      rules.push(scanned);
      elsOf.set(scanned, insideEls);
    });
  }
  const byColour = new Map<string, { rules: ScannedRule[]; els: Set<Element> }>();
  for (const r of rules) {
    const els = elsOf.get(r) ?? [];
    for (const c of new Set(r.decls.flatMap((d) => d.colours))) {
      const e = byColour.get(c) ?? { rules: [], els: new Set<Element>() };
      e.rules.push(r);
      for (const el of els) e.els.add(el);
      byColour.set(c, e);
    }
  }
  const colours: SelectionColour[] = [...byColour].map(([colour, e]) => ({
    colour,
    kind: colour.startsWith("--") ? "token" : "raw",
    value: input.resolve(colour),
    count: e.els.size,
    rules: e.rules.map(({ file, selector, inside, outside }) => ({ file, selector, inside, outside })),
  }));
  colours.sort((a, b) => b.count - a.count || (a.kind === b.kind ? a.colour.localeCompare(b.colour) : a.kind === "token" ? -1 : 1));
  return { colours, rules };
}

/** `value` with the colour `from` (a token or a literal as scanned) replaced by `var(to)`. */
export function swapInValue(value: string, from: string, to: string): string {
  if (from.startsWith("--")) {
    const esc = from.replace(/[-]/g, "\\-");
    return value.replace(new RegExp(`(var\\(\\s*)${esc}(?![A-Za-z0-9_-])`, "g"), `$1${to}`);
  }
  return value.replace(LITERAL, (lit) => (lit.toLowerCase() === from ? `var(${to})` : lit));
}

/**
 * CSS previewing `from` → `var(to)` inside the selection: every scanned declaration that uses
 * `from`, re-declared with the new value for elements that match its rule and sit inside
 * `[attr]` (the selected element carries the attribute).
 */
export function previewColourCss(scan: Pick<ColourScan, "rules">, from: string, to: string, attr: string): string {
  if (!/^--[A-Za-z0-9_-]{1,64}$/.test(to)) return "";
  const scope = `[${attr}]`;
  const blocks: string[] = [];
  for (const r of scan.rules) {
    if (!r.scoped) continue;
    const decls = r.decls.filter((d) => d.colours.includes(from)).map((d) => `${d.prop}: ${swapInValue(d.value, from, to)} !important;`);
    if (!decls.length) continue;
    blocks.push(`:is(${r.scoped}):is(${scope}, ${scope} *) { ${decls.join(" ")} }`);
  }
  return blocks.join("\n");
}
