/**
 * Insert from the Library (#339): put a new `<Button …>` before, after or inside one JSX
 * element, found by the location the Vite plugin stamps (`file:line:col` of its tag), and
 * import the component when the file doesn't have it yet. No agent: the edit is a
 * deterministic, formatting-preserving splice of the source text.
 *
 *   rewriteJsxInsert(code, "src/App.tsx", { line: 27, column: 7 }, "after",
 *     '<Button variant="primary">Button</Button>', { name: "Button", from: "./components/Button.js" })
 *     → the new file text, and where the new element starts
 *
 * - **before / after** a direct child of a JSX element or fragment: the new element goes on
 *   its own line with the target's indent when the target sits on its own line(s), else right
 *   next to it on the same line.
 * - **before / after** an element in an expression position (`return <div/>`, a ternary
 *   branch, `cond && <A/>`, a prop such as `actions={<A/>}`): the target and the new element
 *   are wrapped in a fragment (`<>…</>`), the target's text unchanged.
 * - **inside**: the new element becomes the last child. A self-closing host element
 *   (`<div />`) gets a closing tag.
 * - The import is added after the file's last import, with its quote style and semicolons:
 *   `import { Button } from "../components/Button.js";` (default exports as `import Button …`).
 *   A relative specifier follows the extension style of the file's other relative imports.
 *
 * Refused, with a reason, so the UI can hand the insert to the agent instead:
 * - `list`: the target is rendered by a `.map(…)` callback, so a sibling would repeat per item.
 * - `inside`: inside a component used self-closing (`<PageHeader />`): it may not render children.
 * - `name-clash`: the file already has another `Button` (imported from elsewhere, or declared).
 * And `not-found`, `void` (`<input>` can't have children), `invalid`.
 */
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { componentJsx } from "@inspa/protocol";
import { resolveInsideRoot, walkProjectFiles } from "../context.js";
import { libraryParts, type PartSnippet, shadcnFolder } from "../library.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { draftImportResolver } from "../draft-imports.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type InsertWhere = "before" | "after" | "inside";
export const INSERT_WHERE: readonly InsertWhere[] = ["before", "after", "inside"];

export type InsertRefusal = "list" | "inside" | "name-clash" | "void" | "not-found" | "invalid";

/** Thrown by {@link rewriteJsxInsert} / {@link insertJsxElement} when the insert can't be done in place. */
export class InsertEditError extends Error {
  readonly reason: InsertRefusal;
  constructor(reason: InsertRefusal, message: string) {
    super(message);
    this.name = "InsertEditError";
    this.reason = reason;
  }
}

/** Refusals the agent can still do (the UI then asks the agent for the same insert). */
export function insertNeedsAgent(reason: string | undefined): boolean {
  return reason === "list" || reason === "inside" || reason === "name-clash";
}

/** Values a prop of the inserted element can start with. */
export type InsertPropValue = string | number | boolean;

const PROP_NAME = /^[A-Za-z_$][\w$-]*$/;
const TAG_NAME = /^[A-Z][A-Za-z0-9_$]*$/;
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "textarea", "select"]);

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

