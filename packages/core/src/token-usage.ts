/**
 * Where each token is used (TK-3, #1608): files, components and screens per token, for Tailwind v4 `@theme`,
 * CSS custom properties and token JSON. The shapes are @inspa/protocol's `TokenUsage` and `TokenUsageCounts`.
 *
 * A use is a CSS `var(--x)`, a Tailwind utility class generated from a v4 `@theme` token (`bg-accent`, `p-4`,
 * `rounded-lg`) or an arbitrary value naming one (`bg-[--x]`, `bg-(--x)`), or a JS/TS read of an imported token JSON
 * key (`tokens["color-accent"]`, `tokens.color.accent`). Uses are counted per line: a line that uses a token twice is
 * one use, so the count matches a grep.
 *
 * Each use is mapped to its component (the enclosing component; for a stylesheet, the component file that imports it)
 * and to the routes that draw its file: SR-1's route map (`discoverRoutes`: each route's page and layout files), walked
 * up the project's relative imports.
 *
 * Incremental: what each file holds (its var refs, class-like words, JSON reads and imports) is kept per root and
 * re-read only when the file's mtime or size changes, so an HMR save re-reads one file. Token names are resolved
 * against the current token set at query time, which is cheap.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { TokenUsage, TokenUsageCounts, TokenUse } from "@inspa/protocol";
import { discoverTokens, findEnclosingComponent, loadConfig, walkProjectFiles } from "./context.js";
import { discoverRoutes } from "./routes.js";
import { isTailwindV4Css } from "./tailwind-tokens.js";

const SCRIPT_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);
const MARKUP_EXT = new Set([".vue", ".svelte", ".astro", ".html", ".mdx"]);
const STYLE_EXT = new Set([".css", ".scss", ".sass", ".less", ".pcss", ".styl"]);
const SKIP_FILES = new Set(["package.json", "package-lock.json", "tsconfig.json", "inspa.config.json"]);
const TEST_FILE = /(?:\.test|\.spec|\.stories)\.[^.]+$|(?:^|\/)__tests__\//;
const MAX_FILE_BYTES = 512 * 1024;
const RESOLVE_EXT = [".tsx", ".ts", ".jsx", ".js", ".mts", ".mjs", ".css", ".scss", ".json"];

/** Default cap on `uses` in one answer; `total` still counts all. */
export const MAX_TOKEN_USES = 500;

interface RawFile {
  rel: string;
  kind: "script" | "markup" | "style" | "json";
  /** `var(--x)` names and the line. */
  vars: Array<{ name: string; line: number }>;
  /** Class-like words (`bg-accent`, `hover:p-4`, `bg-[--x]`) and the line. */
  words: Array<{ word: string; line: number }>;
  /** Member reads on an imported `.json` binding: the resolved json file, the key path, the line. */
  jsonReads: Array<{ json: string; keys: string[]; line: number }>;
  /** Relative imports, resolved to root-relative paths. */
  imports: string[];
  /** The enclosing component per line, filled on demand (scripts only). */
  lines?: string[];
}

interface FileEntry {
  mtimeMs: number;
  size: number;
  raw: RawFile;
}

interface RootIndex {
  files: Map<string, FileEntry>;
  /** How many times a file was read and indexed (for tests: an HMR save re-reads one file). */
  reads: number;
  /** Route map built for this generation of files; dropped when any file changes. */
  routes?: Map<string, string[]>;
  importers?: Map<string, string[]>;
}

const indexes = new Map<string, RootIndex>();

/** Forget the cached index (one root, or all). */
export function clearTokenUsageCache(root?: string): void {
  if (root) indexes.delete(path.resolve(root));
  else indexes.clear();
}

/** How many files the usage index of `root` has read so far (0 before the first query). */
export function tokenUsageFileReads(root: string): number {
  return indexes.get(path.resolve(root))?.reads ?? 0;
}

const toPosix = (p: string) => p.split(path.sep).join("/");

