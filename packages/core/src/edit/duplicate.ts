/**
 * Duplicate and delete elements (#381): Cmd/Ctrl+D puts a copy of the selected JSX element
 * directly after itself, Delete/Backspace removes it. No agent: like text edits (#337) and
 * reorder (#340) these are deterministic, formatting-preserving edits of the source text,
 * found by the call-site locations the Vite plugin stamps (`file:line:col` of the `<Tag …>`).
 *
 *   rewriteJsxDuplicate(code, "src/App.tsx", [{ line: 31, column: 13 }])
 *     → the new file text, and where each copy starts
 *   rewriteJsxDelete(code, "src/App.tsx", [{ line: 31, column: 13 }])
 *     → the new file text
 *
 * - An element on its own line(s) is copied / removed as whole lines (the copy keeps the
 *   original's indentation). An element sharing its line with siblings (`<a/> <b/>`) is
 *   copied / removed together with the whitespace that separated it.
 * - Several elements (a multi-selection) are done in one rewrite, so they are one edit.
 * - Every element must be a literal child of a JSX element or fragment (`<>…</>`). Anything
 *   else is refused with a reason and the file is left alone:
 *   - `root`: it is the element a component returns; duplicating it would need a wrapper and
 *     deleting it would leave the component empty.
 *   - `list`: it is the item a `.map(…)` callback returns (every item is that one JSX node).
 *   - `expression`: it sits in a condition, a ternary or a prop.
 *   - `nested`: one selected element contains another.
 *   - `not-found` (the source location can't be resolved), `invalid`, `empty`, `too-many`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { MAX_SELECTED } from "./events.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { type ResolvedSource, commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type StructureOp = "duplicate" | "delete";
export const STRUCTURE_OPS: readonly StructureOp[] = ["duplicate", "delete"];

export type StructureRefusal = "root" | "list" | "expression" | "nested" | "not-found" | "invalid" | "empty" | "too-many";

/** Thrown by the duplicate / delete rewrites when the edit can't be done in place. Nothing is written. */
export class StructureEditError extends Error {
  readonly reason: StructureRefusal;
  constructor(reason: StructureRefusal, message: string) {
    super(message);
    this.name = "StructureEditError";
    this.reason = reason;
  }
}

export interface JsxLoc {
  /** 1-based. */
  line: number;
  column: number;
}

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const LIST_METHODS = new Set(["map", "flatMap"]);

/** Why `node` isn't a literal child of a JSX element/fragment, or null when it is one. */
function placement(node: JsxNode): "list" | "root" | "expression" | null {
  const p = node.parent;
  if (p && (ts.isJsxElement(p) || ts.isJsxFragment(p))) return null;
  for (let n: ts.Node | undefined = p; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) break;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && LIST_METHODS.has(n.expression.name.text)) return "list";
    if (ts.isCallExpression(n) && /^(Array\.from|Children\.map|React\.Children\.map)$/.test(n.expression.getText())) return "list";
  }
  let n: ts.Node | undefined = p;
  while (n && ts.isParenthesizedExpression(n)) n = n.parent;
  if (n && (ts.isReturnStatement(n) || ts.isArrowFunction(n))) return "root";
  return "expression";
}

function lineStart(code: string, pos: number): number {
  return code.lastIndexOf("\n", pos - 1) + 1;
}

/** End of the line `pos` is on, after its line break (or the end of the file). */
function lineEndAfterBreak(code: string, pos: number): number {
  const nl = code.indexOf("\n", pos);
  return nl < 0 ? code.length : nl + 1;
}

/** The element is alone on its lines: only whitespace before it on its first line and after it on its last. */
function ownLines(code: string, start: number, end: number): boolean {
  const before = code.slice(lineStart(code, start), start);
  const nl = code.indexOf("\n", end);
  const after = code.slice(end, nl < 0 ? code.length : nl);
  return /^[ \t]*$/.test(before) && /^[ \t]*\r?$/.test(after);
}

function tagOf(node: JsxNode, sf: ts.SourceFile): string {
  return (ts.isJsxElement(node) ? node.openingElement : node).tagName.getText(sf);
}

/** Whitespace (spaces/tabs) separating an inline element from its neighbours. */
function inlineSeparators(code: string, start: number, end: number): { after: string; before: string; nextIsSibling: boolean } {
  const after = /^[ \t]*/.exec(code.slice(end))![0];
  const next = code.slice(end + after.length, end + after.length + 2);
  const nextIsSibling = after.length > 0 && next[0] === "<" && next !== "</";
  const before = /[ \t]*$/.exec(code.slice(0, start))![0];
  return { after, before, nextIsSibling };
}

interface Resolved {
  node: JsxNode;
  start: number;
  end: number;
  tag: string;
}

