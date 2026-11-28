/**
 * Selection colours (#515): swap one colour for a design token in every style rule that
 * colours the selected element or its descendants, as one deterministic code edit.
 *
 * The canvas overlay knows which rules match elements inside the selection (it runs
 * `element.matches(selector)` on the live page and reads each rule's source file from
 * Vite's `data-vite-dev-id`), so the request names the rules to rewrite:
 *
 *   swapSelectionColour(root, {
 *     from: "--color-ink-muted",                      // a token, or a raw colour like `#5b6070` / `rgb(91, 96, 112)`
 *     to: "--color-ink",                              // always a token: written as `var(--color-ink)`
 *     rules: [{ file: "src/billing/InvoiceTable.css", selector: ".invoice-table th" }],
 *   })
 *
 * In each named rule (every rule of that file whose selector matches, after whitespace is
 * normalised, so `.a>.b` = `.a > .b`), every declaration value that uses `from` gets `to`
 * instead: `var(--from)` → `var(--to)` (fallbacks kept), and a raw colour literal that is the
 * same colour as `from` (hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`, `white`/`black`, compared as
 * RGBA because browsers serialise `#5b6070` as `rgb(91, 96, 112)`) → `var(--to)`. Custom
 * property definitions (`--x: …`) are never rewritten, and nothing outside the named rules
 * changes: a rule shared with elements outside the selection is only rewritten when the
 * caller names it (the UI asks the designer first).
 *
 * Refusals (`SelectionColourError`): `invalid` (bad request), `not-found` (a file is missing,
 * outside the root, or no named rule uses `from`).
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { assertInDesignerScope } from "../designer-scope.js";

export type SelectionColourRefusal = "invalid" | "not-found";

export class SelectionColourError extends Error {
  constructor(
    message: string,
    readonly reason: SelectionColourRefusal,
  ) {
    super(message);
    this.name = "SelectionColourError";
  }
}

/** One style rule to rewrite: its file (root-relative, or absolute inside the root) and selector. */
export interface ColourRule {
  file: string;
  selector: string;
}

export interface SelectionColourSwap {
  /** The colour to replace: a token (`--color-ink-muted`) or a raw colour (`#5b6070`, `rgb(91, 96, 112)`). */
  from: string;
  /** The token to use instead (`--color-ink`). */
  to: string;
  rules: ColourRule[];
}

export interface SelectionColourResult {
  /** Root-relative files that changed. */
  files: string[];
  diffs: FileDiff[];
  /** How many colour uses were rewritten. */
  count: number;
  /** The rules that had a use of `from` (file + normalised selector). */
  rewritten: ColourRule[];
}

const TOKEN = /^--[A-Za-z0-9_-]{1,64}$/;
const MAX_RULES = 200;

/** Selector text compared loosely: comments dropped, whitespace collapsed, none around combinators and commas. */
export function normalizeSelector(s: string): string {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([>+~,])\s*/g, "$1")
    .trim();
}

type Rgba = [number, number, number, number];

const NAMED: Record<string, Rgba> = { white: [255, 255, 255, 1], black: [0, 0, 0, 1] };

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/** A colour literal as RGBA (alpha rounded to 3 places), or null when it isn't one this module understands. */
export function parseColour(raw: string): Rgba | null {
  const v = raw.trim().toLowerCase();
  if (NAMED[v]) return NAMED[v]!;
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    const h = m[1]!;
    if (h.length === 3 || h.length === 4) {
      const [r, g, b, a] = [...h].map((c) => parseInt(c + c, 16));
      return [r!, g!, b!, a === undefined ? 1 : Math.round((a / 255) * 1000) / 1000];
    }
    if (h.length === 6 || h.length === 8) {
      const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
      return [n(0), n(2), n(4), h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1];
    }
    return null;
  }
  m = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(v);
  if (!m) return null;
  const parts = m[2]!.split(/\s*[,/]\s*|\s+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const alpha = (p: string | undefined) => (p === undefined ? 1 : p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p));
  const a = Math.round(alpha(parts[3]) * 1000) / 1000;
  if (m[1]!.startsWith("rgb")) {
    const ch = (p: string) => Math.round(p.endsWith("%") ? (parseFloat(p) * 255) / 100 : parseFloat(p));
    const rgb = parts.slice(0, 3).map(ch);
    if (rgb.some((x) => Number.isNaN(x)) || Number.isNaN(a)) return null;
    return [rgb[0]!, rgb[1]!, rgb[2]!, a];
  }
  const h = parseFloat(parts[0]!);
  const s = parseFloat(parts[1]!) / 100;
  const l = parseFloat(parts[2]!) / 100;
  if ([h, s, l, a].some((x) => Number.isNaN(x))) return null;
  return [...hslToRgb(((h % 360) + 360) % 360, s, l), a];
}

