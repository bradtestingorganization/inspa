/**
 * The merge card's detail (#443, master doc › Canvas screens › E11 Runs › RN-7): when a run lands in `conflict`, both
 * versions of the element the two changes clashed on, so the designer picks one, or an agent combines them. A
 * conflicting landing never overwrites.
 *
 * `ours` is the run's version (its head), `theirs` is the session's (its current step). Both snippets are the same
 * element: the lines each side changed are taken in the base's line numbers and joined; the element in the base that
 * holds them all (the run's target when it does, else the smallest) is then found in each side by its start, or by
 * its end when that side changed the lines above it. So a run that changed a `className` and a hand edit that changed
 * the text two lines below still show one `<span>` twice, not a `<span>` beside a `<div>`. Where no element holds the
 * change (a CSS file, two changes far apart), each side shows the changed lines.
 * When one side deleted the element, its parent is shown on both sides instead, so the side that deleted it never
 * shows an unrelated sibling that now sits on those lines; past the outermost element, that side shows nothing.
 *
 * The shapes match `@inspa/protocol` `RunMergeSchema` (the protocol exports the schema, not named types).
 */
import { basename } from "node:path";
import { MAX_MERGE_SNIPPET, MAX_RUN_LINE } from "@inspa/protocol";
import ts from "typescript";
import { findJsxElement } from "../edit/text.js";

/** One side of a merge card (`@inspa/protocol` `RunMergeVersionSchema`). */
export interface RunMergeVersion {
  /** Whose change it is: "Maya's". The editor says "Yours" when that is the person looking. */
  who: string;
  /** The run that made it, when a run did (the conflicting run's own version). */
  runId?: string;
  /** The element's source as this change has it. */
  source: string;
  /** Where it starts in this version, `file:line[:col]`. */
  location: string;
}

/** Two changes clashed on one element (`@inspa/protocol` `RunMergeSchema`, RN-7). */
export interface RunMerge {
  /** The element's name: its component ("StatusPill"), else its tag, else the file's name. */
  element: string;
  /** The run's version. */
  ours: RunMergeVersion;
  /** The session's version. */
  theirs: RunMergeVersion;
}

/** A file's text in the merge base and in each side; `undefined` where the file does not exist. */
export interface MergeTexts {
  base: string | undefined;
  ours: string | undefined;
  theirs: string | undefined;
}

type Jsx = ts.JsxElement | ts.JsxSelfClosingElement;
type Snippet = Pick<RunMergeVersion, "source" | "location">;

/**
 * The element both sides changed and each side's version of it. `file` is root-relative (it names the locations);
 * `target` is the element the run was asked about, in the base's lines (`src/StatusPill.tsx:8[:3]`).
 */
