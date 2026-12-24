/**
 * Create component from selection (#408): move one JSX element (and everything inside it)
 * into a new component file, export it, and use `<Name … />` in its place. No agent: the edit
 * is a deterministic rewrite of the source text, so the page renders the same DOM.
 *
 *   rewriteExtractComponent(code, "src/billing/InvoiceTable.tsx", { line: 31, column: 13 }, "StatusCell", { dir: "src/components" })
 *     → { code, component: { file: "src/components/StatusCell.tsx", code }, props: ["inv"], … }
 *
 * - The new file goes in the repo's shared components folder (`inspa.config.json`
 *   `components[0]`, default `src/components`, the same folders the Library lists), or next to
 *   the selected file when that folder doesn't exist.
 * - Free identifiers inside the element are resolved with the TypeScript binder of the one file:
 *   - imports it needs are copied into the new file (relative paths re-pointed) and dropped from
 *     the original when nothing else there uses them;
 *   - props, locals, `.map` items and top-level values of the original file become props of the
 *     new component, passed at the call site (`<StatusCell inv={inv} />`);
 *   - in `.tsx`, each prop is typed from what the source says (`InvoiceTableProps["invoices"][number]`
 *     for a `.map` item over a typed prop), `any` when the source doesn't say;
 *   - the element's own `key` stays at the call site.
 * - Refused with {@link ExtractComponentError} (no files changed) when it can't be done safely:
 *   `unsafe` (the element assigns to an outer variable, closes over hook state such as a
 *   `useState` setter, or uses `this`/`arguments`/local types), `invalid-name`, `exists`
 *   (the name is taken), `not-found`, `invalid`.
 */
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ts = require("typescript");
import { componentCatalog } from "../components.js";
import { loadConfig, resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type ExtractRefusal = "invalid-name" | "exists" | "not-found" | "unsafe" | "invalid";

/** Thrown when the component can't be extracted; nothing was written. */
export class ExtractComponentError extends Error {
  readonly reason: ExtractRefusal;
  constructor(reason: ExtractRefusal, message: string) {
    super(message);
    this.name = "ExtractComponentError";
    this.reason = reason;
  }
}

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const LIST_METHODS = new Set(["map", "flatMap", "filter", "forEach", "some", "every", "find", "findIndex"]);
const RESERVED_PROPS = new Set(["key", "ref"]);

/** Why `name` can't be a new component's name, or undefined when it's fine (syntax only). */
export function componentNameProblem(name: string): string | undefined {
  if (!name.trim()) return "Enter a name.";
  if (!PASCAL.test(name)) return "Use PascalCase letters and digits, starting with a capital (e.g. StatusCell).";
  return undefined;
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/** A one-file program: enough for the binder to resolve names declared in this file. */
function oneFileChecker(sf: ts.SourceFile): ts.TypeChecker {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve, types: [] };
  const host: ts.CompilerHost = {
    getSourceFile: (f) => (f === sf.fileName ? sf : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => f === sf.fileName,
    readFile: () => undefined,
  };
  return ts.createProgram({ rootNames: [sf.fileName], options, host }).getTypeChecker();
}

function lineStart(code: string, pos: number): number {
  return code.lastIndexOf("\n", pos - 1) + 1;
}

function indentOf(code: string, pos: number): string {
  return /^[ \t]*/.exec(code.slice(lineStart(code, pos)))![0];
}

function isTopLevel(decl: ts.Node): boolean {
  if (ts.isVariableDeclaration(decl)) return ts.isSourceFile(decl.parent.parent.parent);
  if (ts.isBindingElement(decl)) {
    let n: ts.Node = decl;
    while (ts.isBindingElement(n) || ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) n = n.parent;
    return ts.isVariableDeclaration(n) && isTopLevel(n);
  }
  return ts.isSourceFile(decl.parent);
}

function isImportBinding(d: ts.Node): d is ts.ImportClause | ts.ImportSpecifier | ts.NamespaceImport {
  return ts.isImportClause(d) || ts.isImportSpecifier(d) || ts.isNamespaceImport(d);
}

function importDeclOf(d: ts.ImportClause | ts.ImportSpecifier | ts.NamespaceImport): ts.ImportDeclaration {
  let n: ts.Node = d;
  while (!ts.isImportDeclaration(n)) n = n.parent;
  return n;
}

const TYPE_DECL = (d: ts.Node) => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d);

/** The variable declaration a binding element (or a variable) comes from. */
function rootVariable(d: ts.Node): ts.VariableDeclaration | undefined {
  let n: ts.Node = d;
  while (ts.isBindingElement(n) || ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) n = n.parent;
  return ts.isVariableDeclaration(n) ? n : undefined;
}

function isHookCall(e: ts.Expression | undefined): boolean {
  if (!e) return false;
  while (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression;
  if (!ts.isCallExpression(e)) return false;
  const callee = e.expression;
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
  return /^use[A-Z0-9]/.test(name);
}

function isWrite(id: ts.Identifier): boolean {
  const p = id.parent;
  if (
    (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
    (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return true;
  if (ts.isBinaryExpression(p) && p.left === id) {
    const k = p.operatorToken.kind;
    return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  }
  return false;
}

function inTypePosition(id: ts.Node, stop: ts.Node): boolean {
  for (let n = id.parent; n && n !== stop; n = n.parent) {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return true;
    if (ts.isExpression(n) && !ts.isIdentifier(n) && !ts.isQualifiedName(n as ts.Node)) return false;
  }
  return false;
}

/** Inside a function nested in `root` (a handler or render callback). */
function inNestedFunction(id: ts.Node, root: ts.Node): boolean {
  for (let n = id.parent; n && n !== root; n = n.parent) if (ts.isFunctionLike(n)) return true;
  return false;
}

const SIMPLE_TYPE = /^[\w$.]+(<[^()]*>)?(\[[^\]]*\])*$/;
const wrapType = (t: string) => (SIMPLE_TYPE.test(t) ? t : `(${t})`);

interface TypeText {
  text: string;
  /** Type nodes (in the original file) whose names the new file has to import. */
  nodes: ts.TypeNode[];
}

/** What the source says about the type of `decl`'s value, as type text; undefined when it doesn't say. */
function typeOfDecl(decl: ts.Node, checker: ts.TypeChecker, sf: ts.SourceFile, depth = 0): TypeText | undefined {
  if (depth > 8) return undefined;
  if (ts.isParameter(decl) || ts.isVariableDeclaration(decl)) {
    if (decl.type) return { text: decl.type.getText(sf), nodes: [decl.type] };
    if (ts.isParameter(decl)) return mapItemType(decl, checker, sf, depth);
    const init = decl.initializer;
    if (init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isTemplateExpression(init))) return { text: "string", nodes: [] };
    if (init && ts.isNumericLiteral(init)) return { text: "number", nodes: [] };
    if (init && (init.kind === ts.SyntaxKind.TrueKeyword || init.kind === ts.SyntaxKind.FalseKeyword)) return { text: "boolean", nodes: [] };
    return undefined;
  }
  if (ts.isBindingElement(decl) && !decl.dotDotDotToken) {
    const holder = decl.parent.parent;
    const base = typeOfDecl(holder, checker, sf, depth + 1);
    if (!base) return undefined;
    let text: string;
    if (ts.isObjectBindingPattern(decl.parent)) {
      const key = decl.propertyName ?? decl.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return undefined;
      text = `${wrapType(base.text)}[${JSON.stringify(key.text)}]`;
    } else {
      text = `${wrapType(base.text)}[number]`;
    }
    if (decl.initializer) text = `Exclude<${text}, undefined>`;
    return { text, nodes: base.nodes };
  }
  return undefined;
}

function typeOfExpr(e: ts.Expression, checker: ts.TypeChecker, sf: ts.SourceFile, depth: number): TypeText | undefined {
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) return typeOfExpr(e.expression, checker, sf, depth);
  if (ts.isIdentifier(e)) {
    const d = checker.getSymbolAtLocation(e)?.declarations?.[0];
    return d ? typeOfDecl(d, checker, sf, depth + 1) : undefined;
  }
  if (ts.isPropertyAccessExpression(e) && !e.questionDotToken) {
    const base = typeOfExpr(e.expression, checker, sf, depth + 1);
    return base && { text: `${wrapType(base.text)}[${JSON.stringify(e.name.text)}]`, nodes: base.nodes };
  }
  return undefined;
}

/** `items.map((item, i) => …)`: `item` is `typeof items[number]`, `i` a number. */
function mapItemType(param: ts.ParameterDeclaration, checker: ts.TypeChecker, sf: ts.SourceFile, depth: number): TypeText | undefined {
  const fn = param.parent;
  const call = fn.parent;
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !call || !ts.isCallExpression(call) || call.arguments[0] !== fn) return undefined;
  if (!ts.isPropertyAccessExpression(call.expression) || !LIST_METHODS.has(call.expression.name.text)) return undefined;
  const index = fn.parameters.indexOf(param);
  if (index === 1) return { text: "number", nodes: [] };
  if (index !== 0 || !ts.isIdentifier(param.name)) return undefined;
  const list = typeOfExpr(call.expression.expression, checker, sf, depth + 1);
  return list && { text: `${wrapType(list.text)}[number]`, nodes: list.nodes };
}

/** Leftmost identifiers of the type names used in `node`. */
function typeNameIds(node: ts.Node): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  const visit = (n: ts.Node): void => {
    let name: ts.EntityName | ts.Expression | undefined;
    if (ts.isTypeReferenceNode(n)) name = n.typeName;
    else if (ts.isTypeQueryNode(n)) name = n.exprName;
    else if (ts.isExpressionWithTypeArguments(n)) name = n.expression;
    while (name && (ts.isQualifiedName(name) || ts.isPropertyAccessExpression(name))) name = ts.isQualifiedName(name) ? name.left : name.expression;
    if (name && ts.isIdentifier(name)) out.push(name);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

interface ImportNeed {
  decl: ts.ImportDeclaration;
  binding: ts.ImportClause | ts.ImportSpecifier | ts.NamespaceImport;
}

export interface ExtractRewrite {
  /** The original file's new text. */
  code: string;
  /** 1-based line/column where `<Name … />` now starts in the original file. */
  line: number;
  column: number;
  /** The new component file (relative to root, POSIX) and its text. */
  component: { file: string; code: string };
  /** Props the new component takes, in order of first use. */
  props: string[];
  /** The extracted element's tag, e.g. `td`. */
  tag: string;
}

export interface ExtractOptions {
  /** Folder for the new file, relative to root (POSIX). Default: the selected file's folder. */
  dir?: string;
  /** Names that are taken (existing components). */
  taken?: Iterable<string>;
}

/** Relative module specifier from `fromDir` to `toFile` (both root-relative POSIX), with `ext` instead of the file's extension. */
export function relSpecifier(fromDir: string, toFile: string, ext: string): string {
  let rel = path.posix.relative(fromDir, toFile.replace(/\.[cm]?[jt]sx?$/, "") + ext);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/** How the file writes relative imports: `.js`, `.tsx`/`.jsx`, or no extension. */
export function importExtStyle(sf: ts.SourceFile, componentFile: string): string {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    if (!spec.startsWith(".") || /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json)$/i.test(spec)) continue;
    if (/\.js$/.test(spec)) return ".js";
    if (/\.[jt]sx$/.test(spec)) return path.posix.extname(componentFile);
    return "";
  }
  return "";
}

/**
 * Pure rewrite: extract the element at `loc` in `file` into a new component `name`.
 * Throws {@link ExtractComponentError}.
 */
export function rewriteExtractComponent(
  code: string,
  file: string,
  loc: { line: number; column: number },
  name: string,
  opts: ExtractOptions = {},
): ExtractRewrite {
  const nameProblem = componentNameProblem(name);
  if (nameProblem) throw new ExtractComponentError("invalid-name", nameProblem);
  const taken = new Set(opts.taken ?? []);
  if (taken.has(name)) throw new ExtractComponentError("exists", `A component named ${name} already exists. Pick another name.`);

  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, loc.line, loc.column);
  if (!el)
    throw new ExtractComponentError(
      "not-found",
      `No JSX element starts at ${file}:${loc.line}:${loc.column}; the file may have changed. Reload the app and try again.`,
    );
  const checker = oneFileChecker(sf);

  // Names already declared at the top of this file can't be reused either.
  for (const st of sf.statements) {
    const names: string[] = [];
    if (ts.isImportDeclaration(st) && st.importClause) {
      const c = st.importClause;
      if (c.name) names.push(c.name.text);
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) names.push(c.namedBindings.name.text);
      if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const s of c.namedBindings.elements) names.push(s.name.text);
    } else if (
      (ts.isFunctionDeclaration(st) ||
        ts.isClassDeclaration(st) ||
        ts.isInterfaceDeclaration(st) ||
        ts.isTypeAliasDeclaration(st) ||
        ts.isEnumDeclaration(st)) &&
      st.name
    ) {
      names.push(st.name.text);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.push(d.name.text);
    }
    if (names.includes(name)) throw new ExtractComponentError("exists", `${name} is already declared in ${file}. Pick another name.`);
  }

  const elStart = el.getStart(sf);
  const elEnd = el.end;
  const opening = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = opening.tagName.getText(sf);
  const keyAttr = opening.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === "key") as ts.JsxAttribute | undefined;
  const inside = (n: ts.Node) => n.pos >= el.pos && n.end <= el.end;

  const imports: ImportNeed[] = [];
  const props: string[] = [];
  const propDecls = new Map<string, ts.Node>();
  const typeImportsFromOriginal = new Set<ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const seen = new Set<ts.Symbol>();

  const refuse = (msg: string): never => {
    throw new ExtractComponentError("unsafe", `${msg} Nothing was changed; ask your agent to extract it instead.`);
  };

  const visit = (n: ts.Node): void => {
    if (keyAttr && n === keyAttr) return; // the key stays at the call site
    if (n.kind === ts.SyntaxKind.ThisKeyword) refuse(`<${tag}> uses \`this\`, so it can't move into its own component.`);
    if (ts.isIdentifier(n)) {
      if (n.text === "arguments") refuse(`<${tag}> uses \`arguments\`, so it can't move into its own component.`);
      const p = n.parent;
      const isTag = (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === n;
      if (isTag && /^[a-z]/.test(n.text)) return; // <td>, <div>
      if (ts.isJsxClosingElement(p)) return; // same symbol as the opening tag
      const sym = ts.isShorthandPropertyAssignment(p) && p.name === n ? checker.getShorthandAssignmentValueSymbol(p) : checker.getSymbolAtLocation(n);
      const decl = sym?.declarations?.[0];
      if (!sym || !decl) return; // a global (window, Math…) or a property name
      if (sym.declarations!.some(inside)) return; // declared inside the element (a .map param, a local)
      const typeUse = inTypePosition(n, el);
      if (isImportBinding(decl)) {
        if (!seen.has(sym)) imports.push({ decl: importDeclOf(decl), binding: decl });
        seen.add(sym);
        return;
      }
      if (ts.isTypeParameterDeclaration(decl)) refuse(`<${tag}> uses the type parameter ${n.text} of its component.`);
      if (TYPE_DECL(decl)) {
        if (!isTopLevel(decl)) refuse(`<${tag}> uses ${n.text}, a type declared inside the component.`);
        typeImportsFromOriginal.add(decl as ts.InterfaceDeclaration | ts.TypeAliasDeclaration);
        return;
      }
      const isValue =
        ts.isVariableDeclaration(decl) ||
        ts.isParameter(decl) ||
        ts.isBindingElement(decl) ||
        ts.isFunctionDeclaration(decl) ||
        ts.isClassDeclaration(decl) ||
        ts.isEnumDeclaration(decl);
      if (!isValue) return; // a property, method or label
      if (typeUse) {
        if (ts.isClassDeclaration(decl) || ts.isEnumDeclaration(decl)) refuse(`<${tag}> uses ${n.text} as a type.`);
        return; // `typeof x` etc.: it stays as written, x becomes a prop anyway if used as a value
      }
      if (isWrite(n)) refuse(`<${tag}> assigns to ${n.text}, which belongs to the surrounding component.`);
      if (!isTopLevel(decl)) {
        const v = rootVariable(decl);
        if (v && isHookCall(v.initializer) && inNestedFunction(n, el)) {
          refuse(`<${tag}> has a handler that closes over ${n.text} from ${v.initializer!.getText(sf).split("(")[0]}(…) in the surrounding component.`);
        }
      }
      if (RESERVED_PROPS.has(n.text)) refuse(`<${tag}> uses a variable named ${n.text}, which can't be passed as a prop.`);
      if (!propDecls.has(n.text)) {
        props.push(n.text);
        propDecls.set(n.text, decl);
      }
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(el);

  const isTsx = /\.tsx$/i.test(file);
  const ext = path.posix.extname(file) || ".tsx";
  const dir = (opts.dir ?? path.posix.dirname(file)).replace(/\\/g, "/").replace(/\/+$/, "") || ".";
  const componentFile = path.posix.normalize(`${dir}/${name}${ext}`);
  const fileDir = path.posix.dirname(file);
  const extStyle = importExtStyle(sf, componentFile);

  // Prop types (TSX): what the source says, else `any`.
  const propTypes = new Map<string, string>();
  const exportFromOriginal = new Set<ts.InterfaceDeclaration | ts.TypeAliasDeclaration>(typeImportsFromOriginal);
  const typeImports: ImportNeed[] = [];
  if (isTsx) {
    for (const p of props) {
      const t = typeOfDecl(propDecls.get(p)!, checker, sf);
      let text = t?.text ?? "any";
      if (t) {
        const needs: ImportNeed[] = [];
        const fromOriginal: Array<ts.InterfaceDeclaration | ts.TypeAliasDeclaration> = [];
        let ok = true;
        for (const id of t.nodes.flatMap(typeNameIds)) {
          const d = checker.getSymbolAtLocation(id)?.declarations?.[0];
          if (!d) continue; // a global type (Array, Record…)
          if (isImportBinding(d)) needs.push({ decl: importDeclOf(d), binding: d });
          else if (TYPE_DECL(d) && isTopLevel(d)) fromOriginal.push(d as ts.InterfaceDeclaration | ts.TypeAliasDeclaration);
          else ok = false; // a type parameter or a local type
        }
        if (ok) {
          typeImports.push(...needs);
          for (const d of fromOriginal) exportFromOriginal.add(d);
        } else {
          text = "any";
        }
      }
      propTypes.set(p, text);
    }
  }

  // ---- The new file ----
  const byModule = new Map<string, { typeOnly: boolean; default?: string; namespace?: string; named: string[] }>();
  const addImport = (spec: string, typeOnly: boolean, part: { default?: string; namespace?: string; named?: string }) => {
    const key = `${typeOnly ? "type:" : ""}${part.namespace ? "ns:" : ""}${spec}`;
    const m = byModule.get(key) ?? { typeOnly, named: [] };
    if (part.default) m.default = part.default;
    if (part.namespace) m.namespace = part.namespace;
    if (part.named && !m.named.includes(part.named)) m.named.push(part.named);
    byModule.set(key, m);
  };
  const respec = (spec: string) => (spec.startsWith(".") ? relSpecifierRaw(fileDir, spec, dir) : spec);
  const seenBindings = new Set<ts.Node>();
  for (const { decl, binding } of [...imports, ...typeImports]) {
    if (seenBindings.has(binding)) continue;
    seenBindings.add(binding);
    const spec = respec((decl.moduleSpecifier as ts.StringLiteral).text);
    const typeOnly = !!decl.importClause?.isTypeOnly;
    if (ts.isImportClause(binding)) addImport(spec, typeOnly, { default: binding.name!.text });
    else if (ts.isNamespaceImport(binding)) addImport(spec, typeOnly, { namespace: binding.name.text });
    else addImport(spec, typeOnly, { named: binding.getText(sf) });
  }
  const originalSpec = relSpecifier(dir, file, extStyle);
  for (const d of exportFromOriginal) addImport(originalSpec, true, { named: d.name.text });

  const importLines: string[] = [];
  for (const [key, m] of byModule) {
    const spec = key.replace(/^(type:)?(ns:)?/, "");
    const kw = m.typeOnly ? "import type" : "import";
    if (m.namespace) {
      importLines.push(`${kw} * as ${m.namespace} from ${JSON.stringify(spec)};`);
      continue;
    }
    const parts = [m.default, m.named.length ? `{ ${m.named.join(", ")} }` : undefined].filter(Boolean);
    importLines.push(`${kw} ${parts.join(", ")} from ${JSON.stringify(spec)};`);
  }

  // The element's text, without its key, re-indented under `return (`.
  let jsx = code.slice(elStart, elEnd);
  if (keyAttr) {
    const ks = keyAttr.getStart(sf) - elStart;
    const ke = keyAttr.end - elStart;
    const before = /[ \t]*$/.exec(jsx.slice(0, ks))![0].length;
    jsx = jsx.slice(0, ks - before) + jsx.slice(ke);
  }
  const baseIndent = indentOf(code, elStart);
  const nl = code.includes("\r\n") ? "\r\n" : "\n";
  const body = jsx
    .split(/\r?\n/)
    .map((l, i) => (i === 0 ? `    ${l}` : l.trim() === "" ? "" : `    ${l.startsWith(baseIndent) ? l.slice(baseIndent.length) : l.replace(/^[ \t]+/, "")}`))
    .join(nl);
  const lines: string[] = [];
  if (importLines.length) lines.push(...importLines, "");
  let params = "()";
  if (props.length) {
    const destructure = `{ ${props.join(", ")} }`;
    if (isTsx) {
      lines.push(`export interface ${name}Props {`, ...props.map((p) => `  ${p}: ${propTypes.get(p)};`), "}", "");
      params = `(${destructure}: ${name}Props)`;
    } else {
      params = `(${destructure})`;
    }
  }
  lines.push(`export function ${name}${params} {`, "  return (", body, "  );", "}", "");
  const componentCode = lines.join(nl);

  // ---- The original file ----
  const callSite = `<${name}${keyAttr ? ` ${keyAttr.getText(sf)}` : ""}${props.map((p) => ` ${p}={${p}}`).join("")} />`;
  const edits: Array<{ start: number; end: number; text: string }> = [{ start: elStart, end: elEnd, text: callSite }];
  for (const d of exportFromOriginal) {
    const isExported = d.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) edits.push({ start: d.getStart(sf), end: d.getStart(sf), text: "export " });
  }
  const lastImport = [...sf.statements].reverse().find(ts.isImportDeclaration);
  const importSpec = relSpecifier(fileDir, componentFile, extStyle);
  const importLine = `import { ${name} } from ${JSON.stringify(importSpec)};`;
  if (lastImport) edits.push({ start: lastImport.end, end: lastImport.end, text: `${nl}${importLine}` });
  else edits.push({ start: 0, end: 0, text: `${importLine}${nl}${nl}` });
  let next = applyEdits(code, edits);
  next = dropUnusedImports(
    next,
    file,
    imports.map((i) => i.binding.getText(sf)),
  );

  const at = next.indexOf(callSite);
  const before = next.slice(0, at);
  return {
    code: next,
    line: before.split("\n").length,
    column: at - (before.lastIndexOf("\n") + 1) + 1,
    component: { file: componentFile, code: componentCode },
    props,
    tag,
  };
}

/** Re-point a relative import specifier written in `fromDir` so it works from `toDir`. */
function relSpecifierRaw(fromDir: string, spec: string, toDir: string): string {
  const target = path.posix.normalize(path.posix.join(fromDir, spec));
  let rel = path.posix.relative(toDir, target);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

export function applyEdits(code: string, edits: Array<{ start: number; end: number; text: string }>): string {
  let out = code;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/**
 * Remove the import bindings (as written, e.g. `StatusPill` or `Foo as Bar`) that nothing in
 * `code` uses any more; a declaration left with no bindings goes entirely.
 */
export function dropUnusedImports(code: string, file: string, bindings: string[]): string {
  if (!bindings.length) return code;
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const used = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n)) return;
    if (ts.isIdentifier(n)) used.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const local = (b: ts.Node): string => (ts.isImportSpecifier(b) || ts.isNamespaceImport(b) ? b.name.text : (b as ts.ImportClause).name!.text);
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    const c = st.importClause;
    const all: ts.Node[] = [];
    if (c.name) all.push(c);
    if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) all.push(c.namedBindings);
    if (c.namedBindings && ts.isNamedImports(c.namedBindings)) all.push(...c.namedBindings.elements);
    const drop = all.filter((b) => {
      const text = ts.isImportClause(b) ? b.name!.text : b.getText(sf);
      return bindings.includes(text) && !used.has(local(b));
    });
    if (!drop.length) continue;
    if (drop.length === all.length) {
      const nl = /^[ \t]*\r?\n/.exec(code.slice(st.end));
      edits.push({ start: st.getStart(sf), end: st.end + (nl ? nl[0].length : 0), text: "" });
      continue;
    }
    if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
      const els = c.namedBindings.elements;
      const keep = els.filter((e) => !drop.includes(e));
      if (keep.length !== els.length) {
        const text = keep.length ? `{ ${keep.map((e) => e.getText(sf)).join(", ")} }` : "";
        if (keep.length) edits.push({ start: c.namedBindings.getStart(sf), end: c.namedBindings.end, text });
        else if (c.name) edits.push({ start: c.name.end, end: c.namedBindings.end, text: "" });
      }
    }
    if (c.name && drop.includes(c) && c.namedBindings) {
      edits.push({ start: c.name.getStart(sf), end: c.namedBindings.getStart(sf), text: "" });
    }
  }
  return applyEdits(code, edits);
}

