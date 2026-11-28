/**
 * Per-theme token values (#747): read a tokens CSS file into one entry per
 * custom property, with its base value and its value in each theme, so a dark
 * override is no longer dropped (or, when the dark block comes first, taken as
 * the token's only value).
 *
 * Where a declaration lands:
 *  - base: `:root`, `html`, a Tailwind v4 `@theme { … }` block, or no selector.
 *  - a theme: a root-level theme attribute or class, on its own or on
 *    `:root`/`html`/`body`: `[data-theme="dark"]`, `[data-color-mode=x]`,
 *    `[data-bs-theme=x]`, `.dark`, `.light`, `.theme-<x>`,
 *    `:root[data-theme=x]`, `html.dark`. `:not(…)` parts are ignored, so the
 *    usual `:root:not([data-theme="light"])` reads as `:root`.
 *  - `@media (prefers-color-scheme: dark|light)`: a base selector inside it is
 *    that scheme's theme (`dark` / `light`), matching the canvas Theme preview
 *    (#289) ids; a theme selector inside it keeps its own theme.
 *  - Tailwind v4 `@variant <id> { … }` inside a base selector (or `@theme`) is that
 *    theme: `:root { @variant dark { --bg: #000 } }` is `dark`.
 *  - `@layer` / `@supports` are transparent.
 *  - Anything else (`.card`, `.dark .card`, `@media (min-width: …)`, nested
 *    rules) is unknown and ignored, never mis-assigned. A token declared only
 *    there still appears, with its first such value as `value`, so token
 *    discovery never loses a name it used to find.
 *
 * Within one place the last declaration wins (the cascade); across places the
 * base value never depends on block order. A token with no base value takes its
 * `light` value, else its first theme's.
 */

/** A token with its base value and, when any, its value per theme id. */
export interface ThemedToken {
  name: string;
  value: string;
  themes?: Record<string, string>;
}

const THEME_ATTRIBUTES = ["data-theme", "data-color-mode", "data-bs-theme"];
/** Marker for "unknown place": ignore the declaration for base/themes. */
const UNKNOWN = null;
/** The base place. */
const BASE = "";

type Place = string | typeof UNKNOWN;

/** Remove `:not(…)` (balanced parens) from a selector. */
function stripNot(sel: string): string {
  let out = "";
  for (let i = 0; i < sel.length; ) {
    if (sel.slice(i, i + 5).toLowerCase() === ":not(") {
      let depth = 0;
      let j = i + 4;
      for (; j < sel.length; j++) {
        if (sel[j] === "(") depth++;
        else if (sel[j] === ")" && --depth === 0) break;
      }
      i = j + 1;
      continue;
    }
    out += sel[i++];
  }
  return out;
}