export function mergeSnippets(file: string, texts: MergeTexts, target?: string): { element: string; ours: Snippet; theirs: Snippet } {
  const base = lines(texts.base);
  const sides = { ours: lines(texts.ours), theirs: lines(texts.theirs) };
  // The changed range of each side in the base's lines, then their union: [lo, hi), 0-based.
  const cuts = [changedRange(base, sides.ours), changedRange(base, sides.theirs)];
  const lo = Math.min(cuts[0]!.lo, cuts[1]!.lo);
  const hi = Math.max(cuts[0]!.hi, cuts[1]!.hi);
  const at = targetIn(file, target);
  const baseSf = texts.base === undefined ? undefined : parse(file, texts.base);
  // The element in the base that holds every change: the run's target when it does, else the smallest one.
  let anchor: Jsx | undefined;
  if (baseSf) {
    const el = at && findJsxElement(baseSf, at.line, at.column ?? 1);
    const r = el && lineSpan(baseSf, el);
    anchor = r && r.start <= lo + 1 && r.end >= Math.max(hi, lo + 1) ? el : innermost(baseSf, lo + 1, Math.max(hi, lo + 1));
  }
  let element: string | undefined;
  const a = lo;
  // Where the union lands in a side: lines before it are as in the base; lines after it moved by the length change.
  const span = (own: string[]) => ({ a, b: Math.max(a, hi + own.length - base.length) });
  const lineSnippet = (own: string[], source: string): Snippet => ({
    source,
    location: `${file}:${Math.min(a, Math.max(own.length - 1, 0)) + 1}`,
  });
  // One side's version of the anchor; `undefined` when this side no longer has it (it deleted the element).
  const snippet = (side: "ours" | "theirs", cut0: { lo: number; hi: number }, anchor: Jsx | undefined): Snippet | undefined => {
    const text = texts[side];
    const own = sides[side];
    const shift = own.length - base.length;
    const { b } = span(own);
    const sf = text === undefined ? undefined : parse(file, text);
    const start = anchor && baseSf!.getLineAndCharacterOfPosition(anchor.getStart(baseSf));
    const end = anchor && baseSf!.getLineAndCharacterOfPosition(anchor.getEnd());
    // The anchor in this side: where it starts when this side left its start alone, else where it ends when this side
    // left its end alone (it added a line above it inside the same parent), else the smallest element around the
    // change. That last guess only stands when it holds a line this side changed: when this side deleted the anchor,
    // whatever now sits on its lines is a different element.
    let el: Jsx | undefined;
    if (sf && start && start.line < cut0.lo) el = findJsxElement(sf, start.line + 1, start.character + 1);
    if (sf && end && !el && end.line >= cut0.hi) el = endingAt(sf, end.line + shift, end.character);
    if (sf && !el) {
      const guess = innermost(sf, a + 1, Math.max(a + 1, b));
      const r = guess && lineSpan(sf, guess);
      // This side's own changed lines, 1-based in its lines: empty for a pure deletion.
      const ownLo = cut0.lo + 1;
      const ownHi = cut0.hi + shift;
      if (r && (!anchor || (ownLo <= ownHi && r.start <= ownHi && r.end >= ownLo))) el = guess;
      else if (anchor) return undefined;
    }
    if (sf && el) {
      element ??= nameOf(sf, el);
      const at = sf.getLineAndCharacterOfPosition(el.getStart(sf));
      return { source: cut(el.getText(sf)), location: `${file}:${at.line + 1}:${at.character + 1}` };
    }
    return lineSnippet(own, cut(own.slice(a, b).join("\n")));
  };
  // A side that deleted the anchor widens it to its parent on both sides, so both still show one element; past the
  // outermost element, the side that deleted it shows nothing.
  let ours: Snippet | undefined;
  let theirs: Snippet | undefined;
  for (;;) {
    ours = snippet("ours", cuts[0]!, anchor);
    theirs = snippet("theirs", cuts[1]!, anchor);
    if (ours && theirs) break;
    const up = anchor && jsxParent(anchor);
    if (!up) break;
    anchor = up;
  }
  if (anchor) element = nameOf(baseSf!, anchor);
  return {
    element: oneLine(element ?? stem(file)) || "this file",
    ours: ours ?? lineSnippet(sides.ours, ""),
    theirs: theirs ?? lineSnippet(sides.theirs, ""),
  };
}

/** The nearest JSX element around `el`. */
function jsxParent(el: Jsx): ts.JsxElement | undefined {
  for (let n: ts.Node | undefined = el.parent; n; n = n.parent) if (ts.isJsxElement(n)) return n;
  return undefined;
}

/** `who` for a person, or the fallback when nobody is named: "Maya's". */
export function whose(person: string | undefined, fallback: string): string {
  const name = oneLine(person ?? "");
  return name ? oneLine(`${name}'s`) : fallback;
}

function lines(text: string | undefined): string[] {
  if (text === undefined || text === "") return [];
  const out = text.split(/\r?\n/);
  if (out.at(-1) === "") out.pop();
  return out;
}