function attrValue(v: InsertPropValue): string | null {
  if (typeof v === "boolean") return v ? null : "{false}";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new InsertEditError("invalid", "A number prop isn't finite.");
    return `{${String(v)}}`;
  }
  if (/[\r\n\\"{}]/.test(v)) return `{${JSON.stringify(v)}}`;
  return `"${v}"`;
}

/**
 * The JSX for a new element: `<Button variant="primary">Button</Button>`, or self-closing
 * without children. Strings are written as attributes, numbers and `false` in braces, `true`
 * bare. Children text that JSX can't hold as-is (`{`, `<`, line breaks) goes in `{"…"}`.
 */
export function jsxFor(tag: string, props: Readonly<Record<string, InsertPropValue>> = {}, children?: string): string {
  if (!TAG_NAME.test(tag)) throw new InsertEditError("invalid", `\`${tag}\` isn't a component name.`);
  let attrs = "";
  for (const [name, value] of Object.entries(props)) {
    if (!PROP_NAME.test(name) || name === "children" || name === "key") throw new InsertEditError("invalid", `\`${name}\` isn't a prop it can set.`);
    const v = attrValue(value);
    attrs += v === null ? ` ${name}` : ` ${name}=${v}`;
  }
  if (children === undefined || children === "") return `<${tag}${attrs} />`;
  const text = /[{}<>\r\n]/.test(children) || children !== children.trim() ? `{${JSON.stringify(children)}}` : children;
  return `<${tag}${attrs}>${text}</${tag}>`;
}

function lineStart(code: string, pos: number): number {
  return code.lastIndexOf("\n", pos - 1) + 1;
}

function lineEndAfterBreak(code: string, pos: number): number {
  const nl = code.indexOf("\n", pos);
  return nl < 0 ? code.length : nl + 1;
}

function ownLines(code: string, start: number, end: number): boolean {
  const before = code.slice(lineStart(code, start), start);
  const nl = code.indexOf("\n", end);
  const after = code.slice(end, nl < 0 ? code.length : nl);
  return /^[ \t]*$/.test(before) && /^[ \t]*\r?$/.test(after);
}

function indentOf(code: string, pos: number): string {
  return /^[ \t]*/.exec(code.slice(lineStart(code, pos)))![0];
}

function eolOf(code: string): string {
  return code.includes("\r\n") ? "\r\n" : "\n";
}

/** One indent step, guessed from the file: a tab, or the smallest leading run of spaces (2 by default). */
function indentUnit(code: string): string {
  if (/^\t/m.test(code)) return "\t";
  let min = 0;
  for (const m of code.matchAll(/^( +)\S/gm)) if (!min || m[1]!.length < min) min = m[1]!.length;
  return " ".repeat(min || 2);
}

const LIST_METHODS = new Set(["map", "flatMap"]);

/** Rendered by a list callback (`items.map(i => <li/>)`), looking up to the nearest JSX parent. */
function inList(node: JsxNode): boolean {
  for (let n: ts.Node | undefined = node.parent; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) return false;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && LIST_METHODS.has(n.expression.name.text)) return true;
    if (ts.isCallExpression(n) && /^(Array\.from|Children\.map|React\.Children\.map)$/.test(n.expression.getText())) return true;
  }
  return false;
}

function tagOf(n: JsxNode, sf: ts.SourceFile): string {
  return (ts.isJsxElement(n) ? n.openingElement : n).tagName.getText(sf);
}

/** What to import, and from where (a module specifier as it will be written). */
export interface InsertImport {
  name: string;
  from: string;
  /** `import Name from …` instead of `import { Name } from …`. */
  default?: boolean;
}

export interface JsxInsertResult {
  code: string;
  /** 1-based line and column where the new element starts. */
  line: number;
  column: number;
  /** The target's tag as written, e.g. `PageHeader`. */
  targetTag: string;
  /** True when an import was added. */
  imported: boolean;
}

/** Does the file already bind `name` at its top level? `import` (with its module), `declared`, or none. */
export function importBinding(sf: ts.SourceFile, name: string): { kind: "import"; from: string; isDefault: boolean } | { kind: "declared" } | null {
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
      const from = st.moduleSpecifier.text;
      const c = st.importClause;
      if (c.name?.text === name) return { kind: "import", from, isDefault: true };
      const nb = c.namedBindings;
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          if (el.name.text === name) return { kind: "import", from, isDefault: (el.propertyName?.text ?? el.name.text) === "default" };
        }
      }
      if (nb && ts.isNamespaceImport(nb) && nb.name.text === name) return { kind: "import", from, isDefault: false };
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) {
      return { kind: "declared" };
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return { kind: "declared" };
    }
  }
  return null;
}

/**
 * The edits that give a file every name a use of a library part needs: added to an import the file already has from the
 * same module, else in a line of their own. A name the file has for something else throws `name-clash`.
 */
export function importEdits(
  code: string,
  sf: ts.SourceFile,
  file: string,
  wanted: ReadonlyArray<{ names: string[]; from: string }>,
): Array<{ at: number; text: string }> {
  const edits: Array<{ at: number; text: string }> = [];
  for (const { names, from } of wanted) {
    const add = names.filter((name) => {
      const has = importBinding(sf, name);
      if (!has) return true;
      if (has.kind === "import" && bareSpecifier(has.from) === bareSpecifier(from)) return false;
      throw new InsertEditError(
        "name-clash",
        has.kind === "import" ? `${file} already uses another \`${name}\` (from "${has.from}").` : `${file} already has its own \`${name}\`.`,
      );
    });
    if (!add.length) continue;
    const there = sf.statements.find(
      (st): st is ts.ImportDeclaration =>
        ts.isImportDeclaration(st) &&
        ts.isStringLiteral(st.moduleSpecifier) &&
        bareSpecifier(st.moduleSpecifier.text) === bareSpecifier(from) &&
        !st.importClause?.isTypeOnly &&
        !!st.importClause?.namedBindings &&
        ts.isNamedImports(st.importClause.namedBindings) &&
        st.importClause.namedBindings.elements.length > 0,
    );
    if (there) {
      const last = (there.importClause!.namedBindings as ts.NamedImports).elements.at(-1)!;
      edits.push({ at: last.end, text: `, ${add.join(", ")}` });
    } else edits.push(importStatementEdit(code, sf, { name: add.join(", "), from }));
  }
  return edits;
}

