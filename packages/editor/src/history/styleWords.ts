/**
 * One change opened › Style (#880, master doc › V3-10 "One change": what changed in words, tokens by name, never raw
 * CSS). Reads a step's diff (`fileChanges`) for the style it changed and says it the way the board does:
 * "Background → inspa-fake-a", "Padding space-1 → space-2".
 *
 * Until engine #879 sends structured token changes, this is derived on the client from the step diff:
 * - CSS declarations (`padding: var(--space-2);`, or each one of a one-line rule) in CSS files, and the entries of a one-line JSX style object
 *   (`style={{ backgroundColor: "var(--brand, #fff)" }}`) in code files. Tailwind classes and the draft scene's JSON
 *   are not read: they give no rows rather than wrong ones.
 * - Within one hunk, a property removed and added again with another value is one change (before → after); added
 *   only is "→ after", removed only is "before → none". Same value on both sides is no change.
 * - A value reads by token name: `var(--space-2)` (with or without a fallback) is `space-2`; a raw value equal to a
 *   project token's value is that token's name; anything else is the value itself, unquoted.
 * - Property names are words ("Background", "Corner radius"), never `background-color` or `backgroundColor`.
 */
import type { FileChange } from "./diff.js";

export interface StyleChange {
  /** The property in words: "Background", "Padding". */
  prop: string;
  /** The value before, by token name where it has one; null when the change added it. */
  before: string | null;
  /** The value after, by token name where it has one; null when the change removed it. */
  after: string | null;
}

/** A project token, as `getTokens` lists it (only what naming needs). */
export interface NamedToken {
  name: string;
  value: string;
}

const WORDS: Record<string, string> = {
  background: "Background",
  "background-color": "Background",
  color: "Text colour",
  "border-color": "Border colour",
  "border-radius": "Corner radius",
  "font-size": "Text size",
  "font-weight": "Weight",
  "line-height": "Line height",
  "letter-spacing": "Letter spacing",
  "box-shadow": "Shadow",
  "row-gap": "Row gap",
  "column-gap": "Column gap",
  "min-height": "Min height",
  "max-width": "Max width",
  "min-width": "Min width",
  "max-height": "Max height",
};

/** `backgroundColor` → `background-color`; `--x` and kebab names stay as they are. */
const kebab = (p: string) => (p.startsWith("--") ? p : p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).toLowerCase());

/** A property's name in words: `background-color` → "Background", `padding-top` → "Padding top". */
export function propWords(prop: string): string {
  const k = kebab(prop.trim());
  if (k.startsWith("--")) return k.slice(2);
  const known = WORDS[k];
  if (known) return known;
  const s = k.replace(/-/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

/** A value by token name: `var(--space-2, 8px)` → `space-2`; a raw value matching a token → its name; else itself. */
export function valueWords(raw: string, tokens: readonly NamedToken[] = []): string {
  const v = raw
    .trim()
    .replace(/^(["'`])(.*)\1$/, "$2")
    .trim();
  const ref = /^var\(\s*--([\w-]+)\s*(?:,.*)?\)$/.exec(v);
  if (ref) return ref[1]!;
  const n = norm(v);
  const hit = tokens.find((t) => norm(t.value) === n);
  if (hit) return hit.name.replace(/^--/, "");
  return v;
}

type Decl = [prop: string, value: string];

/** Split on top-level commas only, so `var(--a, #fff)` stays one value. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const CSS_DECL = /^\s*(--[\w-]+|[a-z][a-z-]*)\s*:\s*([^;{}]+?)\s*;?\s*(?:\/\*.*\*\/\s*)?$/;
const JSX_STYLE = /style=\{\{(.*)\}\}/;
const JSX_ENTRY = /^\s*([A-Za-z][\w]*|"[\w-]+"|'[\w-]+')\s*:\s*(.+?)\s*$/;

/** The style declarations a line of `file` sets. */
export function lineDecls(text: string, css: boolean): Decl[] {
  if (css) {
    // A one-line rule (`.title { letter-spacing: 0.01em; }`) sets each of its declarations.
    const rule = /\{([^{}]*)\}/.exec(text);
    const parts = rule ? rule[1]!.split(";") : [text];
    const out: Decl[] = [];
    for (const part of parts) {
      const m = CSS_DECL.exec(part);
      if (m) out.push([m[1]!, m[2]!]);
    }
    return out;
  }
  const m = JSX_STYLE.exec(text);
  if (!m) return [];
  const out: Decl[] = [];
  for (const part of splitTop(m[1]!)) {
    const e = JSX_ENTRY.exec(part);
    if (!e || part.trim().startsWith("...")) continue;
    out.push([e[1]!.replace(/^["']|["']$/g, ""), e[2]!]);
  }
  return out;
}

const isCss = (file: string) => /\.(css|scss|less|pcss)$/i.test(file);
const isCode = (file: string) => /\.(tsx|jsx|ts|js|mjs|cjs|vue|svelte|astro|html)$/i.test(file);

/** What a step changed in style, in words, file by file and hunk by hunk in diff order. */
export function styleChanges(files: readonly FileChange[], tokens: readonly NamedToken[] = []): StyleChange[] {
  const out: StyleChange[] = [];
  const seen = new Set<string>();
  const push = (c: StyleChange) => {
    const key = `${c.prop}\u0000${c.before}\u0000${c.after}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  for (const f of files) {
    const css = isCss(f.file);
    if (!css && !isCode(f.file)) continue;
    for (const h of f.hunks) {
      const dels = new Map<string, string[]>();
      const adds = new Map<string, string[]>();
      const order: string[] = [];
      for (const l of h.lines) {
        if (l.kind === "ctx") continue;
        for (const [p, v] of lineDecls(l.text, css)) {
          const k = kebab(p);
          if (!order.includes(k)) order.push(k);
          const into = l.kind === "del" ? dels : adds;
          into.set(k, [...(into.get(k) ?? []), v]);
        }
      }
      for (const k of order) {
        const before = dels.get(k) ?? [];
        const after = adds.get(k) ?? [];
        const n = Math.max(before.length, after.length);
        for (let i = 0; i < n; i++) {
          const b = before[i] !== undefined ? valueWords(before[i]!, tokens) : null;
          const a = after[i] !== undefined ? valueWords(after[i]!, tokens) : null;
          if (b === a) continue;
          push({ prop: propWords(k), before: b, after: a });
        }
      }
    }
  }
  return out;
}
