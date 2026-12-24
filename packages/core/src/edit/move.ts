/**
 * Drag to reorder (#340): move one JSX element before or after another one in the
 * same file, found by the call-site locations the Vite plugin stamps (`file:line:col`
 * of the `<Button …>` tag). No agent: the edit is a deterministic, formatting-preserving
 * cut and paste of the source text.
 *
 *   rewriteJsxMove(code, "src/App.tsx", { line: 31, column: 13 }, { line: 32, column: 13 }, "after")
 *     → the new file text, and where the moved element now starts
 *
 * - An element on its own line(s) moves as whole lines, re-indented to the target's
 *   indent (inner lines keep their relative indent). An element sharing its line with
 *   siblings (`<a/> <b/>`) moves together with the whitespace that separated it.
 * - Both elements must be direct children of a JSX element or fragment (`<>…</>`) in the
 *   same component function. Anything else is refused with a reason, so the UI can hand
 *   the move to the agent instead:
 *   - `list`: the element (or the target) is rendered by a `.map(…)` callback, so moving it
 *     would move every item; reorder the data instead.
 *   - `expression`: it sits in a condition, a ternary or another expression.
 *   - `scope`: the target is in another function (variables might not exist there).
 *   - `nested`: one element contains the other.
 *   - `mixed`: one sits on its own line and the other shares a line (layout unclear).
 *   - `not-found`, `unchanged`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type MoveRefusal = "list" | "expression" | "scope" | "nested" | "mixed" | "cross-file" | "not-found" | "unchanged" | "invalid";

/** Thrown by {@link rewriteJsxMove} / {@link moveJsxElement} when the move can't be done in place. */
export class MoveEditError extends Error {
  readonly reason: MoveRefusal;
  constructor(reason: MoveRefusal, message: string) {
    super(message);
    this.name = "MoveEditError";
    this.reason = reason;
  }
}

/** Refusals the agent can still do (the UI falls back to a pending move applied by the agent). */
export function moveNeedsAgent(reason: string | undefined): boolean {
  return reason === "expression" || reason === "scope" || reason === "mixed" || reason === "cross-file";
}

export type MoveWhere = "before" | "after";

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;

/** The TypeScript script kind for a source file (shared with wrap, #367). */
export function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const LIST_METHODS = new Set(["map", "flatMap"]);

/** Why `node` isn't a plain child of a JSX element/fragment, or null when it is one. */
function placement(node: JsxNode): "list" | "expression" | null {
  const p = node.parent;
  if (p && (ts.isJsxElement(p) || ts.isJsxFragment(p))) return null;
  for (let n: ts.Node | undefined = p; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) break;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && LIST_METHODS.has(n.expression.name.text)) return "list";
    if (ts.isCallExpression(n) && /^(Array\.from|Children\.map|React\.Children\.map)$/.test(n.expression.getText())) return "list";
  }
  return "expression";
}

function enclosingFunction(node: ts.Node): ts.Node | undefined {
  for (let n = node.parent; n; n = n.parent) if (ts.isFunctionLike(n)) return n;
  return undefined;
}