/** Strip a JS/TS extension so `./Button.js`, `./Button.tsx` and `./Button` compare equal. */
export const bareSpecifier = (spec: string) => spec.replace(/\.(?:[cm]?[jt]sx?)$/, "").replace(/\/index$/, "");

/** The import statement, in the file's style, and where it goes. */
export function importStatementEdit(code: string, sf: ts.SourceFile, imp: InsertImport): { at: number; text: string } {
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const first = imports[0];
  const q = first ? (code[first.moduleSpecifier.getStart(sf)] ?? '"') : '"';
  const last = imports[imports.length - 1];
  const semi = last ? code.slice(last.getStart(sf), last.end).trimEnd().endsWith(";") : true;
  const eol = eolOf(code);
  const clause = imp.default ? imp.name : `{ ${imp.name} }`;
  const stmt = `import ${clause} from ${q}${imp.from}${q}${semi ? ";" : ""}`;
  if (last) return { at: last.end, text: eol + stmt };
  // No imports: after directives such as "use client", else at the very top.
  let at = 0;
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) at = st.end;
    else break;
  }
  return at ? { at, text: eol + stmt } : { at: 0, text: stmt + eol };
}

/**
 * Insert `jsx` `where` the element at `target` (1-based line/column in `file`) and, with
 * `imp`, import the component unless the file already has it. Throws {@link InsertEditError}.
 */
