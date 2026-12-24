/**
 * Unwrap (#491): remove the selected wrapper element and keep its children in its place, like
 * Figma's "Remove auto layout" / Ungroup (Shift+Cmd+G). The inverse of Wrap in stack (#367). No
 * agent: a deterministic, formatting-preserving splice of the source file.
 *
 *   unwrapJsxElement(code, "src/Page.tsx", { line: 12, column: 7 })
 *     → { code, line, column, tag: "div", count: 2, fragment: false, importRemoved: undefined }
 *
 * - The children (text, `{expressions}`, comments) stay in source order. When they sit on their
 *   own lines they are re-indented one level out, the way `wrap.ts` indents them in, so wrap
 *   then unwrap gives back the original file byte for byte. Lines inside a multi-line template
 *   literal are never re-indented.
 * - A plain HTML element (`<div>`, `<section>`, …), a `<Fragment>`, or the repo's layout primitive
 *   (`Stack`, `Flex`, `Box`, … as {@link pickLayoutPrimitive} picks it) can be unwrapped. Any other
 *   component instance refuses (`component`): its children are not its rendered output.
 * - No children refuses (`empty`).
 * - Where the element must stay one expression (a component's returned root, an attribute value,
 *   `{cond && <div>…</div>}`) and it has more than one child, the wrapper becomes a fragment
 *   `<>…</>` instead, and the step says so. A keyed `.map` item refuses (`list`).
 * - When the removed tag was an imported primitive that nothing else uses, its import goes too.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { lineStart, scriptKind } from "./move.js";
import { pickLayoutPrimitive, type PrimitiveCandidate } from "./wrap.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type UnwrapRefusal = "invalid" | "not-found" | "empty" | "component" | "list";

/** Thrown when the element can't be unwrapped; `reason` says why, `message` is for the designer. */
export class UnwrapError extends Error {
  readonly reason: UnwrapRefusal;
  constructor(reason: UnwrapRefusal, message: string) {
    super(message);
    this.name = "UnwrapError";
    this.reason = reason;
  }
}

export interface UnwrapOptions {
  /**
   * Component tags that are layout wrappers and may be unwrapped (the repo's layout primitive,
   * see {@link layoutPrimitiveNames}). Plain HTML elements and fragments always may.
   */
  primitives?: readonly string[];
}

export interface UnwrapResult {
  code: string;
  /** Where the kept content starts now (1-based): its first child, or the fragment. */
  line: number;
  column: number;
  /** The removed tag, e.g. `div` or `Stack`. */
  tag: string;
  /** How many children were kept (elements, text and expressions; whitespace not counted). */
  count: number;
  /** True when the wrapper became `<>…</>` because it had to stay one expression. */
  fragment: boolean;
  /** The import that was dropped because nothing uses it any more. */
  importRemoved?: string;
}

/** The layout primitive names (row and column) {@link pickLayoutPrimitive} picks from a catalog. */
export function layoutPrimitiveNames(catalog: ReadonlyArray<PrimitiveCandidate>): string[] {
  const names = new Set<string>();
  for (const d of ["row", "column"] as const) {
    const p = pickLayoutPrimitive(catalog, d);
    if (p) names.add(p.name);
  }
  return [...names];
}

type El = ts.JsxElement | ts.JsxSelfClosingElement;

const tagText = (el: El, sf: ts.SourceFile) => (ts.isJsxElement(el) ? el.openingElement.tagName : el.tagName).getText(sf);
const isIntrinsic = (tag: string) => /^[a-z]/.test(tag) && !tag.includes(".");
const isFragmentTag = (tag: string) => tag === "Fragment" || tag === "React.Fragment";
const attrsOf = (el: El) => (ts.isJsxElement(el) ? el.openingElement.attributes : el.attributes);

/** Children that matter: JSX text that is only whitespace is not one. */
function meaningful(kids: ts.NodeArray<ts.JsxChild>): ts.JsxChild[] {
  return kids.filter((k) => !(ts.isJsxText(k) && k.containsOnlyTriviaWhiteSpaces));
}

/** Leading whitespace of the line `pos` is on. */
const lineIndent = (code: string, pos: number) => /^[ \t]*/.exec(code.slice(lineStart(code, pos)))![0];

/**
 * Remove the import of `name` when nothing else in `code` uses it. Returns the new code and how
 * many characters were removed before `pos` (to keep a position valid).
 */
