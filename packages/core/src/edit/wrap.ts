/**
 * Wrap in stack (#367): wrap 2+ selected sibling JSX elements in one flex container, like
 * Figma's "Add auto layout" (Shift+A). No agent: a deterministic, formatting-preserving splice
 * of the source file.
 *
 *   wrapJsxSiblings(code, "src/Page.tsx", [{ line: 12, column: 9 }, { line: 13, column: 9 }], {
 *     direction: "row", gap: { name: "--space-2", px: 8 },
 *   })
 *     → { code, line, column, tag: "div", count: 2 }
 *
 * - The elements must share one JSX parent (an element or a fragment) in one file. Text,
 *   `{expressions}` and comments between them move into the container with them, in source
 *   order; another JSX element between them that isn't selected refuses (`not-adjacent`).
 * - The container is the repo's own layout primitive when the component catalog has one
 *   (`Stack`, `Flex`, `HStack`/`VStack`, a `Box` with flex props, see {@link pickLayoutPrimitive}),
 *   imported if the file doesn't import it yet; otherwise a `<div style={{ display: "flex", … }}>`.
 * - `gap` is the nearest spacing token ({@link nearestSpaceToken}), as `var(--space-2)` (or the
 *   primitive's own value form, e.g. `gap="2"` / `gap={2}`).
 * - When the first element starts its own line, the container gets its own lines and the
 *   wrapped code is indented one level (tabs or spaces, as the file already does); otherwise
 *   it is wrapped inline. Lines inside a multi-line template literal are never re-indented.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import ts = require("typescript");
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { lineStart, scriptKind } from "./move.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type WrapDirection = "row" | "column";

export type WrapRefusal = "invalid" | "not-found" | "too-few" | "different-files" | "not-siblings" | "not-adjacent";

/** Thrown when the selection can't be wrapped; `reason` says why, `message` is for the designer. */
export class WrapError extends Error {
  readonly reason: WrapRefusal;
  constructor(reason: WrapRefusal, message: string) {
    super(message);
    this.name = "WrapError";
    this.reason = reason;
  }
}

/** A catalog component as {@link pickLayoutPrimitive} needs it (a subset of `CatalogComponent`). */
export interface PrimitiveCandidate {
  name: string;
  /** Relative to root (POSIX). */
  file: string;
  props: Array<{ name: string; type: string; values?: string[] }>;
}

/** The layout primitive to wrap with, and how to spell its direction and gap. */
export interface LayoutPrimitive {
  /** The tag to write, e.g. `Stack`, `HStack`. */
  name: string;
  file: string;
  kind: "stack" | "flex" | "hvstack" | "box";
  /** Attributes to write before the gap, e.g. `direction="row"`. */
  attrs: string[];
  /** The gap prop and how its value is written, when the primitive has one. */
  gapProp?: { name: string; type: string; values?: string[] };
}

/** A spacing token the gap can use. */
export interface SpaceToken {
  /** The custom property, e.g. `--space-2`. */
  name: string;
  px: number;
}

export interface WrapOptions {
  direction: WrapDirection;
  /** The gap token (or a raw px value when the repo has no spacing tokens). Omitted: no gap. */
  gap?: SpaceToken | { px: number };
  /** The repo's layout primitive; omitted: a `<div>` with inline flex styles. */
  primitive?: LayoutPrimitive;
}

export interface WrapResult {
  code: string;
  /** Where the new container's opening tag starts (1-based), i.e. its `data-inspa-src`. */
  line: number;
  column: number;
  /** The container tag, e.g. `div` or `Stack`. */
  tag: string;
  /** How many elements were wrapped. */
  count: number;
}

const toPx = (value: string): number | undefined => {
  const v = value.trim();
  let m = /^(-?\d*\.?\d+)px$/i.exec(v);
  if (m) return Number(m[1]);
  m = /^(-?\d*\.?\d+)r?em$/i.exec(v);
  if (m) return Number(m[1]) * 16;
  m = /^(-?\d*\.?\d+)$/.exec(v);
  if (m) return Number(m[1]);
  return undefined;
};

const SPACE_NAME = /^--(?:[\w-]*-)?(?:space|spacing|gap|gutter|size-space)(?:-[\w-]+)?$/i;

/**
 * The spacing tokens (`--space-*`, `--spacing-*`, `--gap-*`, …) with a px-like value, then the
 * one nearest to `px` (ties pick the smaller). Undefined when the repo has none.
 */
