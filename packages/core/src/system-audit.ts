/**
 * The design system's health, read from the source in one pass (the Design system UX docs page): the System tab and the
 * Design system page ask for it once, instead of one "Where used" scan per token.
 *
 * - **uses**: for every `--token` the project defines, how many source lines use it (its own declarations left out,
 *   an alias `--a: var(--b)` counts as a use of `--b`) and in which files. Tokens without `--` (flat JSON names) are
 *   left out: unknown, never "unused".
 * - **raw**: values written by hand where a token could be: colours (`#1f2937`, `rgb()`, `hsl()`) and lengths in
 *   spacing, radius and font-size declarations, in CSS (and Vue/Svelte/Astro/HTML style blocks) and in JS/TS style
 *   objects (`backgroundColor: "#fff"`). Custom property declarations, `var()` and comments are skipped, and so is a
 *   line marked `inspa-ignore`. At most `MAX_RAW` are listed.
 * - **imports**: each file's local imports (`import … from "./x"`, `import "./x.css"`, CSS `@import`, HTML
 *   `href`/`src`), so the UI can tell which files make up a screen ("On this screen") and which screens a token
 *   reaches (impact preview). Works the same for a static HTML + `tokens.css` project.
 *
 * Plain text, like Where used (./token-refs.ts): any framework, no parser.
 */
import path from "node:path";
import { tokenSourceFiles } from "./token-refs.js";

export type RawKind = "color" | "spacing" | "radius" | "font-size";

export interface RawValue {
  kind: RawKind;
  /** As written: `#1F2937`, `13px`, `rgb(0 0 0 / 0.5)`. */
  value: string;
  /** The CSS property it is set on (`padding`, `background-color`). */
  prop: string;
  file: string;
  line: number;
}

export interface SystemAudit {
  uses: Record<string, { n: number; files: string[] }>;
  raw: RawValue[];
  /** More raw values were found than `raw` holds. */
  rawTruncated: boolean;
  imports: Record<string, string[]>;
  /** Source files read. */
  files: number;
}

export const MAX_RAW = 2000;
/** Most files whose imports are listed. */
export const MAX_IMPORT_FILES = 5000;

const STYLE_EXT = new Set([".css", ".scss", ".sass", ".less", ".pcss", ".styl", ".vue", ".svelte", ".astro", ".html"]);
const SCRIPT_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);
const RESOLVE_EXT = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".css", ".scss", ".vue", ".svelte", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

const COLOR_PROPS = /^(color|background|background-color|border|border-(top|right|bottom|left|block|inline)(-(start|end))?|border(-(top|right|bottom|left))?-color|outline|outline-color|fill|stroke|caret-color|accent-color|text-decoration-color|column-rule-color)$/;
const SPACING_PROPS = /^(padding|margin|gap|row-gap|column-gap)(-(top|right|bottom|left|block|inline)(-(start|end))?)?$/;
const RADIUS_PROPS = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/;

/** What kind of token a property takes, or null when Inspa doesn't check it. */
export function propKind(prop: string): RawKind | null {
  const p = prop.toLowerCase();
  if (p === "font-size") return "font-size";
  if (RADIUS_PROPS.test(p)) return "radius";
  if (SPACING_PROPS.test(p)) return "spacing";
  // A shorthand (`border: 1px solid #ddd`) is read for its colour only.
  if (COLOR_PROPS.test(p)) return "color";
  return null;
}

/** `backgroundColor` → `background-color`. */
export const kebab = (s: string): string => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