export function rewriteJsxInsert(
  code: string,
  file: string,
  target: { line: number; column: number },
  where: InsertWhere,
  jsx: string,
  imp?: InsertImport,
  use?: { imports: ReadonlyArray<{ names: string[]; from: string }>; css?: readonly string[] },
): JsxInsertResult {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, target.line, target.column);
  if (!el) {
    throw new InsertEditError(
      "not-found",
      `No JSX element starts at ${file}:${target.line}:${target.column}; the file may have changed. Reload the app and try again.`,
    );
  }
  const targetTag = tagOf(el, sf);
  const start = el.getStart(sf);
  const eol = eolOf(code);
  const unit = indentUnit(code);
  const own = ownLines(code, start, el.end);

  if (jsx.includes("\n")) {
    // Written with two spaces a step: the file's own step, under the place it goes.
    const kids = where === "inside" && ts.isJsxElement(el) ? el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces)) : [];
    const base = where !== "inside" ? indentOf(code, start) : kids.length ? indentOf(code, kids.at(-1)!.getStart(sf)) : indentOf(code, start) + unit;
    jsx = jsx
      .split("\n")
      .map((l, i) => (i && l.trim() ? base + unit.repeat(/^ */.exec(l)![0].length / 2) + l.trimStart() : l))
      .join(eol);
  }

  /** Replace [from, to) with `text`; `lead` is where the new element starts inside `text`. */
  let from: number;
  let to: number;
  let text: string;
  let lead: number;

  if (where === "inside") {
    const isHost = /^[a-z]/.test(targetTag);
    if (isHost && VOID_TAGS.has(targetTag)) throw new InsertEditError("void", `<${targetTag}> can't hold other elements; insert before or after it.`);
    if (ts.isJsxSelfClosingElement(el)) {
      if (!isHost) {
        throw new InsertEditError("inside", `<${targetTag}> is used without children here, so it may not show them; inserting inside it needs your agent.`);
      }
      // `<div className="x" />` → `<div className="x">NEW</div>`
      const close = code.lastIndexOf("/>", el.end);
      from = /[ \t]*$/.exec(code.slice(0, close))!.index;
      to = el.end;
      text = `>${jsx}</${targetTag}>`;
      lead = 1;
    } else {
      const closeStart = el.closingElement.getStart(sf);
      const closeOwnLine = /^[ \t]*$/.test(code.slice(lineStart(code, closeStart), closeStart));
      if (closeOwnLine && sf.getLineAndCharacterOfPosition(closeStart).line > sf.getLineAndCharacterOfPosition(start).line) {
        // Children on their own lines: a new last line, indented like the other children.
        const kids = el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
        const lastKid = kids[kids.length - 1];
        const indent = lastKid ? indentOf(code, lastKid.getStart(sf)) : indentOf(code, closeStart) + unit;
        from = to = lineStart(code, closeStart);
        text = indent + jsx + eol;
        lead = indent.length;
      } else {
        from = to = closeStart;
        text = jsx;
        lead = 0;
      }
    }
  } else {
    const p = el.parent;
    const plainChild = !!p && (ts.isJsxElement(p) || ts.isJsxFragment(p));
    if (!plainChild && inList(el)) {
      throw new InsertEditError(
        "list",
        `<${targetTag}> is rendered from a list (\`.map\`), so a new element next to it would repeat for every item; that needs your agent.`,
      );
    }
    if (plainChild && own) {
      const indent = indentOf(code, start);
      from = to = where === "before" ? lineStart(code, start) : lineEndAfterBreak(code, el.end);
      text = indent + jsx + eol;
      lead = indent.length;
      if (where === "after" && to === code.length && !code.endsWith("\n")) {
        text = eol + indent + jsx;
        lead = eol.length + indent.length;
      }
    } else if (plainChild) {
      from = to = where === "before" ? start : el.end;
      text = jsx;
      lead = 0;
    } else if (own) {
      // An expression position on its own lines: wrap it in a fragment, one line each.
      const indent = indentOf(code, start);
      const target = code.slice(start, el.end);
      from = start;
      to = el.end;
      if (where === "before") {
        text = `<>${eol}${indent}${jsx}${eol}${indent}${target}${eol}${indent}</>`;
        lead = 2 + eol.length + indent.length;
      } else {
        text = `<>${eol}${indent}${target}${eol}${indent}${jsx}${eol}${indent}</>`;
        lead = 2 + eol.length + indent.length + target.length + eol.length + indent.length;
      }
    } else {
      const target = code.slice(start, el.end);
      from = start;
      to = el.end;
      text = where === "before" ? `<>${jsx}${target}</>` : `<>${target}${jsx}</>`;
      lead = where === "before" ? 2 : 2 + target.length;
    }
  }

  let next = code.slice(0, from) + text + code.slice(to);
  let at = from + lead;
  let imported = false;
  if (imp) {
    if (!TAG_NAME.test(imp.name)) throw new InsertEditError("invalid", `\`${imp.name}\` isn't a component name.`);
    const has = importBinding(sf, imp.name);
    if (has?.kind === "import") {
      // The same module, or a barrel folder that re-exports it (`../components` for `../components/Button.js`).
      const same = bareSpecifier(has.from) === bareSpecifier(imp.from) || bareSpecifier(imp.from).startsWith(`${bareSpecifier(has.from)}/`);
      if (!same) {
        throw new InsertEditError(
          "name-clash",
          `${file} already imports a different \`${imp.name}\` (from "${has.from}"); inserting this one needs your agent.`,
        );
      }
    } else if (has?.kind === "declared") {
      throw new InsertEditError("name-clash", `${file} already declares its own \`${imp.name}\`; inserting the library's needs your agent.`);
    } else {
      const ie = importStatementEdit(code, sf, imp);
      if (ie.at > from) throw new InsertEditError("invalid", "The element sits before the file's imports.");
      next = next.slice(0, ie.at) + ie.text + next.slice(ie.at);
      at += ie.text.length;
      imported = true;
    }
  }
  if (use) {
    const edits = importEdits(code, sf, file, use.imports);
    const css = (use.css ?? []).filter((c) => !new RegExp(`import\\s+["']${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(code));
    for (const c of css) {
      const e = importStatementEdit(code, sf, { name: "x", from: c });
      edits.push({ ...e, text: e.text.replace("{ x } from ", "") });
    }
    if (edits.some((e) => e.at > from)) throw new InsertEditError("invalid", "The element sits before the file's imports.");
    for (const e of edits.map((e, i) => ({ ...e, i })).sort((a, b) => b.at - a.at || b.i - a.i)) {
      next = next.slice(0, e.at) + e.text + next.slice(e.at);
      at += e.text.length;
      imported = true;
    }
  }
  const before = next.slice(0, at);
  const line = before.split("\n").length;
  const column = at - (before.lastIndexOf("\n") + 1) + 1;
  return { code: next, line, column, targetTag, imported };
}

/** Does the component file export `name` as its default export? */
export function isDefaultExport(code: string, file: string, name: string): boolean {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  let named = false;
  let dflt = false;
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? (ts.getModifiers(st) ?? []) : [];
    const exported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name && exported) {
      if (isDefault) dflt = true;
      else named = true;
    } else if (ts.isVariableStatement(st) && exported) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) named = true;
    } else if (ts.isExportAssignment(st) && !st.isExportEquals && ts.isIdentifier(st.expression) && st.expression.text === name) {
      dflt = true;
    } else if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) {
        if ((el.propertyName?.text ?? el.name.text) !== name) continue;
        if (el.name.text === "default") dflt = true;
        else named = true;
      }
    }
  }
  return dflt && !named;
}

/**
 * The module specifier `fromFile` uses for `componentFile` (both root-relative, POSIX):
 * `../components/Button.js`, `../components/Button` or `../components/Button.tsx`,
 * following the extension style of `fromFile`'s other relative imports (none by default). With `root`, a path alias
 * the file already imports it by (`@/components/ui/button`) is kept: it is the same component.
 */
export function importSpecifier(fromCode: string, fromFile: string, componentFile: string, root?: string): string {
  const sf = ts.createSourceFile(fromFile, fromCode, ts.ScriptTarget.Latest, true, scriptKind(fromFile));
  if (root) {
    const resolve = draftImportResolver(root);
    const stemOf = (f: string) => path.resolve(f).replace(/\.[cm]?[jt]sx?$/, "");
    const dir = path.dirname(path.join(root, fromFile));
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text.startsWith(".")) continue;
      const at = resolve(st.moduleSpecifier.text, dir);
      if (at && stemOf(at) === stemOf(path.join(root, componentFile))) return st.moduleSpecifier.text;
    }
  }
  let style: "js" | "ts" | "none" = "none";
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    if (!spec.startsWith(".") || /\.(css|scss|sass|less|svg|png|jpe?g|webp|gif|json)$/i.test(spec)) continue;
    style = /\.[cm]?jsx?$/.test(spec) ? "js" : /\.[cm]?tsx?$/.test(spec) ? "ts" : "none";
    break;
  }
  let rel = path.posix.relative(path.posix.dirname(fromFile), componentFile);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  const stem = rel.replace(/\.[cm]?[jt]sx?$/, "");
  if (style === "ts") return rel;
  if (style === "js") return `${stem}.js`;
  return stem;
}

export interface InsertEditResult {
  /** Repo-root-relative file that changed (forward slashes). */
  file: string;
  /** Where the new element starts (`file:line:col`): its `data-inspa-usage` once the app reloads. */
  src: string;
  /** The element it was inserted next to (or into). */
  target: string;
  where: InsertWhere;
  tag: string;
  targetTag: string;
  /** The JSX that was written. */
  jsx: string;
  /** True when an import was added too. */
  imported: boolean;
  diff: FileDiff;
}

/**
 * Insert component `component` (`{ name, file }`, its file root-relative) `where` the element
 * at `target` on disk, with `props` and `children`, as one formatting-preserving edit of the
 * target's file (plus its import).
 */
export async function insertJsxElement(
  root: string,
  opts: {
    target: string;
    where: InsertWhere;
    component: { name: string; file: string };
    props?: Readonly<Record<string, InsertPropValue>>;
    children?: string;
    /** A part of the Library by its id: its whole example goes in, with these props on the part itself. */
    part?: string;
  },
): Promise<InsertEditResult> {
  let loc;
  try {
    loc = resolveSource(root, opts.target);
  } catch (e) {
    throw new InsertEditError("invalid", (e as Error).message);
  }
  if (!INSERT_WHERE.includes(opts.where)) throw new InsertEditError("invalid", "where must be before, after or inside.");
  const abs = resolveInsideRoot(root, loc.file);
  const known = opts.part === undefined ? undefined : libraryParts(root).find((p) => p.id === opts.part);
  if (opts.part !== undefined && !known)
    throw new InsertEditError("invalid", "That component isn't in this design. If you just added it to your app, commit it, then start a new design.");
  if (known?.snippet) return insertSnippet(root, loc, abs, opts, known.name, known.snippet);
  const jsx = jsxFor(opts.component.name, opts.props, opts.children);
  const compFile = opts.component.file.replace(/\\/g, "/");
  const compAbs = resolveInsideRoot(root, compFile);
  const code = await readResolved(loc);
  let imp: InsertImport | undefined;
  if (path.resolve(compAbs) !== path.resolve(abs)) {
    const compCode = await readFile(compAbs, "utf8").catch(() => {
      throw new InsertEditError("invalid", `${compFile} doesn't exist.`);
    });
    imp = {
      name: opts.component.name,
      from: importSpecifier(code, loc.file, compFile, root),
      ...(isDefaultExport(compCode, compFile, opts.component.name) ? { default: true } : {}),
    };
  }
  const r = rewriteJsxInsert(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, opts.where, jsx, imp);
  return write(root, loc, abs, code, r, opts, opts.component.name, jsx);
}