export function nearestSpaceToken(tokens: ReadonlyArray<{ name: string; value: string }>, px: number): SpaceToken | undefined {
  let best: SpaceToken | undefined;
  for (const t of tokens) {
    if (!SPACE_NAME.test(t.name)) continue;
    const v = toPx(t.value);
    if (v === undefined || v < 0) continue;
    const d = Math.abs(v - px);
    const bd = best ? Math.abs(best.px - px) : Infinity;
    if (d < bd || (d === bd && best && v < best.px)) best = { name: t.name, px: v };
  }
  return best;
}

/**
 * Row or column, and the gap in px, from the elements' current rects: a row when they spread
 * further horizontally than vertically. The gap is the median space between neighbours along
 * that axis (never negative).
 */
export function layoutFromRects(rects: ReadonlyArray<{ x: number; y: number; width: number; height: number }>): {
  direction: WrapDirection;
  gap: number;
} {
  if (rects.length < 2) return { direction: "column", gap: 0 };
  const cx = rects.map((r) => r.x + r.width / 2);
  const cy = rects.map((r) => r.y + r.height / 2);
  const spread = (a: number[]) => Math.max(...a) - Math.min(...a);
  const direction: WrapDirection = spread(cx) > spread(cy) ? "row" : "column";
  const sorted = [...rects].sort((a, b) => (direction === "row" ? a.x - b.x : a.y - b.y));
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i - 1]!;
    const n = sorted[i]!;
    gaps.push(Math.max(0, direction === "row" ? n.x - (p.x + p.width) : n.y - (p.y + p.height)));
  }
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const gap = gaps.length % 2 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
  return { direction, gap: Math.round(gap) };
}

function directionAttr(c: PrimitiveCandidate, direction: WrapDirection): string | undefined {
  const p = c.props.find((x) => x.name === "direction" || x.name === "flexDirection");
  if (!p) return undefined;
  const values = p.values ?? [];
  const pick = (row: string, column: string) => (values.includes(row) && values.includes(column) ? (direction === "row" ? row : column) : undefined);
  const v = pick("row", "column") ?? pick("horizontal", "vertical") ?? pick("x", "y") ?? (values.length ? undefined : direction);
  return v ? `${p.name}="${v}"` : undefined;
}

/**
 * The repo's own layout primitive for this direction, from its component catalog: `Stack`, then
 * `Flex`, then `HStack`/`VStack`, then a `Box` with flex props (`display` or a direction prop).
 * Undefined: wrap with a plain `<div>`.
 */
export function pickLayoutPrimitive(catalog: ReadonlyArray<PrimitiveCandidate>, direction: WrapDirection): LayoutPrimitive | undefined {
  const byName = (n: string) => catalog.find((c) => c.name === n);
  const gapOf = (c: PrimitiveCandidate) => c.props.find((p) => p.name === "gap" || p.name === "spacing");
  const make = (c: PrimitiveCandidate, kind: LayoutPrimitive["kind"], attrs: string[]): LayoutPrimitive => {
    const g = gapOf(c);
    return { name: c.name, file: c.file, kind, attrs, ...(g ? { gapProp: { name: g.name, type: g.type, ...(g.values ? { values: g.values } : {}) } } : {}) };
  };
  for (const [n, kind] of [
    ["Stack", "stack"],
    ["Flex", "flex"],
  ] as const) {
    const c = byName(n);
    if (!c) continue;
    const dir = directionAttr(c, direction);
    // A Stack without a direction prop only stacks vertically.
    if (!dir && direction === "row" && kind === "stack") continue;
    return make(c, kind, dir ? [dir] : []);
  }
  const hv = byName(direction === "row" ? "HStack" : "VStack");
  if (hv) return make(hv, "hvstack", []);
  const box = byName("Box");
  if (box) {
    const display = box.props.some((p) => p.name === "display");
    const dir = directionAttr(box, direction);
    if (display || dir) return make(box, "box", [...(display ? ['display="flex"'] : []), ...(dir ? [dir] : [])]);
  }
  return undefined;
}