function sameColour(a: Rgba, b: Rgba): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && Math.abs(a[3] - b[3]) < 0.002;
}

/** Colour literals in a declaration value (hex, rgb/rgba/hsl/hsla functions, white/black). */
const COLOUR_LITERAL = /#[0-9a-fA-F]{3,8}(?![0-9A-Za-z_-])|\b(?:rgba?|hsla?)\([^()]*\)|(?<![A-Za-z0-9_-])(?:white|black)(?![A-Za-z0-9_-])/gi;

/** `value` with `from` replaced by `var(--to)` / `--to`; `n` = how many uses changed. */
export function replaceColourInValue(value: string, from: string, to: string): { value: string; n: number } {
  let n = 0;
  if (TOKEN.test(from)) {
    const esc = from.replace(/[-]/g, "\\-");
    const re = new RegExp(`(var\\(\\s*)${esc}(?![A-Za-z0-9_-])`, "g");
    const out = value.replace(re, (_m, pre: string) => {
      n++;
      return `${pre}${to}`;
    });
    return { value: out, n };
  }
  const want = parseColour(from);
  if (!want) return { value, n: 0 };
  // Literals inside a `var(…, fallback)` are left alone: the fallback isn't what renders.
  const inVar: Array<[number, number]> = [];
  for (let i = value.indexOf("var("); i >= 0; i = value.indexOf("var(", i + 1)) {
    let depth = 0;
    let j = i + 3;
    for (; j < value.length; j++) {
      if (value[j] === "(") depth++;
      else if (value[j] === ")" && --depth === 0) break;
    }
    inVar.push([i, j]);
  }
  const out = value.replace(COLOUR_LITERAL, (lit, offset: number) => {
    if (inVar.some(([a, b]) => offset > a && offset < b)) return lit;
    const got = parseColour(lit);
    if (!got || !sameColour(got, want)) return lit;
    n++;
    return `var(${to})`;
  });
  return { value: out, n };
}

/** Ranges of comments and quoted strings, skipped while scanning. */
function opaque(css: string): Uint8Array {
  const mask = new Uint8Array(css.length);
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const stop = end < 0 ? css.length : end + 2;
      mask.fill(1, i, stop);
      i = stop - 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
      mask.fill(1, i, Math.min(j + 1, css.length));
      i = j;
    }
  }
  return mask;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Rewrite `from` → `to` in the rules of `css` whose selector (normalised) is one of `selectors`.
 * Only declaration values change; formatting, comments and other rules stay byte for byte.
 */
export function rewriteRuleColours(css: string, selectors: readonly string[], from: string, to: string): { code: string; count: number; matched: string[] } {
  const want = new Set(selectors.map(normalizeSelector));
  const mask = opaque(css);
  const edits: Edit[] = [];
  const matched = new Set<string>();
  let count = 0;
  let preludeStart = 0;
  for (let i = 0; i < css.length; i++) {
    if (mask[i]) continue;
    const ch = css[i];
    if (ch === ";" || ch === "}") {
      preludeStart = i + 1;
      continue;
    }
    if (ch !== "{") continue;
    const prelude = normalizeSelector(css.slice(preludeStart, i));
    preludeStart = i + 1;
    if (prelude.startsWith("@")) continue; // a group rule (@media, @supports, @layer): scan inside it
    // The block's end, and whether it nests other blocks (CSS nesting: leave nested rules to the scan).
    let depth = 0;
    let close = -1;
    for (let j = i + 1; j < css.length; j++) {
      if (mask[j]) continue;
      if (css[j] === "{") depth++;
      else if (css[j] === "}") {
        if (depth === 0) {
          close = j;
          break;
        }
        depth--;
      }
    }
    if (close < 0) break;
    if (!want.has(prelude)) continue;
    // Declarations of this block at its own depth.
    let d = 0;
    let declStart = i + 1;
    let paren = 0;
    for (let j = i + 1; j <= close; j++) {
      if (mask[j]) continue;
      const c = css[j];
      if (c === "(") paren++;
      else if (c === ")") paren--;
      else if (c === "{") d++;
      else if (c === "}" && j < close) {
        d--;
        declStart = j + 1;
      } else if (d === 0 && paren <= 0 && (c === ";" || j === close)) {
        const decl = css.slice(declStart, j);
        const colon = decl.indexOf(":");
        if (colon > 0) {
          const prop = decl.slice(0, colon).replace(/\/\*[\s\S]*?\*\//g, "").trim();
          if (prop && !prop.startsWith("--") && !/[{}]/.test(decl)) {
            const vStart = declStart + colon + 1;
            const r = replaceColourInValue(css.slice(vStart, j), from, to);
            if (r.n) {
              edits.push({ start: vStart, end: j, text: r.value });
              count += r.n;
              matched.add(prelude);
            }
          }
        }
        declStart = j + 1;
      }
    }
  }
  let code = css;
  for (const e of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end);
  return { code, count, matched: [...matched] };
}

/** Validate a swap request from JSON. */
export function parseSelectionColourSwap(raw: unknown): SelectionColourSwap {
  const bad = (m: string) => new SelectionColourError(m, "invalid");
  if (!raw || typeof raw !== "object") throw bad("Body must be a JSON object");
  const r = raw as Record<string, unknown>;
  const from = typeof r.from === "string" ? r.from.trim() : "";
  const to = typeof r.to === "string" ? r.to.trim() : "";
  if (!from || from.length > 80 || (!TOKEN.test(from) && !parseColour(from))) throw bad("from must be a token (--name) or a colour (#hex, rgb(), hsl())");
  if (!TOKEN.test(to)) throw bad("to must be a token name like --color-ink");
  if (from === to) throw bad("from and to are the same token");
  if (!Array.isArray(r.rules) || !r.rules.length) throw bad("rules must list at least one { file, selector }");
  if (r.rules.length > MAX_RULES) throw bad(`At most ${MAX_RULES} rules`);
  const rules: ColourRule[] = r.rules.map((x) => {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.file !== "string" || typeof o.selector !== "string" || !o.file || !o.selector || o.selector.length > 1000) throw bad("each rule must be { file, selector }");
    return { file: o.file, selector: o.selector };
  });
  return { from, to, rules };
}

