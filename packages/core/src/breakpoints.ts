/**
 * Breakpoint-scoped edits (#395): find the breakpoints a project's CSS already
 * declares, find the stylesheet rule that styles an element, and put declarations
 * inside a matching `@media (max-width: …)` block of that stylesheet (reusing an
 * existing block for the breakpoint). The server answers `GET /api/breakpoints`
 * with the first two; the FakeAgent does the third for tests, and the real agent
 * gets the same file, selector and query in its prompt.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { FileCache } from "./file-cache.js";
import type { ResolvedSource } from "./source-resolve.js";

/** One breakpoint width a stylesheet declares. */
export interface CssBreakpoint {
  /** In CSS px (`em`/`rem` × 16). */
  width: number;
  /** Where it came from: an `@media (max-width: …)`, an `@media (min-width: …)`, or a `--breakpoint-*` token. */
  query: "max-width" | "min-width" | "token";
  /** Root-relative stylesheet (posix separators). */
  file: string;
}

/** The stylesheet rule that styles an element: its class selector and root-relative file. */
export interface CssElementRule {
  selector: string;
  file: string;
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", "coverage", ".inspa"]);
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const toPx = (n: number, unit: string) => Math.round(unit.toLowerCase() === "px" ? n : n * 16);
const posix = (p: string) => p.split(path.sep).join("/");

/** Breakpoint widths in one stylesheet: `@media (max-width: 640px)`, `(min-width: 48em)`, `--breakpoint-md: 768px`. */
export function parseCssBreakpoints(css: string, file = ""): CssBreakpoint[] {
  const src = stripComments(css);
  const out: CssBreakpoint[] = [];
  for (const m of src.matchAll(/@media([^{;]*)\{/g)) {
    for (const q of m[1]!.matchAll(/\(\s*(max|min)-width\s*:\s*(\d+(?:\.\d+)?)(px|em|rem)\s*\)/gi)) {
      out.push({ width: toPx(Number(q[2]), q[3]!), query: `${q[1]!.toLowerCase() as "max" | "min"}-width`, file });
    }
  }
  for (const t of src.matchAll(/--(?:breakpoint|bp|screen)[\w-]*\s*:\s*(\d+(?:\.\d+)?)(px|em|rem)\s*[;}]/gi)) {
    out.push({ width: toPx(Number(t[1]), t[2]!), query: "token", file });
  }
  return out;
}

/** The project's `.css` files (root-relative, sorted), skipping node_modules, dist, build and dot-directories. */
export function projectCssFiles(root: string, maxDepth = 8): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith(".")) visit(abs, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".css")) {
        out.push(posix(path.relative(root, abs)));
      }
    }
  };
  visit(root, 0);
  return out;
}

/** Every breakpoint the project's CSS declares, one per width and kind, sorted by width. */
export function discoverBreakpoints(root: string): CssBreakpoint[] {
  const seen = new Map<string, CssBreakpoint>();
  const cache = breakpointCache(root);
  const visited = new Set<string>();
  for (const file of projectCssFiles(root)) {
    const abs = path.join(root, file);
    visited.add(abs);
    // Parsed per stylesheet and reused while its mtime + size are unchanged (#961).
    let found: CssBreakpoint[] | undefined;
    try {
      found = cache.get(abs, () => parseCssBreakpoints(readFileSync(abs, "utf8"), file));
    } catch {
      continue;
    }
    for (const b of found ?? []) {
      const key = `${b.query}:${b.width}`;
      if (!seen.has(key)) seen.set(key, { ...b });
    }
  }
  cache.prune(visited);
  return [...seen.values()].sort((a, b) => a.width - b.width || a.query.localeCompare(b.query));
}

/** One parse cache per project root (#961). */
const breakpointCaches = new Map<string, FileCache<CssBreakpoint[]>>();

function breakpointCache(root: string): FileCache<CssBreakpoint[]> {
  const key = path.resolve(root);
  let c = breakpointCaches.get(key);
  if (!c) breakpointCaches.set(key, (c = new FileCache<CssBreakpoint[]>()));
  return c;
}

/** Stylesheets parsed for breakpoints (cache misses) for `root`; for tests and benchmarks. */
export function breakpointFileParses(root: string): number {
  return breakpointCaches.get(path.resolve(root))?.computed ?? 0;
}