function gapAttr(prim: LayoutPrimitive, gap: WrapOptions["gap"]): string | undefined {
  const p = prim.gapProp;
  if (!p || !gap) return undefined;
  const token = "name" in gap ? gap : undefined;
  if (p.values?.length) {
    if (!token) return undefined;
    const bare = token.name.replace(/^--/, "");
    const suffix = bare.replace(/^.*?(?:space|spacing|gap|gutter)-?/i, "");
    const v = p.values.find((x) => x === suffix || x === bare || x === token.name);
    if (v === undefined) return undefined;
    return /^\d+(\.\d+)?$/.test(v) && !/string|["']/.test(p.type) ? `${p.name}={${v}}` : `${p.name}="${v}"`;
  }
  if (/\bnumber\b/.test(p.type) && !/\bstring\b/.test(p.type)) return `${p.name}={${gap.px}}`;
  return `${p.name}="${token ? `var(${token.name})` : `${gap.px}px`}"`;
}

function openTag(opts: WrapOptions): { open: string; close: string; tag: string } {
  const prim = opts.primitive;
  if (prim) {
    const attrs = [...prim.attrs];
    const g = gapAttr(prim, opts.gap);
    if (g) attrs.push(g);
    return { open: `<${prim.name}${attrs.length ? " " + attrs.join(" ") : ""}>`, close: `</${prim.name}>`, tag: prim.name };
  }
  const style = [`display: "flex"`, `flexDirection: "${opts.direction}"`];
  if (opts.gap) style.push(`gap: ${"name" in opts.gap ? `"var(${opts.gap.name})"` : `"${opts.gap.px}px"`}`);
  return { open: `<div style={{ ${style.join(", ")} }}>`, close: `</div>`, tag: "div" };
}

type El = ts.JsxElement | ts.JsxSelfClosingElement;

/** The text before `pos` on its line (the JSX range helpers come from #340's move.ts). */
const linePrefix = (code: string, pos: number) => code.slice(lineStart(code, pos), pos);

/** Where `import { name } from "…"` for the primitive goes, and the text to insert (empty when already imported). */
function importEdit(sf: ts.SourceFile, code: string, file: string, prim: LayoutPrimitive): { at: number; text: string } {
  let lastImport: ts.ImportDeclaration | undefined;
  let jsExt = false;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st)) continue;
    lastImport = st;
    const spec = (st.moduleSpecifier as ts.StringLiteral).text;
    if (spec.startsWith(".") && /\.js$/.test(spec)) jsExt = true;
    const named = st.importClause?.namedBindings;
    if (named && ts.isNamedImports(named) && named.elements.some((e) => e.name.text === prim.name)) return { at: 0, text: "" };
    if (st.importClause?.name?.text === prim.name) return { at: 0, text: "" };
  }
  let rel = posix.relative(posix.dirname(file), prim.file).replace(/\.(tsx|jsx|ts|js)$/, "");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  const quote = lastImport && code[(lastImport.moduleSpecifier as ts.StringLiteral).getStart(sf)] === "'" ? "'" : '"';
  const semi = lastImport ? code.slice(0, lastImport.getEnd()).trimEnd().endsWith(";") : true;
  const line = `import { ${prim.name} } from ${quote}${rel}${jsExt ? ".js" : ""}${quote}${semi ? ";" : ""}`;
  if (lastImport) return { at: lastImport.getEnd(), text: `\n${line}` };
  return { at: 0, text: `${line}\n` };
}

/**
 * Wrap the JSX elements starting at `locs` (1-based line/column of each opening tag) in one
 * container. See the module comment for the rules. Throws {@link WrapError}.
 */
export function wrapJsxSiblings(code: string, file: string, locs: ReadonlyArray<{ line: number; column?: number }>, opts: WrapOptions): WrapResult {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const els: El[] = [];
  for (const l of locs) {
    const el = findJsxElement(sf, l.line, l.column ?? 1);
    if (!el)
      throw new WrapError("not-found", `No JSX element starts at ${file}:${l.line}:${l.column ?? 1}; the file may have changed. Reload the app and try again.`);
    if (!els.includes(el)) els.push(el);
  }
  if (els.length < 2) throw new WrapError("too-few", "Select at least two elements to wrap them in a stack.");
  const parent = els[0]!.parent;
  if (!(ts.isJsxElement(parent) || ts.isJsxFragment(parent)) || els.some((e) => e.parent !== parent)) {
    throw new WrapError("not-siblings", "Only siblings can be wrapped together: select elements that share the same parent.");
  }
  els.sort((a, b) => a.getStart(sf) - b.getStart(sf));
  const first = els[0]!;
  const last = els[els.length - 1]!;
  const kids = parent.children;
  const i0 = kids.indexOf(first as ts.JsxChild);
  const i1 = kids.indexOf(last as ts.JsxChild);
  for (let i = i0 + 1; i < i1; i++) {
    const k = kids[i]!;
    if ((ts.isJsxElement(k) || ts.isJsxSelfClosingElement(k) || ts.isJsxFragment(k)) && !els.includes(k as El)) {
      throw new WrapError("not-adjacent", "Another element sits between the selected ones: select it too, or pick elements that are next to each other.");
    }
  }

  const start = first.getStart(sf);
  const end = last.getEnd();
  const { open, close, tag } = openTag(opts);
  const prefix = linePrefix(code, start);
  const ownLine = /^[ \t]*$/.test(prefix);
  let replacement: string;
  if (ownLine) {
    const parentIndent = linePrefix(code, parent.getStart(sf)).match(/^[ \t]*/)![0];
    const unit = prefix.includes("\t")
      ? "\t"
      : prefix.length > parentIndent.length && !parentIndent.includes("\t")
        ? " ".repeat(prefix.length - parentIndent.length)
        : "  ";
    // Lines that start inside a template literal keep their exact text.
    const literal: Array<[number, number]> = [];
    const visit = (n: ts.Node) => {
      if (ts.isTemplateExpression(n) || ts.isNoSubstitutionTemplateLiteral(n)) literal.push([n.getStart(sf), n.getEnd()]);
      else ts.forEachChild(n, visit);
    };
    els.forEach(visit);
    for (const k of kids.slice(i0, i1 + 1)) visit(k);
    let pos = start;
    const lines = code.slice(start, end).split("\n");
    const inner = lines
      .map((l, i) => {
        const at = pos;
        pos += l.length + 1;
        if (i === 0 || !l.trim() || literal.some(([a, b]) => at > a && at < b)) return l;
        return unit + l;
      })
      .join("\n");
    replacement = `${open}\n${prefix}${unit}${inner}\n${prefix}${close}`;
  } else {
    replacement = `${open}${code.slice(start, end)}${close}`;
  }
  let out = code.slice(0, start) + replacement + code.slice(end);
  let containerAt = start;
  if (opts.primitive) {
    const imp = importEdit(sf, code, file, opts.primitive);
    if (imp.text) {
      out = out.slice(0, imp.at) + imp.text + out.slice(imp.at);
      if (imp.at <= start) containerAt += imp.text.length;
    }
  }
  const before = out.slice(0, containerAt);
  const line = before.split("\n").length;
  const column = containerAt - (before.lastIndexOf("\n") + 1) + 1;
  return { code: out, line, column, tag, count: els.length };
}