function dropUnusedImport(code: string, file: string, name: string, pos: number): { code: string; shift: number; removed: boolean } {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  let decl: ts.ImportDeclaration | undefined;
  let spec: ts.ImportSpecifier | undefined;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || st.importClause?.isTypeOnly) continue;
    const c = st.importClause;
    const named = c?.namedBindings;
    const s = named && ts.isNamedImports(named) ? named.elements.find((e) => e.name.text === name) : undefined;
    if (s || c?.name?.text === name) {
      decl = st;
      spec = s;
      break;
    }
  }
  if (!decl) return { code, shift: 0, removed: false };
  let used = false;
  const visit = (n: ts.Node) => {
    if (used || ts.isImportDeclaration(n)) return;
    if (ts.isIdentifier(n) && n.text === name) used = true;
    else ts.forEachChild(n, visit);
  };
  visit(sf);
  if (used) return { code, shift: 0, removed: false };
  const clause = decl.importClause!;
  const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings : undefined;
  const others = (named?.elements.length ?? 0) - (spec ? 1 : 0) + (clause.name && clause.name.text !== name ? 1 : 0) + (clause.namedBindings && !named ? 1 : 0);
  let from: number;
  let to: number;
  if (others === 0) {
    // The whole line, with the line break before it (or after it when it is the first line).
    const s = decl.getStart(sf);
    const ls = lineStart(code, s);
    if (ls > 0) {
      from = ls - 1;
      to = decl.getEnd();
    } else {
      from = 0;
      to = code[decl.getEnd()] === "\n" ? decl.getEnd() + 1 : decl.getEnd();
    }
  } else if (spec) {
    const els = named!.elements;
    const i = els.indexOf(spec);
    if (els.length === 1) {
      // `import Default, { Name } from` → `import Default from`
      from = clause.name!.getEnd();
      to = named!.getEnd();
    } else if (i < els.length - 1) {
      from = spec.getStart(sf);
      to = els[i + 1]!.getStart(sf);
    } else {
      from = els[i - 1]!.getEnd();
      to = spec.getEnd();
    }
  } else {
    // `import Name, { Other } from` → `import { Other } from`
    from = clause.name!.getStart(sf);
    to = clause.namedBindings!.getStart(sf);
  }
  const out = code.slice(0, from) + code.slice(to);
  const shift = to <= pos ? to - from : 0;
  return { code: out, shift, removed: true };
}

/**
 * Unwrap the JSX element starting at `loc` (1-based line/column of its opening tag). See the
 * module comment for the rules. Throws {@link UnwrapError}.
 */