/** Forget cached breakpoint parses (one root, or all). */
export function clearBreakpointCache(root?: string): void {
  if (root === undefined) breakpointCaches.clear();
  else breakpointCaches.delete(path.resolve(root));
}

/** True when the stylesheet has a rule (outside or inside an at-rule) whose selector list contains `selector`. */
export function hasCssRule(css: string, selector: string): boolean {
  const want = norm(selector);
  for (const m of stripComments(css).matchAll(/([^{}]+)\{/g)) {
    const sel = m[1]!.trim();
    if (sel.startsWith("@")) continue;
    if (sel.split(",").some((p) => norm(p) === want)) return true;
  }
  return false;
}

function norm(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** The opening tag at or after `line`/`column` of `source`: its text up to the closing `>`, braces and strings aware. */
export function openingTagAt(source: string, line: number, column = 1): string | null {
  const lines = source.split("\n");
  if (line < 1 || line > lines.length) return null;
  let at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + Math.max(0, column - 1);
  const lineEnd = source.indexOf("\n", at);
  at = source.indexOf("<", at);
  if (at < 0 || (lineEnd >= 0 && at > lineEnd)) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = at + 1; i < source.length; i++) {
    const c = source[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return source.slice(at, i + 1);
  }
  return null;
}

/**
 * The class names in a tag's `className`: a string literal (`className="a b"`) or every
 * plain string inside an expression (`className={["card", className].join(" ")}` → `card`).
 */
export function classNamesOf(tag: string): string[] {
  const m = /\bclass(?:Name)?\s*=\s*/.exec(tag);
  if (!m) return [];
  const rest = tag.slice(m.index + m[0].length);
  let text = "";
  if (rest[0] === '"' || rest[0] === "'") {
    text = rest.slice(1, rest.indexOf(rest[0], 1));
  } else if (rest[0] === "{") {
    let depth = 0;
    let end = 0;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "{") depth++;
      else if (rest[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    const expr = rest.slice(1, end);
    text = [...expr.matchAll(/"([^"]*)"|'([^']*)'|`([^`$]*)`/g)].map((x) => x[1] ?? x[2] ?? x[3] ?? "").join(" ");
  }
  return [...new Set(text.split(/\s+/).filter((c) => /^-?[_a-zA-Z][\w-]*$/.test(c)))];
}

/** Stylesheets a source file imports (`import "./Card.css"`), root-relative. */
export function importedCss(source: string, fileRel: string): string[] {
  const dir = path.posix.dirname(fileRel.replace(/\\/g, "/"));
  const out: string[] = [];
  for (const m of source.matchAll(/import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+\.css)(?:\?[^"']*)?["']/g)) {
    if (m[1]!.startsWith(".")) out.push(path.posix.normalize(path.posix.join(dir, m[1]!)));
  }
  return out;
}

/**
 * The rule that styles the element at `at`: the first of its classes with a `.class` rule,
 * looked for in the stylesheets its file imports, then in every stylesheet of the project.
 * Null when there is none, or when the file cannot be read.
 *
 * `at` is a location `resolveSource` resolved (#1593): this never parses a location a client
 * sent, nor reads the element's file itself. The text it looks in is `at.code`, the one text
 * the location was checked against (in a plugin-free session: against the selection token).
 */
export function findElementRule(root: string, at: ResolvedSource): CssElementRule | null {
  const file = at.file;
  let source: string;
  try {
    source = at.code;
  } catch {
    return null;
  }
  const tag = openingTagAt(source, at.line, at.column ?? 1);
  const classes = tag ? classNamesOf(tag) : [];
  if (!classes.length) return null;
  const first = importedCss(source, file);
  const files = [...first, ...projectCssFiles(root).filter((f) => !first.includes(f))];
  const sheets = new Map<string, string>();
  const read = (f: string) => {
    if (!sheets.has(f)) {
      try {
        sheets.set(f, readFileSync(path.join(root, f), "utf8"));
      } catch {
        sheets.set(f, "");
      }
    }
    return sheets.get(f)!;
  };
  for (const f of files) {
    for (const c of classes) if (hasCssRule(read(f), `.${c}`)) return { selector: `.${c}`, file: f };
  }
  return null;
}

/** `(max-width: 640px)`: the query a "this size and below" edit uses. */
export function maxWidthQuery(width: number): string {
  return `(max-width: ${Math.round(width)}px)`;
}

const normQuery = (q: string) => q.replace(/\s+/g, "").toLowerCase();

/** Set declarations in a rule body, keeping its indentation: replaces an existing one, else appends. */
function setDecls(body: string, decls: Array<[string, string]>, fallbackIndent: string): string {
  const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? fallbackIndent;
  for (const [prop, value] of decls) {
    const d = new RegExp(`(^|[;{\\s])(${prop.replace(/-/g, "\\-")})\\s*:\\s*[^;}]*`, "m");
    if (d.test(body)) body = body.replace(d, `$1$2: ${value}`);
    else {
      const tail = /\s*$/.exec(body)![0];
      body = body.slice(0, body.length - tail.length) + `\n${indent}${prop}: ${value};` + (tail.includes("\n") ? tail : "\n");
    }
  }
  return body;
}

/** Index of the `}` closing the `{` at `open`. */
function closeOf(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return i;
  }
  return css.length;
}

/**
 * Put `decls` for `selector` inside `@media <query>` in this stylesheet (#395). An existing
 * block with the same query is reused (its rule for the selector updated, or the rule added
 * to it); otherwise a new block is appended at the end of the file. Values are written as
 * given, so token references (`var(--space-2)`) stay token references.
 */
export function applyMediaRule(css: string, query: string, selector: string, decls: Array<[string, string]>): string {
  const want = normQuery(query);
  const want_sel = norm(selector);
  for (const m of css.matchAll(/@media([^{;]*)\{/g)) {
    if (normQuery(m[1]!) !== want) continue;
    const open = m.index! + m[0].length - 1;
    const close = closeOf(css, open);
    const inner = css.slice(open + 1, close);
    const blockIndent = /\n([ \t]+)\S/.exec(inner)?.[1] ?? "  ";
    for (const r of inner.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = r[1]!.replace(/\/\*[\s\S]*?\*\//g, "");
      if (!sel.split(",").some((p) => norm(p) === want_sel)) continue;
      const bodyStart = open + 1 + r.index! + r[0].indexOf("{") + 1;
      const body = setDecls(r[2]!, decls, `${blockIndent}  `);
      return css.slice(0, bodyStart) + body + css.slice(bodyStart + r[2]!.length);
    }
    const rule = `${blockIndent}${selector} {\n${decls.map(([p, v]) => `${blockIndent}  ${p}: ${v};`).join("\n")}\n${blockIndent}}\n`;
    const head = inner.replace(/\s*$/, "");
    const glue = head.trim() ? `${head}\n\n` : "\n";
    return css.slice(0, open + 1) + glue + rule + css.slice(close);
  }
  const block = `@media ${query} {\n  ${selector} {\n${decls.map(([p, v]) => `    ${p}: ${v};`).join("\n")}\n  }\n}\n`;
  return css.replace(/\s*$/, "") + `\n\n${block}`;
}

/** Breakpoint-scoped style lines of a design prompt (#395): `- @media (max-width: 640px) padding: var(--space-2) (token --space-2)`. */
export interface MediaStyleEdit {
  /** `(max-width: 640px)`. */
  query: string;
  /** CSS properties (kebab-case) and values, in prompt order. */
  styles: Array<[string, string]>;
  /** The rule to edit, from `- @media (…) rule: <selector> in <file>`. */
  rule?: CssElementRule;
}

/** The `@media` lines of a design prompt (#395), one entry per query, in order of first appearance. */
export function parseMediaStyles(prompt: string): MediaStyleEdit[] {
  const out: MediaStyleEdit[] = [];
  const of = (query: string) => {
    let e = out.find((x) => normQuery(x.query) === normQuery(query));
    if (!e) out.push((e = { query, styles: [] }));
    return e;
  };
  for (const raw of prompt.split(/\r?\n/)) {
    const line = raw.trim();
    const rule = /^- @media (\(.+?\)) rule: (.+?) in (\S+)$/.exec(line);
    if (rule) {
      of(rule[1]!).rule = { selector: rule[2]!.trim(), file: rule[3]! };
      continue;
    }
    const m = /^- @media (\(.+?\)) ([a-z][a-z-]*): (.+?)((?: \((?:token [^)]*|off-system)\))*)$/.exec(line);
    if (!m || m[2] === "rule" || /["{};]/.test(m[3]!)) continue;
    of(m[1]!).styles.push([m[2]!, m[3]!.trim()]);
  }
  return out.filter((e) => e.styles.length);
}

// demo for #674 (throwaway draft PR, never merged)