/** The root-relative POSIX path of a rule's file (Vite gives absolute paths, maybe with a `?query`). */
function relFile(root: string, file: string): string {
  const clean = file.replace(/[?#].*$/, "");
  const rel = path.isAbsolute(clean) ? path.relative(path.resolve(root), clean) : clean;
  return rel.split(path.sep).join("/");
}

/** Plan and write the swap: one atomic write per changed file. */
export async function swapSelectionColour(root: string, req: SelectionColourSwap): Promise<SelectionColourResult> {
  const byFile = new Map<string, string[]>();
  for (const r of req.rules) {
    const rel = relFile(root, r.file);
    byFile.set(rel, [...(byFile.get(rel) ?? []), r.selector]);
  }
  const writes: Array<{ file: string; abs: string; before: string; after: string }> = [];
  const rewritten: ColourRule[] = [];
  let count = 0;
  for (const [file, selectors] of byFile) {
    let abs: string;
    try {
      abs = resolveInsideRoot(root, file);
    } catch {
      throw new SelectionColourError(`${file} is outside the project`, "not-found");
    }
    let before: string;
    try {
      before = await readFile(abs, "utf8");
    } catch {
      throw new SelectionColourError(`Can't read ${file}; reload the app and try again.`, "not-found");
    }
    const r = rewriteRuleColours(before, selectors, req.from, req.to);
    if (!r.count) continue;
    count += r.count;
    for (const s of r.matched) rewritten.push({ file, selector: s });
    writes.push({ file, abs, before, after: r.code });
  }
  if (!writes.length) throw new SelectionColourError(`No rule in the selection uses ${req.from} in its source any more; reload the app and try again.`, "not-found");
  assertInDesignerScope(root, writes.map((w) => w.abs));
  for (const w of writes) await writeFileAtomic(w.abs, w.after);
  const dir = await mkdtemp(join(tmpdir(), "inspa-colours-diff-"));
  const diffs: FileDiff[] = [];
  try {
    for (const w of writes) {
      try {
        diffs.push(await buildFileDiff(dir, w.file, Buffer.from(w.before), Buffer.from(w.after)));
      } catch {
        diffs.push({ file: w.file, status: "modified", diff: "", added: 0, removed: 0 });
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { files: writes.map((w) => w.file), diffs, count, rewritten };
}

/** History / session text for a swap. */
export function selectionColourPrompt(req: Pick<SelectionColourSwap, "from" | "to">, res: Pick<SelectionColourResult, "count" | "rewritten">): string {
  const rules = res.rewritten.length;
  return `Selection colours: ${req.from} → var(${req.to}) (${res.count} use${res.count === 1 ? "" : "s"} in ${rules} rule${rules === 1 ? "" : "s"})`;
}