function kindOf(base: string): RawFile["kind"] | undefined {
  const ext = path.extname(base).toLowerCase();
  if (SCRIPT_EXT.has(ext)) return "script";
  if (MARKUP_EXT.has(ext)) return "markup";
  if (STYLE_EXT.has(ext)) return "style";
  if (ext === ".json") return "json";
  return undefined;
}

function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

function lineAt(starts: number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function resolveImport(root: string, fromRel: string, spec: string): string | undefined {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return undefined;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec.split("?")[0]!));
  if (base.startsWith("../")) return undefined;
  const candidates = [base, ...RESOLVE_EXT.map((e) => base + e), ...RESOLVE_EXT.map((e) => `${base}/index${e}`)];
  // `./x.js` written for a `.ts` file (NodeNext style).
  const m = /^(.*)\.(?:js|jsx|mjs)$/.exec(base);
  if (m) candidates.push(`${m[1]}.ts`, `${m[1]}.tsx`, `${m[1]}.mts`);
  for (const c of candidates) {
    try {
      if (statSync(path.join(root, c)).isFile()) return c;
    } catch {
      /* next */
    }
  }
  return undefined;
}

const VAR_RE = /var\(\s*(--[A-Za-z0-9_-]+)/g;
const WORD_RE = /[A-Za-z0-9_:!@*&=.%#/\-[\]()]+/g;
const IMPORT_RE =
  /(?:import\s+(?:[\w$*{}\s,]+?\s+from\s+)?|export\s+[\w$*{}\s,]+?\s+from\s+|import\(\s*|require\(\s*|@import\s+(?:url\(\s*)?)["']([^"']+)["']/g;
const JSON_IMPORT_RE =
  /import\s+(?:([A-Za-z_$][\w$]*)|\*\s+as\s+([A-Za-z_$][\w$]*))\s+from\s+["']([^"']+\.json)["']|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*["']([^"']+\.json)["']\s*\)/g;

function extract(root: string, rel: string, text: string, kind: RawFile["kind"]): RawFile {
  const starts = lineStarts(text);
  const raw: RawFile = { rel, kind, vars: [], words: [], jsonReads: [], imports: [] };
  const noComments = kind === "style" ? text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")) : text;
  for (const m of noComments.matchAll(VAR_RE)) raw.vars.push({ name: m[1]!, line: lineAt(starts, m.index!) });
  if (kind === "json") return raw;
  for (const m of noComments.matchAll(IMPORT_RE)) {
    const r = resolveImport(root, rel, m[1]!);
    if (r && !raw.imports.includes(r)) raw.imports.push(r);
  }
  if (kind === "style") {
    // Only `@apply` lines hold utility classes in a stylesheet.
    for (const m of noComments.matchAll(/@apply\s+([^;]+);?/g)) {
      const line = lineAt(starts, m.index!);
      for (const w of m[1]!.matchAll(WORD_RE)) if (w[0].includes("-")) raw.words.push({ word: w[0], line });
    }
    return raw;
  }
  for (const m of text.matchAll(WORD_RE)) {
    const w = m[0];
    if (w.includes("-") && /[a-z]/.test(w) && !w.startsWith("--") && w.length <= 120) raw.words.push({ word: w, line: lineAt(starts, m.index!) });
  }
  if (kind === "script") {
    for (const m of text.matchAll(JSON_IMPORT_RE)) {
      const binding = m[1] ?? m[2] ?? m[4];
      const spec = m[3] ?? m[5];
      const json = binding && spec ? resolveImport(root, rel, spec) : undefined;
      if (!binding || !json) continue;
      const chain = new RegExp(`(?<![\\w$.])${binding.replace(/\$/g, "\\$")}((?:\\??\\.[A-Za-z_$][\\w$-]*|\\[\\s*["'][^"'\\]]+["']\\s*\\])+)`, "g");
      for (const c of text.matchAll(chain)) {
        const keys = [...c[1]!.matchAll(/\.([A-Za-z_$][\w$-]*)|\[\s*["']([^"']+)["']\s*\]/g)].map((k) => (k[1] ?? k[2])!);
        if (keys.length) raw.jsonReads.push({ json, keys, line: lineAt(starts, c.index!) });
      }
    }
    raw.lines = text.split(/\r?\n/);
  }
  return raw;
}

/** Bring the root's index up to date: re-read only new or changed files. */
function refresh(root: string): RootIndex {
  let idx = indexes.get(root);
  if (!idx) {
    idx = { files: new Map(), reads: 0 };
    indexes.set(root, idx);
  }
  const seen = new Set<string>();
  let changed = false;
  for (const abs of walkProjectFiles(root)) {
    const base = path.basename(abs);
    const kind = kindOf(base);
    if (!kind || SKIP_FILES.has(base)) continue;
    const rel = toPosix(path.relative(root, abs));
    if (TEST_FILE.test(rel)) continue;
    let st: { mtimeMs: number; size: number };
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.size > MAX_FILE_BYTES) continue;
    seen.add(abs);
    const prev = idx.files.get(abs);
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) continue;
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    idx.files.set(abs, { mtimeMs: st.mtimeMs, size: st.size, raw: extract(root, rel, text, kind) });
    idx.reads++;
    changed = true;
  }
  for (const abs of [...idx.files.keys()]) {
    if (!seen.has(abs)) {
      idx.files.delete(abs);
      changed = true;
    }
  }
  if (changed) {
    idx.routes = undefined;
    idx.importers = undefined;
  }
  return idx;
}

// ---- Tailwind v4: utility class → theme token --------------------------------------------------------------------

const SIDES = ["", "-x", "-y", "-t", "-r", "-b", "-l", "-s", "-e"];
const COLOR_PREFIXES = [
  "bg",
  "text",
  ...SIDES.map((s) => `border${s}`),
  "ring",
  "ring-offset",
  "outline",
  "fill",
  "stroke",
  "decoration",
  "accent",
  "caret",
  "from",
  "via",
  "to",
  "shadow",
  "inset-shadow",
  "drop-shadow",
  "divide",
  "placeholder",
];
const SPACING_PREFIXES = [
  "p",
  "px",
  "py",
  "pt",
  "pr",
  "pb",
  "pl",
  "ps",
  "pe",
  "m",
  "mx",
  "my",
  "mt",
  "mr",
  "mb",
  "ml",
  "ms",
  "me",
  "gap",
  "gap-x",
  "gap-y",
  "space-x",
  "space-y",
  "w",
  "h",
  "size",
  "min-w",
  "min-h",
  "max-w",
  "max-h",
  "inset",
  "inset-x",
  "inset-y",
  "top",
  "right",
  "bottom",
  "left",
  "start",
  "end",
  "translate-x",
  "translate-y",
  "scroll-m",
  "scroll-p",
  "indent",
  "basis",
];
const RADIUS_PREFIXES = ["rounded", ...["t", "r", "b", "l", "tl", "tr", "br", "bl", "s", "e", "ss", "se", "es", "ee"].map((s) => `rounded-${s}`)];
const NAMESPACE_PREFIXES: Array<[string, string[]]> = [
  ["color", COLOR_PREFIXES],
  ["spacing", SPACING_PREFIXES],
  ["radius", RADIUS_PREFIXES],
  ["text", ["text"]],
  ["font-weight", ["font"]],
  ["font", ["font"]],
  ["shadow", ["shadow"]],
];

/** The class → token table for the project's Tailwind theme tokens. */
function utilityTable(themeTokens: readonly string[]): { exact: Map<string, string>; spacingBase: boolean } {
  const exact = new Map<string, string>();
  let spacingBase = false;
  for (const t of themeTokens) {
    if (t === "--spacing") {
      spacingBase = true;
      continue;
    }
    for (const [ns, prefixes] of NAMESPACE_PREFIXES) {
      if (!t.startsWith(`--${ns}-`)) continue;
      const key = t.slice(ns.length + 3);
      if (!key || key.includes("--")) break; // `--text-lg--line-height` is not a utility of its own
      for (const p of prefixes) if (!exact.has(`${p}-${key}`)) exact.set(`${p}-${key}`, t);
      break;
    }
  }
  return { exact, spacingBase };
}

const SPACING_SET = new Set(SPACING_PREFIXES);

/** The theme tokens a class-like word uses (variants, `!`, negative and `/opacity` stripped). */
function tokensOfWord(word: string, table: ReturnType<typeof utilityTable>, known: Set<string>): string[] {
  const out: string[] = [];
  // Arbitrary values naming a custom property: `bg-[--x]`, `bg-(--x)`, `bg-[var(--x)]`, `[--x:1px]` is a declaration.
  for (const m of word.matchAll(/-[[(](?:var\()?(--[A-Za-z0-9_-]+)/g)) if (known.has(m[1]!)) out.push(m[1]!);
  let base = word.replace(/^(?:[A-Za-z0-9_@*&=.-]+(?:-\[[^\]]*\])?:)+/, "");
  base = base.replace(/^!|!$/g, "").replace(/^-/, "");
  base = base.replace(/\/(?:\d+|\[[^\]]*\])$/, "");
  const hit = table.exact.get(base);
  if (hit) out.push(hit);
  else if (table.spacingBase) {
    const m = /^(.+)-(\d+(?:\.\d+)?)$/.exec(base);
    if (m && SPACING_SET.has(m[1]!)) out.push("--spacing");
  }
  return out;
}

// ---- Components and routes ---------------------------------------------------------------------------------------

function componentName(rel: string): string | undefined {
  const stem = path.posix.basename(rel).replace(/\.[^.]+$/, "");
  return /^[A-Z][A-Za-z0-9_]*$/.test(stem) ? stem : undefined;
}

function buildRoutes(root: string, idx: RootIndex): { routes: Map<string, string[]>; importers: Map<string, string[]> } {
  if (idx.routes && idx.importers) return { routes: idx.routes, importers: idx.importers };
  const importers = new Map<string, string[]>();
  for (const { raw } of idx.files.values()) {
    for (const imp of raw.imports) {
      const list = importers.get(imp) ?? [];
      list.push(raw.rel);
      importers.set(imp, list);
    }
  }
  const routes = new Map<string, string[]>();
  const add = (file: string, route: string) => {
    const list = routes.get(file) ?? [];
    if (!list.includes(route)) list.push(route);
    routes.set(file, list);
  };
  try {
    for (const r of discoverRoutes(root).routes) {
      if (r.page) add(r.page.file, r.path);
      for (const l of r.layouts ?? []) add(l, r.path);
    }
  } catch {
    /* no route map: uses carry no route */
  }
  idx.routes = routes;
  idx.importers = importers;
  return { routes, importers };
}

/** The routes that draw `rel`: the routes of every page or layout file that imports it, directly or not. */
function routesOf(rel: string, map: { routes: Map<string, string[]>; importers: Map<string, string[]> }, memo: Map<string, string[]>): string[] {
  const cached = memo.get(rel);
  if (cached) return cached;
  const out = new Set<string>();
  const seen = new Set<string>([rel]);
  const queue = [rel];
  while (queue.length && seen.size < 2000) {
    const f = queue.shift()!;
    for (const r of map.routes.get(f) ?? []) out.add(r);
    for (const g of map.importers.get(f) ?? []) {
      if (seen.has(g)) continue;
      seen.add(g);
      queue.push(g);
    }
  }
  const list = [...out].sort();
  memo.set(rel, list);
  return list;
}

function componentOf(raw: RawFile, line: number, importers: Map<string, string[]>): string | undefined {
  if (raw.kind === "script" && raw.lines) return findEnclosingComponent(raw.lines, line)?.name ?? componentName(raw.rel);
  if (raw.kind === "style") {
    for (const g of importers.get(raw.rel) ?? []) {
      const c = componentName(g);
      if (c) return c;
    }
    return undefined;
  }
  return componentName(raw.rel);
}

// ---- The index ---------------------------------------------------------------------------------------------------

interface Located {
  raw: RawFile;
  line: number;
}

interface UsageIndex {
  /** Every token the project defines. */
  tokens: string[];
  /** token → (file:line → use), one per line. */
  uses: Map<string, Map<string, Located>>;
  map: { routes: Map<string, string[]>; importers: Map<string, string[]> };
}

function buildIndex(rootIn: string): UsageIndex {
  const root = path.resolve(rootIn);
  const set = discoverTokens(root, loadConfig(root));
  const known = new Set(set.tokens.map((t) => t.name));
  const tokenFiles = new Set(set.files.map(toPosix));
  // Tailwind theme tokens: those declared in a v4 stylesheet.
  const twFiles = new Set<string>();
  for (const f of new Set(set.tokens.map((t) => t.file))) {
    if (!/\.css$/i.test(f)) continue;
    try {
      if (isTailwindV4Css(readFileSync(path.join(root, f), "utf8"))) twFiles.add(f);
    } catch {
      /* skip */
    }
  }
  const table = utilityTable(set.tokens.filter((t) => twFiles.has(t.file)).map((t) => t.name));
  const jsonTokenFiles = new Set([...tokenFiles].filter((f) => f.endsWith(".json")));
  const idx = refresh(root);
  const uses = new Map<string, Map<string, Located>>();
  const put = (token: string, raw: RawFile, line: number) => {
    if (!known.has(token)) return;
    let m = uses.get(token);
    if (!m) uses.set(token, (m = new Map()));
    const key = `${raw.rel}:${line}`;
    if (!m.has(key)) m.set(key, { raw, line });
  };
  for (const { raw } of idx.files.values()) {
    for (const v of raw.vars) put(v.name, raw, v.line);
    if (table.exact.size || table.spacingBase) for (const w of raw.words) for (const t of tokensOfWord(w.word, table, known)) put(t, raw, w.line);
    else for (const w of raw.words) for (const m of w.word.matchAll(/-[[(](?:var\()?(--[A-Za-z0-9_-]+)/g)) put(m[1]!, raw, w.line);
    for (const r of raw.jsonReads) {
      if (!jsonTokenFiles.has(r.json)) continue;
      const keys = r.keys[r.keys.length - 1] === "value" || r.keys[r.keys.length - 1] === "$value" ? r.keys.slice(0, -1) : r.keys;
      put(`--${keys.join("-")}`, raw, r.line);
    }
  }
  return { tokens: [...known], uses, map: buildRoutes(root, idx) };
}

/** `GET /api/tokens/usage?token=`: every use of one token (at most `max` in `uses`; `total` counts all). */
export function tokenUsage(root: string, token: string, max = MAX_TOKEN_USES): TokenUsage {
  const index = buildIndex(root);
  const found = [...(index.uses.get(token)?.values() ?? [])].sort((a, b) => a.raw.rel.localeCompare(b.raw.rel) || a.line - b.line);
  const memo = new Map<string, string[]>();
  const uses: TokenUse[] = found.slice(0, max).map(({ raw, line }) => {
    const component = componentOf(raw, line, index.map.importers);
    const route = routesOf(raw.rel, index.map, memo);
    return { file: raw.rel, line, ...(component ? { component } : {}), ...(route.length ? { route } : {}) };
  });
  return { token, uses, total: found.length };
}

/** `GET /api/tokens/usage`: use counts for every token the project defines, unused ones with `count: 0`. */
export function tokenUsageCounts(root: string): TokenUsageCounts {
  const t0 = performance.now();
  const index = buildIndex(root);
  const tokens = index.tokens.map((token) => ({ token, count: index.uses.get(token)?.size ?? 0 }));
  tokens.sort((a, b) => b.count - a.count || a.token.localeCompare(b.token));
  return { tokens, ms: Math.round((performance.now() - t0) * 10) / 10 };
}