export function unwrapJsxElement(code: string, file: string, loc: { line: number; column?: number }, opts: UnwrapOptions = {}): UnwrapResult {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, loc.line, loc.column ?? 1);
  if (!el)
    throw new UnwrapError(
      "not-found",
      `No JSX element starts at ${file}:${loc.line}:${loc.column ?? 1}; the file may have changed. Reload the app and try again.`,
    );
  const tag = tagText(el, sf);
  const primitive = !isIntrinsic(tag) && !isFragmentTag(tag) && (opts.primitives ?? []).includes(tag);
  if (!isIntrinsic(tag) && !isFragmentTag(tag) && !primitive) {
    throw new UnwrapError(
      "component",
      `<${tag}> is a component that renders its own markup around its children, so removing it would change more than the wrapper. Only a plain element (like <div>) or the layout primitive can be unwrapped; ask the agent to inline it instead.`,
    );
  }
  const kids = ts.isJsxElement(el) ? meaningful(el.children) : [];
  if (!ts.isJsxElement(el) || kids.length === 0) {
    throw new UnwrapError("empty", `<${tag}> has no children to keep, so there is nothing to unwrap. Delete it instead.`);
  }
  const parent = el.parent;
  const inJsx = ts.isJsxElement(parent) || ts.isJsxFragment(parent);
  const single = kids.length === 1 && (ts.isJsxElement(kids[0]!) || ts.isJsxSelfClosingElement(kids[0]!) || ts.isJsxFragment(kids[0]!));
  if (!inJsx && attrsOf(el).properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "key")) {
    throw new UnwrapError(
      "list",
      `<${tag}> is the keyed item of a list, and its key can't move to its children. Ask the agent to restructure the list instead.`,
    );
  }
  const fragment = !inJsx && !single;

  const start = el.getStart(sf);
  const end = el.getEnd();
  const openEnd = el.openingElement.getEnd();
  const closeStart = el.closingElement.getStart(sf);
  let replacement: string;
  let firstAt = 0;
  if (fragment) {
    replacement = `<>${code.slice(openEnd, closeStart)}</>`;
  } else {
    const inner = code.slice(openEnd, closeStart);
    if (inner.includes("\n")) {
      // Lines that start inside a template literal keep their exact text.
      const literal: Array<[number, number]> = [];
      const visit = (n: ts.Node) => {
        if (ts.isTemplateExpression(n) || ts.isNoSubstitutionTemplateLiteral(n)) literal.push([n.getStart(sf), n.getEnd()]);
        else ts.forEachChild(n, visit);
      };
      el.children.forEach(visit);
      const lines: Array<{ text: string; at: number }> = [];
      let pos = openEnd;
      for (const text of inner.split("\n")) {
        lines.push({ text, at: pos });
        pos += text.length + 1;
      }
      if (lines.length > 1 && !lines[0]!.text.trim()) lines.shift();
      if (lines.length > 1 && !lines[lines.length - 1]!.text.trim()) lines.pop();
      const base = lineIndent(code, start);
      const firstIndent = /^[ \t]*/.exec(lines[0]!.text)![0];
      const unit = firstIndent.startsWith(base) && firstIndent.length > base.length ? firstIndent.slice(base.length) : "";
      const inLiteral = (at: number) => literal.some(([a, b]) => at > a && at < b);
      replacement = lines
        .map((l, i) => {
          if (i === 0) return l.text.replace(/^[ \t]*/, "");
          if (!l.text.trim() || inLiteral(l.at) || !unit || !l.text.startsWith(unit)) return l.text;
          return l.text.slice(unit.length);
        })
        .join("\n");
    } else {
      replacement = inner;
    }
    if (!inJsx) replacement = replacement.trim();
    else firstAt = replacement.length - replacement.trimStart().length;
  }
  let out = code.slice(0, start) + replacement + code.slice(end);
  let at = start + firstAt;
  let importRemoved: string | undefined;
  if (primitive) {
    const d = dropUnusedImport(out, file, tag, at);
    if (d.removed) {
      out = d.code;
      at -= d.shift;
      importRemoved = tag;
    }
  }
  const before = out.slice(0, at);
  const line = before.split("\n").length;
  const column = at - (before.lastIndexOf("\n") + 1) + 1;
  return { code: out, line, column, tag, count: kids.length, fragment, ...(importRemoved ? { importRemoved } : {}) };
}

/** The History / handoff line: `Unwrap <Stack>` (and why a fragment was kept). */
export function unwrapStepPrompt(tag: string, fragment = false): string {
  return fragment ? `Unwrap <${tag}> (kept a <> fragment: this spot needs a single element)` : `Unwrap <${tag}>`;
}

export interface UnwrapEditResult {
  /** Repo-root-relative file that changed. */
  file: string;
  /** Where the kept content starts now (`file:line:col`), to select it after the reload. */
  src: string;
  tag: string;
  count: number;
  fragment: boolean;
  importRemoved?: string;
  before: string;
  after: string;
  diff: FileDiff;
}

/**
 * Unwrap the element at `src` (its `file:line:col` call site) on disk. `catalog` names the
 * repo's layout primitive, which may be unwrapped like a plain element.
 */
export async function unwrapElement(root: string, opts: { src: string; catalog?: ReadonlyArray<PrimitiveCandidate> }): Promise<UnwrapEditResult> {
  let loc;
  try {
    loc = resolveSource(root, opts.src);
  } catch (e) {
    throw new UnwrapError("invalid", (e as Error).message);
  }
  const file = loc.file;
  const abs = resolveInsideRoot(root, file);
  const code = await readResolved(loc);
  const res = unwrapJsxElement(code, file, loc, { primitives: opts.catalog ? layoutPrimitiveNames(opts.catalog) : [] });
  assertInDesignerScope(root, [abs]);
  commitSource(loc, res.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-unwrap-diff-"));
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
    fragment: res.fragment,
    ...(res.importRemoved ? { importRemoved: res.importRemoved } : {}),
    before: code,
    after: res.code,
    diff,
  };
}