/** Find, de-duplicate and check every element; throws {@link StructureEditError}. Sorted by position. */
function resolve(code: string, file: string, locs: JsxLoc[], op: StructureOp): { sf: ts.SourceFile; items: Resolved[] } {
  if (!locs.length) throw new StructureEditError("empty", "Nothing is selected.");
  if (locs.length > MAX_SELECTED) throw new StructureEditError("too-many", `Select at most ${MAX_SELECTED} elements at a time.`);
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const seen = new Set<JsxNode>();
  const items: Resolved[] = [];
  const verb = op === "duplicate" ? "duplicated" : "deleted";
  for (const loc of locs) {
    const node = findJsxElement(sf, loc.line, loc.column);
    if (!node) {
      throw new StructureEditError(
        "not-found",
        `No JSX element starts at ${file}:${loc.line}:${loc.column}; the file may have changed. Reload the app and try again.`,
      );
    }
    if (seen.has(node)) continue;
    seen.add(node);
    const tag = tagOf(node, sf);
    const why = placement(node);
    if (why === "root") {
      throw new StructureEditError(
        "root",
        `<${tag}> is the element its component returns (${file}:${loc.line}), so it can't be ${verb} on its own. Select where the component is used instead.`,
      );
    }
    if (why === "list") {
      throw new StructureEditError("list", `<${tag}> is rendered from a list (\`.map\`), so it can't be ${verb} on its own: change the data instead.`);
    }
    if (why === "expression") {
      throw new StructureEditError(
        "expression",
        `<${tag}> sits inside an expression (a condition or a prop) in ${file}, so it can't be ${verb} in place; ask your agent.`,
      );
    }
    items.push({ node, start: node.getStart(sf), end: node.end, tag });
  }
  items.sort((a, b) => a.start - b.start);
  for (let i = 1; i < items.length; i++) {
    if (items[i]!.start < items[i - 1]!.end) {
      throw new StructureEditError("nested", `<${items[i]!.tag}> is inside <${items[i - 1]!.tag}>; select only one of them.`);
    }
  }
  return { sf, items };
}

interface Splice {
  start: number;
  end: number;
  text: string;
  /** Offset of a copy's `<` inside `text` (duplicate). */
  lead?: number;
}

/** Apply non-overlapping splices (sorted by start); returns the new code and where each lead lands. */
function applySplices(code: string, splices: Splice[]): { code: string; leads: number[] } {
  let out = "";
  let last = 0;
  const leads: number[] = [];
  for (const s of splices) {
    out += code.slice(last, s.start);
    if (s.lead !== undefined) leads.push(out.length + s.lead);
    out += s.text;
    last = s.end;
  }
  out += code.slice(last);
  return { code: out, leads };
}

function locOf(code: string, at: number): JsxLoc {
  const before = code.slice(0, at);
  return { line: before.split("\n").length, column: at - (before.lastIndexOf("\n") + 1) + 1 };
}

export interface JsxDuplicateResult {
  code: string;
  /** Where each copy starts (1-based), in the order of the elements in the file. */
  copies: JsxLoc[];
  /** Tag names as written, e.g. `Button`, in file order. */
  tags: string[];
  /** Where each element starts (1-based), in file order. */
  at: JsxLoc[];
}

/** Put a copy of each element at `locs` directly after itself. Throws {@link StructureEditError}. */
export function rewriteJsxDuplicate(code: string, file: string, locs: JsxLoc[]): JsxDuplicateResult {
  const { items } = resolve(code, file, locs, "duplicate");
  const eol = code.includes("\r\n") ? "\r\n" : "\n";
  const splices: Splice[] = items.map(({ start, end }) => {
    if (ownLines(code, start, end)) {
      const from = lineStart(code, start);
      const at = lineEndAfterBreak(code, end);
      let block = code.slice(from, at);
      let lead = start - from;
      if (!block.endsWith("\n")) {
        // The element ends the file without a line break: start the copy on a new line.
        block = eol + block;
        lead += eol.length;
      }
      return { start: at, end: at, text: block, lead };
    }
    const { after, before, nextIsSibling } = inlineSeparators(code, start, end);
    const sep = nextIsSibling ? after : before || after;
    return { start: end, end, text: sep + code.slice(start, end), lead: sep.length };
  });
  const out = applySplices(code, splices);
  return {
    code: out.code,
    copies: out.leads.map((at) => locOf(out.code, at)),
    tags: items.map((i) => i.tag),
    at: items.map((i) => locOf(code, i.start)),
  };
}

export interface JsxDeleteResult {
  code: string;
  /** Tag names as written, in file order. */
  tags: string[];
  /** Where each element started (1-based), in file order. */
  at: JsxLoc[];
}