/** The History / handoff line: `Wrap 2 elements in <Stack>`. */
export function wrapStepPrompt(count: number, tag: string): string {
  return `Wrap ${count} elements in <${tag}>`;
}

export interface WrapEditResult {
  /** Repo-root-relative file that changed. */
  file: string;
  /** The new container's `file:line:col`, to select it after the reload. */
  src: string;
  tag: string;
  count: number;
  direction: WrapDirection;
  /** The gap token used (`--space-2`), or px when the repo has none; omitted for no gap. */
  gap?: string;
  before: string;
  after: string;
  diff: FileDiff;
}

/**
 * Wrap the elements at `srcs` (`file:line:col` call sites, all in one file) on disk. The
 * direction and gap come from `rects` (their current boxes, see {@link layoutFromRects}) unless
 * `direction` is given; the gap snaps to the nearest of `tokens`. `catalog` picks the primitive.
 */
export async function wrapElements(
  root: string,
  opts: {
    srcs: string[];
    rects?: Array<{ x: number; y: number; width: number; height: number }>;
    direction?: WrapDirection;
    catalog?: ReadonlyArray<PrimitiveCandidate>;
    tokens?: ReadonlyArray<{ name: string; value: string }>;
  },
): Promise<WrapEditResult> {
  if (opts.srcs.length < 2) throw new WrapError("too-few", "Select at least two elements to wrap them in a stack.");
  let locs;
  try {
    locs = opts.srcs.map((s) => resolveSource(root, s));
  } catch (e) {
    throw new WrapError("invalid", (e as Error).message);
  }
  const file = locs[0]!.file;
  if (locs.some((l) => l.file !== file)) {
    throw new WrapError("different-files", "These elements are written in different files; only siblings in one file can be wrapped together.");
  }
  const layout = opts.rects && opts.rects.length >= 2 ? layoutFromRects(opts.rects) : { direction: "column" as const, gap: 0 };
  const direction = opts.direction ?? layout.direction;
  const token = layout.gap > 0 ? nearestSpaceToken(opts.tokens ?? [], layout.gap) : undefined;
  const gap = token ?? (layout.gap > 0 ? { px: layout.gap } : undefined);
  const primitive = opts.catalog ? pickLayoutPrimitive(opts.catalog, direction) : undefined;
  const abs = locs[0]!.abs;
  const code = await readResolved(locs[0]!);
  const res = wrapJsxSiblings(code, file, locs, { direction, ...(gap ? { gap } : {}), ...(primitive ? { primitive } : {}) });
  assertInDesignerScope(root, [abs]);
  commitSource(locs[0]!, res.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-wrap-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, file, Buffer.from(code), Buffer.from(res.code));
  } catch {
    diff = { file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file,
    src: `${file}:${res.line}:${res.column}`,
    tag: res.tag,
    count: res.count,
    direction,
    ...(gap ? { gap: "name" in gap ? gap.name : `${gap.px}px` } : {}),
    before: code,
    after: res.code,
    diff,
  };
}