type Loc = ReturnType<typeof resolveSource>;

/** The import path a page writes for one of shadcn/ui's files: the alias components.json gives, as its own tool does. */
function shadcnSpecifier(root: string, file: string): string | null {
  const folder = shadcnFolder(root);
  if (!folder || path.posix.dirname(file) !== folder) return null;
  try {
    const { aliases } = JSON.parse(readFileSync(path.join(root, "components.json"), "utf8")) as { aliases?: Record<string, string> };
    const ui = aliases?.ui ?? (aliases?.components ? `${aliases.components}/ui` : undefined);
    return ui ? `${ui}/${path.posix.basename(file).replace(/\.\w+$/, "")}` : null;
  } catch {
    return null;
  }
}

/** The project draws `<tag>` somewhere: what a library asks to have round its parts is there already. */
function hasTag(root: string, tag: string): boolean {
  const open = new RegExp(`<${tag}[\\s>]`);
  for (const abs of walkProjectFiles(path.resolve(root))) if (/\.[jt]sx$/.test(abs) && open.test(readFileSync(abs, "utf8"))) return true;
  return false;
}

async function insertSnippet(
  root: string,
  loc: Loc,
  abs: string,
  opts: { target: string; where: InsertWhere; props?: Readonly<Record<string, InsertPropValue>>; children?: string },
  name: string,
  s: PartSnippet,
): Promise<InsertEditResult> {
  const code = await readResolved(loc);
  let jsx = componentJsx(s.jsx, s.tag, opts.props ?? {}, opts.children);
  const around = s.around && !hasTag(root, s.around.tag) ? s.around : undefined;
  if (around) jsx = `${around.open}\n${jsx.replace(/^(?=.)/gm, "  ")}\n</${around.tag}>`;
  const imports = [...s.imports, ...(around?.imports ?? [])]
    // A part's own file never imports itself.
    .filter((i) => !i.file || path.resolve(root, i.file) !== path.resolve(abs))
    .map((i) => ({ names: i.names, from: i.from ?? shadcnSpecifier(root, i.file!) ?? importSpecifier(code, loc.file, i.file!, root) }));
  const merged = imports.filter((i, at) => imports.findIndex((x) => x.from === i.from) === at);
  for (const i of merged) i.names = [...new Set(imports.filter((x) => x.from === i.from).flatMap((x) => x.names))];
  const r = rewriteJsxInsert(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, opts.where, jsx, undefined, {
    imports: merged,
    ...(around && s.css ? { css: s.css } : {}),
  });
  return write(root, loc, abs, code, r, opts, name, jsx);
}

async function write(
  root: string,
  loc: Loc,
  abs: string,
  code: string,
  r: JsxInsertResult,
  opts: { target: string; where: InsertWhere },
  tag: string,
  jsx: string,
): Promise<InsertEditResult> {
  assertInDesignerScope(root, [abs]);
  commitSource(loc, r.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-insert-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(code), Buffer.from(r.code));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: loc.file,
    src: `${loc.file}:${r.line}:${r.column}`,
    target: opts.target,
    where: opts.where,
    tag,
    targetTag: r.targetTag,
    jsx,
    imported: r.imported,
    diff,
  };
}

/** Parse the props of an insert request from untrusted JSON: string/number/boolean values only. */
export function parseInsertProps(v: unknown): Record<string, InsertPropValue> | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, InsertPropValue> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) out[k] = x;
    else return null;
  }
  return out;
}