/** Remove each element at `locs` from the source. Throws {@link StructureEditError}. */
export function rewriteJsxDelete(code: string, file: string, locs: JsxLoc[]): JsxDeleteResult {
  const { items } = resolve(code, file, locs, "delete");
  // Inline neighbours with only spaces between them go as one span, so one separator goes with them.
  const spans: Array<{ start: number; end: number; own: boolean }> = [];
  for (const { start, end } of items) {
    const own = ownLines(code, start, end);
    const prev = spans[spans.length - 1];
    if (prev && !own && !prev.own && /^[ \t]*$/.test(code.slice(prev.end, start))) prev.end = end;
    else spans.push({ start, end, own });
  }
  const ranges = spans.map(({ start, end, own }) => {
    if (own) return { start: lineStart(code, start), end: lineEndAfterBreak(code, end) };
    const { after, before, nextIsSibling } = inlineSeparators(code, start, end);
    return nextIsSibling ? { start, end: end + after.length } : { start: start - before.length, end };
  });
  // Whole-line ranges can touch: merge overlapping ones.
  const merged: Splice[] = [];
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && r.start < prev.end) prev.end = Math.max(prev.end, r.end);
    else merged.push({ ...r, text: "" });
  }
  return { code: applySplices(code, merged).code, tags: items.map((i) => i.tag), at: items.map((i) => locOf(code, i.start)) };
}

export interface StructureEditResult {
  op: StructureOp;
  /** Repo-root-relative files that changed (forward slashes). */
  files: string[];
  /** The elements' call sites as given (`file:line:col`). */
  from: string[];
  /** Duplicate: where each copy starts (`file:line:col`); delete: empty. */
  srcs: string[];
  /** One entry per element, e.g. `{ tag: "Button", src: "src/App.tsx:31:13" }`, in file order. */
  elements: Array<{ tag: string; src: string }>;
  diffs: FileDiff[];
}

/**
 * Duplicate or delete the elements at call sites `srcs` on disk, as one formatting-preserving
 * edit (several files when the selection spans them). All or nothing: when any element is
 * refused, no file is written.
 */
export async function editJsxStructure(root: string, opts: { op: StructureOp; srcs: string[] }): Promise<StructureEditResult> {
  if (!STRUCTURE_OPS.includes(opts.op)) throw new StructureEditError("invalid", `Unknown operation ${JSON.stringify(opts.op)}`);
  if (!opts.srcs.length) throw new StructureEditError("empty", "Nothing is selected.");
  if (opts.srcs.length > MAX_SELECTED) throw new StructureEditError("too-many", `Select at most ${MAX_SELECTED} elements at a time.`);
  const byFile = new Map<string, JsxLoc[]>();
  /** Per file: the text every change to it is made on, and the one it is written back over. */
  const sources = new Map<string, ResolvedSource>();
  for (const src of opts.srcs) {
    let loc;
    try {
      loc = resolveSource(root, src);
    } catch (e) {
      throw new StructureEditError("not-found", (e as Error).message);
    }
    const list = byFile.get(loc.file) ?? [];
    list.push({ line: loc.line, column: loc.column ?? 1 });
    byFile.set(loc.file, list);
    if (!sources.has(loc.file)) sources.set(loc.file, loc);
  }
  const planned: Array<{ file: string; abs: string; before: string; after: string; copies: JsxLoc[]; tags: string[]; at: JsxLoc[]; source: ResolvedSource }> =
    [];
  for (const [file, locs] of byFile) {
    let abs: string;
    let before: string;
    try {
      abs = sources.get(file)!.abs;
      before = await readResolved(sources.get(file)!);
    } catch {
      throw new StructureEditError("not-found", `Can't read ${file}; the source location can't be resolved.`);
    }
    if (opts.op === "duplicate") {
      const r = rewriteJsxDuplicate(before, file, locs);
      planned.push({ file, abs, before, after: r.code, copies: r.copies, tags: r.tags, at: r.at, source: sources.get(file)! });
    } else {
      const r = rewriteJsxDelete(before, file, locs);
      planned.push({ file, abs, before, after: r.code, copies: [], tags: r.tags, at: r.at, source: sources.get(file)! });
    }
  }
  assertInDesignerScope(
    root,
    planned.map((p) => p.abs),
  );
  for (const p of planned) commitSource(p.source, p.after);
  const diffs: FileDiff[] = [];
  const dir = await mkdtemp(join(tmpdir(), "inspa-structure-diff-"));
  try {
    for (const p of planned) {
      try {
        diffs.push(await buildFileDiff(dir, p.file, Buffer.from(p.before), Buffer.from(p.after)));
      } catch {
        diffs.push({ file: p.file, status: "modified", diff: "", added: 0, removed: 0 });
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  const elements = planned.flatMap((p) => p.tags.map((tag, i) => ({ tag, src: `${p.file}:${p.at[i]!.line}:${p.at[i]!.column}` })));
  return {
    op: opts.op,
    files: planned.map((p) => p.file),
    from: opts.srcs,
    srcs: planned.flatMap((p) => p.copies.map((c) => `${p.file}:${c.line}:${c.column}`)),
    elements,
    diffs,
  };
}

/** The step's line in History and the handoff: `Duplicated <Button> (InvoiceRow.tsx:31)`, every element named. */
export function structureStepPrompt(op: StructureOp, elements: Array<{ tag: string; src: string }>): string {
  const names = elements.map(({ tag, src }) => {
    const m = /([^/:]+):(\d+)(?::\d+)?$/.exec(src);
    return m ? `<${tag}> (${m[1]}:${m[2]})` : `<${tag}>`;
  });
  return `${op === "duplicate" ? "Duplicated" : "Deleted"} ${names.join(", ")}`;
}