export interface ExtractComponentResult {
  /** The original file (root-relative, POSIX). */
  file: string;
  /** The new component's file. */
  componentFile: string;
  name: string;
  /** Where `<Name … />` now starts (`file:line:col`), and the element's call site before. */
  src: string;
  from: string;
  props: string[];
  tag: string;
  diffs: FileDiff[];
}

/** The folder new components go in: the first configured components folder that exists, else `fallback`. */
export function componentsFolder(root: string, fallback: string): string {
  const dirs = loadConfig(root).components ?? ["src/components"];
  for (const d of dirs) {
    try {
      if (statSync(path.resolve(root, d)).isDirectory()) return d.replace(/\\/g, "/").replace(/\/+$/, "");
    } catch {
      /* not there */
    }
  }
  return fallback;
}

/**
 * Extract the element at call site `src` into a new component file named `name` on disk:
 * writes the new file and rewrites the original, or changes nothing and throws
 * {@link ExtractComponentError}.
 */
export async function extractComponent(root: string, opts: { src: string; name: string }): Promise<ExtractComponentResult> {
  let loc;
  try {
    loc = resolveSource(root, opts.src);
  } catch (e) {
    throw new ExtractComponentError("invalid", (e as Error).message);
  }
  const abs = loc.abs;
  const code = await readResolved(loc);
  const dir = componentsFolder(root, path.posix.dirname(loc.file));
  let taken: string[] = [];
  try {
    taken = componentCatalog(root).map((c) => c.name);
  } catch {
    /* best effort: the file-exists check below still applies */
  }
  const out = rewriteExtractComponent(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, opts.name, { dir, taken });
  const newAbs = resolveInsideRoot(root, out.component.file);
  if (existsSync(newAbs)) throw new ExtractComponentError("exists", `${out.component.file} already exists. Pick another name.`);
  assertInDesignerScope(root, [abs, newAbs]);
  await writeFile(newAbs, out.component.code, { encoding: "utf8", flag: "wx" });
  try {
    commitSource(loc, out.code);
  } catch (e) {
    await unlink(newAbs).catch(() => undefined);
    throw e;
  }
  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-extract-diff-"));
  const diffs: FileDiff[] = [];
  try {
    diffs.push(await buildFileDiff(tmp, loc.file, Buffer.from(code), Buffer.from(out.code)));
    diffs.push(await buildFileDiff(tmp, out.component.file, null, Buffer.from(out.component.code)));
  } catch {
    /* diffs are a nicety */
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: loc.file,
    componentFile: out.component.file,
    name: opts.name,
    src: `${loc.file}:${out.line}:${out.column}`,
    from: opts.src,
    props: out.props,
    tag: out.tag,
    diffs,
  };
}