const COLOR_RE = /#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])|\b(?:rgba?|hsla?)\([^()]*\)/g;
const LENGTH_RE = /(?<![\w.#-])-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)(?![\w%])/g;

/** `value` with every `var(…)` blanked (nested ones too), so a fallback is never read as a raw value. */
export function maskVars(value: string): string {
  let out = value;
  for (;;) {
    const i = out.search(/var\(/);
    if (i < 0) return out;
    let depth = 0;
    let j = i + 3;
    for (; j < out.length; j++) {
      if (out[j] === "(") depth++;
      else if (out[j] === ")" && --depth === 0) break;
    }
    out = out.slice(0, i) + " ".repeat(j + 1 - i) + out.slice(j + 1);
  }
}

/** The raw values one declaration's value holds, for a property of `kind`. */
export function rawInValue(prop: string, value: string): Array<{ kind: RawKind; value: string }> {
  const k = propKind(prop);
  if (!k) return [];
  const v = maskVars(value);
  if (k === "color") return [...v.matchAll(COLOR_RE)].map((m) => ({ kind: "color" as const, value: m[0] }));
  return [...v.matchAll(LENGTH_RE)].map((m) => m[0]).filter((x) => parseFloat(x) !== 0).map((x) => ({ kind: k, value: x }));
}

const CSS_DECL = /(?:^|[;{\s"'])([a-z][a-z-]*)\s*:\s*([^;{}"']+)/g;
const JS_DECL = /(?:^|[{,\s])([a-zA-Z]+)\s*:\s*(["'`])([^"'`]*)\2/g;

/** The raw values on one line of a file (CSS-like or JS-like). */
export function rawInLine(line: string, style: boolean): Array<{ kind: RawKind; value: string; prop: string }> {
  const t = line.trim();
  if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("<!--") || /inspa-ignore/.test(t)) return [];
  const out: Array<{ kind: RawKind; value: string; prop: string }> = [];
  if (style) {
    // Declarations come after a rule's brace (`.a { color: red }`); a selector (`a:hover {`) is never read, and
    // `hover` is no property anyway.
    const decls = t.includes("{") ? t.slice(t.lastIndexOf("{") + 1) : t;
    for (const m of decls.matchAll(CSS_DECL)) {
      const prop = m[1]!;
      for (const r of rawInValue(prop, m[2]!)) out.push({ ...r, prop });
    }
  } else {
    for (const m of t.matchAll(JS_DECL)) {
      const prop = kebab(m[1]!);
      for (const r of rawInValue(prop, m[3]!)) out.push({ ...r, prop });
    }
  }
  return out;
}

const NAME_CHARS = "A-Za-z0-9_-";
const TOKEN_USE = new RegExp(`(?<![${NAME_CHARS}])--[A-Za-z0-9_][${NAME_CHARS}]*`, "g");

/** The `--names` a line uses (its own declaration left out). */
export function tokenUsesInLine(line: string): string[] {
  const out = new Set<string>();
  for (const m of line.matchAll(TOKEN_USE)) {
    const after = line.slice((m.index ?? 0) + m[0].length);
    if (/^\s*:/.test(after) || /^["']\s*:/.test(after)) continue; // a declaration (`--x: …`, `"--x": …`)
    out.add(m[0]);
  }
  return [...out];
}

const IMPORT_RES = [
  /(?:import|export)\s[^'";]*?from\s*['"]([^'"]+)['"]/g,
  /import\s*\(?\s*['"]([^'"]+)['"]/g,
  /@import\s+(?:url\()?\s*['"]?([^'")\s;]+)/g,
  /<(?:link|script)\b[^>]*?\b(?:href|src)\s*=\s*['"]([^'"]+)['"]/g,
];

/** The local files `text` imports, as written (`./Button`, `../tokens.css`, `styles/app.css`). */
export function importSpecs(text: string, file: string): string[] {
  const out = new Set<string>();
  const html = /\.(html|vue|svelte|astro)$/.test(file);
  for (const re of IMPORT_RES) {
    for (const m of text.matchAll(re)) {
      const s = m[1]!;
      if (/^[a-z]+:|^\/\/|^#|^data:/i.test(s)) continue;
      if (s.startsWith(".") || s.startsWith("/") || (html && !s.startsWith("@"))) out.add(s);
    }
  }
  return [...out];
}

/** `spec` imported from `from`, resolved to one of `known` (root-relative POSIX), or null. */
export function resolveImport(from: string, spec: string, known: ReadonlySet<string>): string | null {
  const clean = spec.split(/[?#]/)[0]!;
  const base = clean.startsWith("/") ? clean.slice(1) : path.posix.join(path.posix.dirname(from), clean);
  const norm = path.posix.normalize(base);
  for (const ext of RESOLVE_EXT) if (known.has(norm + ext)) return norm + ext;
  // TypeScript's ESM style: `./Button.js` is `./Button.tsx` on disk.
  const bare = norm.replace(/\.(m|c)?jsx?$/, "");
  if (bare !== norm) for (const ext of RESOLVE_EXT) if (known.has(bare + ext)) return bare + ext;
  // `/src/main.tsx` from an index.html at the root of a nested app: try under the file's folder.
  if (clean.startsWith("/")) {
    const under = path.posix.normalize(path.posix.join(path.posix.dirname(from), clean.slice(1)));
    for (const ext of RESOLVE_EXT) if (known.has(under + ext)) return under + ext;
  }
  return null;
}

/** Read the project once: token uses, raw values, local imports (see the module comment). */
export function auditSystem(root: string, tokenNames: readonly string[], max = MAX_RAW): SystemAudit {
  const names = new Set(tokenNames.filter((n) => n.startsWith("--")));
  const uses = new Map<string, { n: number; files: Set<string> }>();
  for (const n of names) uses.set(n, { n: 0, files: new Set() });
  const raw: RawValue[] = [];
  let rawTruncated = false;
  const texts: Array<{ rel: string; text: string }> = [];
  for (const f of tokenSourceFiles(root)) {
    const ext = path.extname(f.rel).toLowerCase();
    if (texts.length < MAX_IMPORT_FILES) texts.push({ rel: f.rel, text: f.text });
    const style = STYLE_EXT.has(ext);
    const script = SCRIPT_EXT.has(ext);
    f.text.split(/\r?\n/).forEach((line, i) => {
      if (line.includes("--")) {
        for (const name of tokenUsesInLine(line)) {
          const u = uses.get(name);
          if (!u) continue;
          u.n++;
          u.files.add(f.rel);
        }
      }
      if (!style && !script) return;
      for (const r of rawInLine(line, style)) {
        if (raw.length >= max) {
          rawTruncated = true;
          return;
        }
        raw.push({ ...r, file: f.rel, line: i + 1 });
      }
    });
  }
  const known = new Set(texts.map((t) => t.rel));
  const imports: Record<string, string[]> = {};
  for (const t of texts) {
    const deps = importSpecs(t.text, t.rel)
      .map((s) => resolveImport(t.rel, s, known))
      .filter((x): x is string => !!x && x !== t.rel);
    if (deps.length) imports[t.rel] = [...new Set(deps)];
  }
  return {
    uses: Object.fromEntries([...uses].map(([k, v]) => [k, { n: v.n, files: [...v.files].sort() }])),
    raw,
    rawTruncated,
    imports,
    files: texts.length,
  };
}