/** Start offset of the line `pos` is on. */
export function lineStart(code: string, pos: number): number {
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

function indentOf(code: string, pos: number): string {
  return /^[ \t]*/.exec(code.slice(lineStart(code, pos)))![0];
}

function describe(node: JsxNode, sf: ts.SourceFile): string {
  const open = ts.isJsxElement(node) ? node.openingElement : node;
  return `<${open.tagName.getText(sf)}>`;
}

export interface JsxMoveResult {
  code: string;
  /** 1-based line and column where the moved element now starts. */
  line: number;
  column: number;
  /** Tag names as written, e.g. `Button`. */
  tag: string;
  targetTag: string;
}

/**
 * Move the element at `from` so it sits `where` the element at `to` (both 1-based
 * line/column in `file`). Returns the new file text. Throws {@link MoveEditError}.
 */
export function rewriteJsxMove(
  code: string,
  file: string,
  from: { line: number; column: number },
  to: { line: number; column: number },
  where: MoveWhere,
): JsxMoveResult {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const a = findJsxElement(sf, from.line, from.column);
  const b = findJsxElement(sf, to.line, to.column);
  if (!a || !b) {
    const which = !a ? `${from.line}:${from.column}` : `${to.line}:${to.column}`;
    throw new MoveEditError("not-found", `No JSX element starts at ${file}:${which}; the file may have changed. Reload the app and try again.`);
  }
  if (a === b) throw new MoveEditError("unchanged", "That's the same element.");
  const aStart = a.getStart(sf);
  const bStart = b.getStart(sf);
  if ((bStart >= aStart && b.end <= a.end) || (aStart >= bStart && a.end <= b.end)) {
    throw new MoveEditError("nested", "One element is inside the other; it can't move there.");
  }
  for (const [n, who] of [
    [a, "This element"],
    [b, "The target"],
  ] as const) {
    const why = placement(n);
    if (why === "list") {
      throw new MoveEditError("list", `${who} is rendered from a list (\`.map\`), so it can't move on its own: reorder the data instead.`);
    }
    if (why === "expression") {
      throw new MoveEditError("expression", `${who} sits inside an expression (a condition or a prop) in ${file}; moving it needs your agent.`);
    }
  }
  if (enclosingFunction(a) !== enclosingFunction(b)) {
    throw new MoveEditError("scope", `The target is in another function of ${file}; moving it needs your agent.`);
  }
  const aOwn = ownLines(code, aStart, a.end);
  const bOwn = ownLines(code, bStart, b.end);
  if (aOwn !== bOwn) throw new MoveEditError("mixed", "One element shares its line with others and the other doesn't; moving it needs your agent.");

  let cutStart: number;
  let cutEnd: number;
  let insertAt: number;
  let text: string;
  /** Offset of the element's `<` inside `text`. */
  let lead: number;
  if (aOwn) {
    cutStart = lineStart(code, aStart);
    cutEnd = lineEndAfterBreak(code, a.end);
    const fromIndent = indentOf(code, aStart);
    const toIndent = indentOf(code, bStart);
    let block = code.slice(cutStart, cutEnd);
    if (!block.endsWith("\n")) block += code.includes("\r\n") ? "\r\n" : "\n";
    text = block
      .split("\n")
      .map((l, i, all) => (i === all.length - 1 ? l : l.startsWith(fromIndent) ? toIndent + l.slice(fromIndent.length) : l))
      .join("\n");
    lead = toIndent.length;
    insertAt = where === "before" ? lineStart(code, bStart) : lineEndAfterBreak(code, b.end);
    if (where === "after" && insertAt === code.length && !code.endsWith("\n")) {
      text = (code.includes("\r\n") ? "\r\n" : "\n") + text.replace(/\r?\n$/, "");
      lead += code.includes("\r\n") ? 2 : 1;
    }
  } else {
    // Sharing a line: take the whitespace after it (or, when it's last, before it) as the separator.
    const after = /^[ \t]*/.exec(code.slice(a.end))![0];
    const nextIsSibling = after.length > 0 && code[a.end + after.length] === "<" && code.slice(a.end + after.length, a.end + after.length + 2) !== "</";
    const sepAfter = nextIsSibling ? after : "";
    const before = sepAfter ? "" : /[ \t]*$/.exec(code.slice(0, aStart))![0];
    const sep = sepAfter || before;
    cutStart = aStart - before.length;
    cutEnd = a.end + sepAfter.length;
    const el = code.slice(aStart, a.end);
    if (where === "before") {
      insertAt = bStart;
      text = el + sep;
      lead = 0;
    } else {
      insertAt = b.end;
      text = sep + el;
      lead = sep.length;
    }
  }
  if (insertAt >= cutStart && insertAt <= cutEnd) {
    throw new MoveEditError("unchanged", `${describe(a, sf)} is already ${where} ${describe(b, sf)}.`);
  }
  let next: string;
  let at: number;
  if (insertAt > cutEnd) {
    next = code.slice(0, cutStart) + code.slice(cutEnd, insertAt) + text + code.slice(insertAt);
    at = insertAt - (cutEnd - cutStart) + lead;
  } else {
    next = code.slice(0, insertAt) + text + code.slice(insertAt, cutStart) + code.slice(cutEnd);
    at = insertAt + lead;
  }
  if (next === code) throw new MoveEditError("unchanged", `${describe(a, sf)} is already ${where} ${describe(b, sf)}.`);
  const before = next.slice(0, at);
  const line = before.split("\n").length;
  const column = at - (before.lastIndexOf("\n") + 1) + 1;
  const tagOf = (n: JsxNode) => (ts.isJsxElement(n) ? n.openingElement : n).tagName.getText(sf);
  return { code: next, line, column, tag: tagOf(a), targetTag: tagOf(b) };
}

export interface MoveEditResult {
  /** Repo-root-relative file that changed (forward slashes). */
  file: string;
  /** The moved element's call site before the move, and where it starts now (`file:line:col`). */
  from: string;
  src: string;
  /** The element it now sits next to. */
  target: string;
  where: MoveWhere;
  tag: string;
  targetTag: string;
  diff: FileDiff;
}

/**
 * Move the element at call site `src` `where` the element at `target` on disk, as one
 * formatting-preserving edit. Both must be in the same file (`cross-file` otherwise).
 */
export async function moveJsxElement(root: string, opts: { src: string; target: string; where: MoveWhere }): Promise<MoveEditResult> {
  let from;
  let to;
  try {
    from = resolveSource(root, opts.src);
    to = resolveSource(root, opts.target);
  } catch (e) {
    throw new MoveEditError("invalid", (e as Error).message);
  }
  if (from.file !== to.file) {
    throw new MoveEditError("cross-file", `The target is in ${to.file}, not ${from.file}; moving it across files needs your agent.`);
  }
  const abs = from.abs;
  const code = await readResolved(from);
  const moved = rewriteJsxMove(code, from.file, { line: from.line, column: from.column ?? 1 }, { line: to.line, column: to.column ?? 1 }, opts.where);
  assertInDesignerScope(root, [abs]);
  commitSource(from, moved.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-move-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, from.file, Buffer.from(code), Buffer.from(moved.code));
  } catch {
    diff = { file: from.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: from.file,
    from: opts.src,
    src: `${from.file}:${moved.line}:${moved.column}`,
    target: opts.target,
    where: opts.where,
    tag: moved.tag,
    targetTag: moved.targetTag,
    diff,
  };
}