/** Split a selector list on top-level commas. */
function splitList(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (const ch of sel) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const ROOT_COMPOUND = /^(:root|html|body)?((?:\[[^\]]*\]|\.[A-Za-z0-9_-]+|:root)*)$/i;
const QUALIFIER = /\[[^\]]*\]|\.[A-Za-z0-9_-]+|:root/gi;
const ATTR = /^\[\s*([A-Za-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*(?:[is]\s*)?\]$/i;

/** One selector (no commas) → base, a theme id, or unknown. */
export function selectorTheme(selector: string): Place {
  const sel = stripNot(selector).trim();
  const m = ROOT_COMPOUND.exec(sel);
  if (!sel || !m) return UNKNOWN;
  const element = m[1]?.toLowerCase();
  const themes = new Set<string>();
  let hasRoot = !!element && element !== "body";
  for (const [q] of m[2]!.matchAll(QUALIFIER)) {
    if (q.toLowerCase() === ":root") {
      hasRoot = true;
      continue;
    }
    if (q.startsWith(".")) {
      const cls = q.slice(1);
      if (cls === "dark" || cls === "light") themes.add(cls);
      else if (/^theme-[A-Za-z0-9_-]+$/.test(cls)) themes.add(cls.slice("theme-".length));
      else return UNKNOWN;
      continue;
    }
    const a = ATTR.exec(q);
    if (!a || !THEME_ATTRIBUTES.includes(a[1]!.toLowerCase())) return UNKNOWN;
    const v = (a[2] ?? a[3] ?? a[4] ?? "").trim();
    if (!v) return UNKNOWN;
    themes.add(v);
  }
  if (themes.size > 1) return UNKNOWN;
  if (themes.size === 1) return [...themes][0]!;
  return hasRoot ? BASE : UNKNOWN;
}

interface Frame {
  /** The block's prelude: a selector list or an `@rule …`. */
  prelude: string;
}

const SCHEME = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/i;

/** The places a declaration inside `frames` lands in (empty = unknown). */
function places(frames: readonly Frame[]): string[] {
  let scheme: string | null = null;
  let selector: string | null = null;
  let variant: string | null = null;
  for (const f of frames) {
    const p = f.prelude;
    if (p.startsWith("@")) {
      const name = /^@([A-Za-z-]+)/.exec(p)?.[1]?.toLowerCase() ?? "";
      if (name === "media") {
        const s = SCHEME.exec(p);
        if (!s || scheme) return [];
        scheme = s[1]!.toLowerCase();
      } else if (name === "theme") {
        if (selector !== null) return [];
        selector = ":root";
      } else if (name === "variant") {
        // Tailwind v4: `:root { @variant dark { … } }` sets the `dark` theme.
        const v = /^@variant\s+([A-Za-z0-9_-]+)\s*$/i.exec(p);
        if (!v || variant) return [];
        variant = v[1]!;
      } else if (name !== "layer" && name !== "supports") {
        return [];
      }
    } else {
      if (selector !== null) return []; // nested rule
      selector = p;
    }
  }
  if (variant && scheme) return [];
  const sels = selector === null ? [BASE] : splitList(selector).map(selectorTheme);
  const out = new Set<string>();
  for (const s of sels) {
    if (s === UNKNOWN) continue;
    if (variant && s !== BASE) return []; // `.dark { @variant x { … } }` is not one place
    const over = scheme ?? variant;
    out.add(s === BASE && over ? over : s);
  }
  return [...out];
}

/**
 * What one file says about a token, before resolving: `base` only when a base
 * place sets it, and `fallback` (the first value seen anywhere) for names
 * declared only in unknown places.
 */
export interface TokenPlaces {
  name: string;
  base?: string;
  themes: Record<string, string>;
  fallback: string;
}

/** Parse a tokens CSS file into base + per-theme values. */
export function parseThemedCssTokens(css: string): ThemedToken[] {
  return parseCssTokenPlaces(css).map(resolveTokenPlaces);
}

/** A token's resolved base value and themes (see the module comment). */
export function resolveTokenPlaces(p: TokenPlaces): ThemedToken {
  const ids = Object.keys(p.themes);
  const value = p.base ?? p.themes.light ?? (ids.length ? p.themes[ids[0]!]! : p.fallback);
  return ids.length ? { name: p.name, value, themes: { ...p.themes } } : { name: p.name, value };
}

/** Parse a tokens CSS file into each token's raw places (see `TokenPlaces`). */
export function parseCssTokenPlaces(css: string): TokenPlaces[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const order: string[] = [];
  const base = new Map<string, string>();
  const themes = new Map<string, Map<string, string>>();
  const fallback = new Map<string, string>();
  const frames: Frame[] = [];

  const declare = (raw: string) => {
    const m = /^\s*(--[A-Za-z0-9_-]+)\s*:([\s\S]*)$/.exec(raw);
    if (!m) return;
    const name = m[1]!;
    const value = m[2]!.trim();
    if (!value) return;
    if (!fallback.has(name)) {
      fallback.set(name, value);
      order.push(name);
    }
    for (const place of places(frames)) {
      if (place === BASE) base.set(name, value);
      else {
        if (!themes.has(name)) themes.set(name, new Map());
        themes.get(name)!.set(place, value);
      }
    }
  };

  let buf = "";
  let depth = 0; // parens
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      buf += ch;
      if (ch === "\\") buf += text[++i] ?? "";
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === "(") {
      depth++;
      buf += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if (depth > 0) {
      buf += ch;
    } else if (ch === "{") {
      // A block opens: whatever follows the last `;` is its prelude.
      frames.push({ prelude: buf.trim().replace(/\s+/g, " ") });
      buf = "";
    } else if (ch === "}") {
      declare(buf);
      buf = "";
      frames.pop();
    } else if (ch === ";") {
      declare(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  declare(buf);

  return order.map((name) => {
    const b = base.get(name);
    const p: TokenPlaces = { name, themes: Object.fromEntries(themes.get(name) ?? []), fallback: fallback.get(name)! };
    if (b !== undefined) p.base = b;
    return p;
  });
}

/** Every theme id the tokens use, in first-seen order. */
export function tokenThemeIds(tokens: ReadonlyArray<{ themes?: Record<string, string> }>): string[] {
  const out = new Set<string>();
  for (const t of tokens) for (const id of Object.keys(t.themes ?? {})) out.add(id);
  return [...out];
}

/** The mode id of a token's base value (`:root`, `html`, `@theme`), as `TokenDeclaration.modes` reports it. */
export const BASE_MODE = "base";

/** One custom property declaration in a CSS file: where its value sits and the modes it sets. */
export interface TokenDeclaration {
  name: string;
  /** The value as written (without a trailing `!important`). */
  value: string;
  /** Offsets of the value in the file (`end` stops before `!important`, spaces and comments). */
  start: number;
  end: number;
  /** 1-based line of the declaration. */
  line: number;
  /** The modes it sets: {@link BASE_MODE} and/or theme ids. Empty: an unknown place (`.card { … }`). */
  modes: string[];
}

/** A block whose own declarations land in known modes (`:root {`, `.dark {`, `@theme {`, …). */
export interface TokenBlock {
  modes: string[];
  /** Offsets of its `{` and `}`. */
  open: number;
  close: number;
}

/** `css` with every comment blanked to spaces (newlines kept), so offsets stay put. */
function blankComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (c) => c.replace(/[^\n]/g, " "));
}

/**
 * Every custom property declaration in `css` with its value's offsets, its line and the modes it
 * sets (the places `parseCssTokenPlaces` reads, base reported as {@link BASE_MODE}), and every block
 * that sets known modes. The per-mode token writer (`edit/token-value.ts`) edits from this.
 */
export function scanCssTokenDeclarations(css: string): { declarations: TokenDeclaration[]; blocks: TokenBlock[] } {
  const text = blankComments(css);
  const declarations: TokenDeclaration[] = [];
  const blocks: TokenBlock[] = [];
  const frames: Array<Frame & { open: number }> = [];
  const toModes = (ps: string[]) => ps.map((p) => (p === BASE ? BASE_MODE : p));
  // Line starts, for 1-based lines by offset.
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineAt = (at: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const declare = (from: number, to: number) => {
    const raw = text.slice(from, to);
    const m = /^(\s*)(--[A-Za-z0-9_-]+)(\s*:\s*)/.exec(raw);
    if (!m) return;
    let body = raw.slice(m[0].length);
    const tail = /(\s*!important)?\s*$/i.exec(body);
    if (tail) body = body.slice(0, body.length - tail[0].length);
    if (!body.trim()) return;
    const start = from + m[0].length;
    declarations.push({
      name: m[2]!,
      value: css.slice(start, start + body.length).trim(),
      start,
      end: start + body.length,
      line: lineAt(from + m[1]!.length),
      modes: toModes(places(frames)),
    });
  };
  let bufStart = 0;
  let depth = 0; // parens
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth > 0) continue;
    else if (ch === "{") {
      frames.push({ prelude: text.slice(bufStart, i).trim().replace(/\s+/g, " "), open: i });
      bufStart = i + 1;
    } else if (ch === "}") {
      declare(bufStart, i);
      const f = frames.pop();
      if (f) {
        const at = f.prelude.startsWith("@") ? (/^@([A-Za-z-]+)/.exec(f.prelude)?.[1]?.toLowerCase() ?? "") : "";
        // Only blocks a declaration can go straight into: a selector, `@theme` or `@variant`.
        if (!at || at === "theme" || at === "variant") {
          const ms = toModes(places([...frames, f]));
          if (ms.length) blocks.push({ modes: ms, open: f.open, close: i });
        }
      }
      bufStart = i + 1;
    } else if (ch === ";") {
      declare(bufStart, i);
      bufStart = i + 1;
    }
  }
  declare(bufStart, text.length);
  return { declarations, blocks };
}