/** The base lines `[lo, hi)` a side changed: what is left once the lines both start and end with are cut off. */
function changedRange(base: string[], side: string[]): { lo: number; hi: number } {
  let p = 0;
  while (p < base.length && p < side.length && base[p] === side[p]) p++;
  let s = 0;
  while (s < base.length - p && s < side.length - p && base[base.length - 1 - s] === side[side.length - 1 - s]) s++;
  return { lo: p, hi: base.length - s };
}

function targetIn(file: string, target: string | undefined): { line: number; column?: number } | undefined {
  const m = target && /^(.*?):(\d+)(?::(\d+))?$/.exec(target);
  if (!m || m[1] !== file) return undefined;
  return { line: Number(m[2]), ...(m[3] ? { column: Number(m[3]) } : {}) };
}

function parse(file: string, text: string): ts.SourceFile | undefined {
  if (!/\.[cm]?[jt]sx?$/i.test(file)) return undefined;
  const kind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.[cm]?ts$/i.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** 1-based first and last line of a node. */
function lineSpan(sf: ts.SourceFile, node: ts.Node): { start: number; end: number } {
  return { start: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, end: sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1 };
}

/** The smallest JSX element whose lines hold lines `start..end` (1-based). */
function innermost(sf: ts.SourceFile, start: number, end: number): Jsx | undefined {
  let best: Jsx | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const r = lineSpan(sf, node);
      if (r.start > start || r.end < end) return; // nothing inside it covers more
      if (!best || node.getWidth(sf) < best.getWidth(sf)) best = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return best;
}

/** The JSX element that ends at `line:character` (0-based). */
function endingAt(sf: ts.SourceFile, line: number, character: number): Jsx | undefined {
  let pos: number;
  try {
    pos = sf.getPositionOfLineAndCharacter(line, character);
  } catch {
    return undefined;
  }
  let found: Jsx | undefined;
  const visit = (node: ts.Node): void => {
    if (found || node.getEnd() < pos || node.getStart(sf) > pos) return;
    if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && node.getEnd() === pos) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** The component the element is in ("StatusPill"), else its own tag ("Pill", "span"). */
function nameOf(sf: ts.SourceFile, el: Jsx): string {
  for (let n: ts.Node | undefined = el.parent; n; n = n.parent) {
    const name =
      (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name
        ? n.name.text
        : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)
          ? n.name.text
          : undefined;
    if (name && /^[A-Z]/.test(name)) return name;
  }
  return (ts.isJsxElement(el) ? el.openingElement.tagName : el.tagName).getText(sf);
}

function stem(file: string): string {
  return basename(file).replace(/\.[^.]+$/, "");
}

function oneLine(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > MAX_RUN_LINE ? `${t.slice(0, MAX_RUN_LINE - 1)}…` : t;
}

function cut(s: string): string {
  return s.length > MAX_MERGE_SNIPPET ? `${s.slice(0, MAX_MERGE_SNIPPET - 1)}…` : s;
}

/**
 * One element's source out of `text`, found by `target` (`file:line[:col]`): what the merge card shows for a version
 * a run has not made yet (a run that comes back from a question to an element someone else changed, RN-7).
 * Where the element can't be found (not JSX, or it moved) it is the few lines around `target`.
 */
export function elementSnippet(file: string, text: string, target: string): { element: string; source: string; location: string } {
  const at = targetIn(file, target) ?? { line: 1 };
  const sf = parse(file, text);
  const el = sf && findJsxElement(sf, at.line, at.column ?? 1);
  if (sf && el) {
    const p = sf.getLineAndCharacterOfPosition(el.getStart(sf));
    return { element: oneLine(nameOf(sf, el) || stem(file)), source: cut(el.getText(sf)), location: `${file}:${p.line + 1}:${p.character + 1}` };
  }
  const all = lines(text);
  const from = Math.max(0, at.line - 1);
  return { element: oneLine(stem(file)) || "this file", source: cut(all.slice(from, from + 6).join("\n")), location: `${file}:${from + 1}` };
}
