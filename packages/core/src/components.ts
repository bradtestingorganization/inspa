/**
 * Component catalog (#210): the repo's real React components, their props and
 * where they are used, so the designer can browse the design system that the
 * agent works with (MISSION principle 2).
 *
 * Parsing uses the TypeScript compiler API (`typescript`, which every React + TS
 * app already has). Only the syntax tree is used, no type checker or program:
 * one file at a time, fast, and nothing outside the project root is read. So
 * props come from what is written in the component's own file (its interface,
 * type alias or inline type, plus local type aliases for unions); props inherited
 * from imported types such as `ButtonHTMLAttributes<…>` are listed under
 * `extends` rather than expanded. Union type aliases imported from relative
 * modules (`import type { InvoiceStatus } from "../data/invoices.js"`) are read one
 * level deep so their values show up (#338).
 *
 * Components: exported PascalCase function/const declarations in `.tsx`/`.jsx`
 * files (tests and stories skipped) whose body renders JSX, or that are wrapped
 * in `forwardRef`/`memo`. Components in the configured shared directories
 * (`inspa.config.json` `components`, default `src/components`) are marked
 * `shared` and listed first.
 *
 * Call sites: JSX elements named like the component in any source file. Matching
 * is by name (not by import), which is what the overlay's `<Name>` labels use too.
 *
 * Scans are cached per root and per file by mtime + size (#958, `file-cache.ts`):
 * only changed, added or removed files (or files whose imported type modules
 * changed) are re-read and re-parsed. Results are returned as copies.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { type InspaConfig, loadConfig, walkProjectFiles } from "./context.js";
import { FileCache } from "./file-cache.js";
import { isNextProject } from "./routes.js";

export interface ComponentProp {
  name: string;
  /** The type as written, e.g. `"primary" | "secondary"` or `ReactNode`. */
  type: string;
  optional: boolean;
  /** Literal values when the type is a union of literals (through local type aliases too). */
  values?: string[];
  /** Which of `values` are numbers in the type (`1 | 2`), so they are written `{1}` and not `"1"`. */
  numbers?: string[];
  /** Default from the parameter destructuring, as written (strings unquoted). */
  default?: string;
  /** JSDoc text on the prop, if any. */
  description?: string;
  /** Only seen in the destructuring (it comes from an `extends` type), so `type` is empty. */
  inherited?: boolean;
  /**
   * A slot (Figma / Webflow slots): the prop takes JSX. `node` for `ReactNode`, `ReactElement`,
   * `JSX.Element`, `children` and `*Slot` props; `render` for a render prop (a function that
   * returns JSX, e.g. `renderItem: (item: T) => ReactNode`). See {@link slotKindOf}.
   */
  slot?: "node" | "render";
}

export interface CatalogComponent {
  name: string;
  /** Relative to root (POSIX). */
  file: string;
  line: number;
  /** Directory of `file` (POSIX), for grouping. */
  folder: string;
  /** In a configured shared components directory (default `src/components`). */
  shared: boolean;
  props: ComponentProp[];
  /** Types the props extend or intersect that are not declared in the file, e.g. `ButtonHTMLAttributes<HTMLButtonElement>`. */
  extends: string[];
  /** JSDoc text on the component, if any. */
  description?: string;
  /** Number of JSX call sites in the app. */
  uses: number;
}

export interface CallSiteProp {
  name: string;
  /** Literal value (strings unquoted), `true` for a bare attribute, or the expression text in braces. */
  value: string;
  /** True for string/number/boolean literals and bare attributes. */
  literal: boolean;
}

export interface CallSite {
  /** The tag name as written, e.g. `Button` or `Ui.Button`. */
  tag: string;
  /** Relative to root (POSIX). */
  file: string;
  line: number;
  column: number;
  /** `file:line:column`, the same as the overlay's `data-inspa-usage` stamp. */
  src: string;
  props: CallSiteProp[];
  /** Spread attributes, e.g. `{...rest}`. */
  spreads: string[];
  /** The opening tag as one line, e.g. `<Button variant="ghost" size="sm">`. */
  text: string;
}

export interface ComponentDetail extends CatalogComponent {
  callSites: CallSite[];
  /**
   * CSS custom properties (design tokens) the component's source uses, in order of
   * first use: `var(--name)` in its own file and in the local stylesheets it imports
   * (`import "./Button.css"`), the component library's "tokens it uses" (#338).
   */
  tokens: string[];
}

/** A component found in one file, before call sites are counted. */
export type ExtractedComponent = Omit<CatalogComponent, "file" | "folder" | "shared" | "uses">;

const COMPONENT_FILE = /\.(tsx|jsx)$/;
const SOURCE_FILE = /\.(tsx|jsx|ts|js|mts|mjs)$/;
const SKIP_FILE = /\.(test|spec|stories)\.[cm]?[jt]sx?$|\.d\.ts$/;
const PASCAL = /^[A-Z][A-Za-z0-9_]*$/;
const WRAPPERS = new Set(["forwardRef", "memo", "React.forwardRef", "React.memo"]);
const FC_TYPES = new Set(["FC", "FunctionComponent", "React.FC", "React.FunctionComponent", "VFC", "React.VFC"]);

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parse(text: string, file: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function lineOf(sf: ts.SourceFile, node: ts.Node): { line: number; column: number } {
  const p = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return { line: p.line + 1, column: p.character + 1 };
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);
}

function jsDocText(node: ts.Node): string | undefined {
  for (const d of ts.getJSDocCommentsAndTags(node)) {
    if (ts.isJSDoc(d) && d.comment) {
      const text = oneLine(ts.getTextOfJSDocComment(d.comment) ?? "");
      if (text) return text;
    }
  }
  return undefined;
}

function rendersJsx(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

type FnLike = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

/** The function and props type behind `const X = …` (arrow, function, forwardRef/memo wrapper). */
function unwrap(init: ts.Expression, sf: ts.SourceFile): { fn: FnLike; propsType?: ts.TypeNode; wrapped: boolean } | undefined {
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { fn: e, wrapped: false };
  if (ts.isCallExpression(e) && WRAPPERS.has(e.expression.getText(sf))) {
    const inner = e.arguments[0] && unwrap(e.arguments[0], sf);
    if (!inner) return undefined;
    // forwardRef<Ref, Props>(…) / memo<Props>(…)
    const name = e.expression.getText(sf);
    const args = e.typeArguments;
    const propsType = name.endsWith("forwardRef") ? args?.[1] : args?.[0];
    return { ...inner, ...(propsType && !inner.propsType ? { propsType } : {}), wrapped: true };
  }
  return undefined;
}

interface LocalTypes {
  interfaces: Map<string, ts.InterfaceDeclaration>;
  aliases: Map<string, ts.TypeAliasDeclaration>;
  /** The keys of each top-level object, and the items of each list of words: what `keyof typeof X` and `(typeof X)[number]` name. */
  keys: Map<string, string[]>;
}

/** What a top-level `const` lists: an object's keys, or an array's strings. */
export function constKeys(sf: ts.SourceFile): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of sf.statements) {
    if (!ts.isVariableStatement(s)) continue;
    for (const d of s.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      let e: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
      const words = ts.isObjectLiteralExpression(e)
        ? e.properties.map((p) => (p.name && !ts.isComputedPropertyName(p.name) ? memberName(p.name, sf) : undefined))
        : ts.isArrayLiteralExpression(e)
          ? e.elements.map((x) => (ts.isStringLiteral(x) ? x.text : undefined))
          : [];
      // One that can't be read (a spread, a computed key) leaves the list incomplete.
      if (words.length && words.every((w) => w !== undefined)) out.set(d.name.text, words as string[]);
    }
  }
  return out;
}

function localTypes(sf: ts.SourceFile): LocalTypes {
  const interfaces = new Map<string, ts.InterfaceDeclaration>();
  const aliases = new Map<string, ts.TypeAliasDeclaration>();
  for (const s of sf.statements) {
    if (ts.isInterfaceDeclaration(s)) interfaces.set(s.name.text, s);
    else if (ts.isTypeAliasDeclaration(s)) aliases.set(s.name.text, s);
  }
  return { interfaces, aliases, keys: constKeys(sf) };
}

function literalText(t: ts.TypeNode): string | undefined {
  if (ts.isLiteralTypeNode(t)) {
    const l = t.literal;
    if (ts.isStringLiteral(l) || ts.isNoSubstitutionTemplateLiteral(l)) return l.text;
    if (ts.isNumericLiteral(l)) return l.text;
    if (l.kind === ts.SyntaxKind.TrueKeyword) return "true";
    if (l.kind === ts.SyntaxKind.FalseKeyword) return "false";
    if (l.kind === ts.SyntaxKind.NullKeyword) return "null";
    if (ts.isPrefixUnaryExpression(l) && ts.isNumericLiteral(l.operand)) return `-${l.operand.text}`;
  }
  if (t.kind === ts.SyntaxKind.UndefinedKeyword) return "undefined";
  return undefined;
}

/** Literal values of a union (or a single literal), following local type aliases. */
function unionValues(t: ts.TypeNode, types: LocalTypes, depth = 0): string[] | undefined {
  if (depth > 5) return undefined;
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && !t.typeArguments) {
    const alias = types.aliases.get(t.typeName.text);
    return alias ? unionValues(alias.type, types, depth + 1) : undefined;
  }
  // `keyof typeof SIZES`, `(typeof SIZES)[number]`
  const list = ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.KeyOfKeyword ? t.type : ts.isIndexedAccessTypeNode(t) ? t.objectType : undefined;
  if (list) {
    let of = list;
    while (ts.isParenthesizedTypeNode(of)) of = of.type;
    return ts.isTypeQueryNode(of) && ts.isIdentifier(of.exprName) ? types.keys.get(of.exprName.text) : undefined;
  }
  const parts = ts.isUnionTypeNode(t) ? t.types : [t];
  const out: string[] = [];
  for (const p of parts) {
    const lit = literalText(p);
    if (lit !== undefined) {
      if (lit !== "undefined") out.push(lit);
      continue;
    }
    const nested = unionValues(p, types, depth + 1);
    if (!nested) return undefined;
    out.push(...nested);
  }
  return out.length ? out : undefined;
}

/** The values of a union that are numbers in it, following local type aliases. */
function unionNumbers(t: ts.TypeNode, types: LocalTypes, depth = 0): string[] {
  if (depth > 5) return [];
  if (ts.isParenthesizedTypeNode(t)) return unionNumbers(t.type, types, depth);
  if (ts.isUnionTypeNode(t)) return t.types.flatMap((p) => unionNumbers(p, types, depth + 1));
  if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName)) {
    const alias = types.aliases.get(t.typeName.text);
    return alias ? unionNumbers(alias.type, types, depth + 1) : [];
  }
  return ts.isLiteralTypeNode(t) && (ts.isNumericLiteral(t.literal) || ts.isPrefixUnaryExpression(t.literal)) ? [literalText(t)!] : [];
}

function memberName(name: ts.PropertyName, sf: ts.SourceFile): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return name.getText(sf);
}

interface PropsShape {
  props: ComponentProp[];
  extends: string[];
}

/** Collect members of a props type node, expanding local interfaces/aliases. */
function collectProps(t: ts.TypeNode, sf: ts.SourceFile, types: LocalTypes, out: PropsShape, seen: Set<string>): void {
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isTypeLiteralNode(t)) return addMembers(t.members, sf, types, out);
  if (ts.isIntersectionTypeNode(t)) {
    for (const p of t.types) collectProps(p, sf, types, out, seen);
    return;
  }
  if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && !seen.has(t.typeName.text)) {
    const name = t.typeName.text;
    const iface = types.interfaces.get(name);
    if (iface) {
      seen.add(name);
      for (const h of iface.heritageClauses ?? []) {
        for (const ht of h.types) {
          const base = ht.expression;
          const local = ts.isIdentifier(base) && !ht.typeArguments ? base.text : undefined;
          if (local && (types.interfaces.has(local) || types.aliases.has(local))) {
            collectProps(ts.factory.createTypeReferenceNode(local), sf, types, out, seen);
          } else out.extends.push(oneLine(ht.getText(sf)));
        }
      }
      return addMembers(iface.members, sf, types, out);
    }
    const alias = types.aliases.get(name);
    if (alias) {
      seen.add(name);
      return collectProps(alias.type, sf, types, out, seen);
    }
  }
  // Anything else (imported types, utility types like Omit<…>): listed, not expanded.
  const text = oneLine(t.getText(sf));
  if (text && !out.extends.includes(text)) out.extends.push(text);
}

function addMembers(members: ts.NodeArray<ts.TypeElement>, sf: ts.SourceFile, types: LocalTypes, out: PropsShape) {
  for (const m of members) {
    if (!ts.isPropertySignature(m) && !ts.isMethodSignature(m)) continue;
    const name = memberName(m.name, sf);
    const type = ts.isPropertySignature(m)
      ? m.type
        ? oneLine(m.type.getText(sf))
        : "any"
      : oneLine(m.getText(sf).slice(m.name.getText(sf).length).replace(/^\??/, "").replace(/;$/, ""));
    const values = ts.isPropertySignature(m) && m.type ? unionValues(m.type, types) : undefined;
    const numbers = values && ts.isPropertySignature(m) && m.type ? unionNumbers(m.type, types) : [];
    const description = jsDocText(m);
    const slot = slotKindOf(m, name, sf, types);
    const prop: ComponentProp = {
      name,
      type,
      optional: !!m.questionToken,
      ...(values ? { values } : {}),
      ...(numbers.length ? { numbers } : {}),
      ...(description ? { description } : {}),
      ...(slot ? { slot } : {}),
    };
    const at = out.props.findIndex((p) => p.name === name);
    if (at >= 0) out.props[at] = prop;
    else out.props.push(prop);
  }
}

/** React's JSX-valued types, as written (with or without the `React.` namespace). */
const NODE_TYPE = /^(?:React\.)?(?:ReactNode|ReactElement|ReactChild|ReactFragment|ReactPortal)(?:<.*>)?$|^(?:React\.)?JSX\.Element$/;

/** Does type `t` take JSX: one of React's node types, or a union with one (`ReactNode | string`), through local aliases. */
function isNodeType(t: ts.TypeNode, sf: ts.SourceFile, types: LocalTypes, depth = 0): boolean {
  if (depth > 5) return false;
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isUnionTypeNode(t)) return t.types.some((p) => isNodeType(p, sf, types, depth + 1));
  if (ts.isTypeReferenceNode(t)) {
    if (NODE_TYPE.test(oneLine(t.getText(sf)))) return true;
    if (ts.isIdentifier(t.typeName) && !t.typeArguments) {
      const alias = types.aliases.get(t.typeName.text);
      if (alias) return isNodeType(alias.type, sf, types, depth + 1);
    }
  }
  return false;
}

/** A function type (or a union with one) whose return type takes JSX: a render prop. */
function isRenderType(t: ts.TypeNode, sf: ts.SourceFile, types: LocalTypes, depth = 0): boolean {
  if (depth > 5) return false;
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isFunctionTypeNode(t)) return isNodeType(t.type, sf, types);
  if (ts.isUnionTypeNode(t)) return t.types.some((p) => isRenderType(p, sf, types, depth + 1));
  if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && !t.typeArguments) {
    const alias = types.aliases.get(t.typeName.text);
    if (alias) return isRenderType(alias.type, sf, types, depth + 1);
  }
  return false;
}

/**
 * Is a member a slot? `children`, a `*Slot` name, or a type that takes JSX (`ReactNode`,
 * `ReactElement<…>`, `JSX.Element`, unions with them, local aliases of them) is a `node` slot;
 * a function (property or method) returning one of those is a `render` slot.
 */
function slotKindOf(m: ts.PropertySignature | ts.MethodSignature, name: string, sf: ts.SourceFile, types: LocalTypes): "node" | "render" | undefined {
  if (ts.isMethodSignature(m)) return m.type && isNodeType(m.type, sf, types) ? "render" : undefined;
  const t = m.type;
  if (t && isRenderType(t, sf, types)) return "render";
  if (t && isNodeType(t, sf, types)) return "node";
  if (name === "children" || /^[a-z]\w*Slot$/.test(name)) {
    // `children: string` is still the element's content; a function child is a render prop.
    if (t && (ts.isFunctionTypeNode(t) || /=>/.test(t.getText(sf)))) return "render";
    return "node";
  }
  return undefined;
}

function defaultText(e: ts.Expression, sf: ts.SourceFile): string {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  return oneLine(e.getText(sf));
}

/** Defaults from `({ variant = "primary", size: s = "md" }) => …`. */
function destructuredDefaults(param: ts.ParameterDeclaration | undefined, sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  if (!param || !ts.isObjectBindingPattern(param.name)) return out;
  for (const el of param.name.elements) {
    if (el.dotDotDotToken || !el.initializer) continue;
    const key = el.propertyName ? memberName(el.propertyName, sf) : ts.isIdentifier(el.name) ? el.name.text : undefined;
    if (key) out.set(key, defaultText(el.initializer, sf));
  }
  return out;
}

function buildComponent(
  name: string,
  decl: ts.Node,
  fn: FnLike,
  explicitType: ts.TypeNode | undefined,
  sf: ts.SourceFile,
  types: LocalTypes,
): ExtractedComponent {
  const param = fn.parameters[0];
  const shape: PropsShape = { props: [], extends: [] };
  const typeNode = explicitType ?? param?.type;
  if (typeNode) collectProps(typeNode, sf, types, shape, new Set());
  for (const [key, value] of destructuredDefaults(param, sf)) {
    const p = shape.props.find((x) => x.name === key);
    if (p) p.default = value;
    else shape.props.push({ name: key, type: "", optional: true, default: value, inherited: true });
  }
  const description = jsDocText(decl);
  return {
    name,
    line: lineOf(sf, decl).line,
    props: shape.props,
    extends: shape.extends,
    ...(description ? { description } : {}),
  };
}

/**
 * Reads the text of a relative module (`"../data/invoices.js"`) imported by the file
 * being scanned, or undefined. Lets union props use type aliases from other files.
 */
export type ImportReader = (specifier: string) => string | undefined;

/**
 * Add the type aliases a file imports from relative modules (`import type { Status }
 * from "./types"`) to its local types, one level deep, so `status: Status` gets the
 * union's values (#338). Renames (`{ Status as S }`) are followed.
 */
function addImportedAliases(sf: ts.SourceFile, types: LocalTypes, read: ImportReader): void {
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
    const spec = s.moduleSpecifier.text;
    const named = s.importClause?.namedBindings;
    if (!spec.startsWith(".") || !named || !ts.isNamedImports(named)) continue;
    const wanted = named.elements.filter((e) => !types.aliases.has(e.name.text) && !types.interfaces.has(e.name.text));
    if (!wanted.length) continue;
    const text = read(spec);
    if (!text) continue;
    const other = localTypes(parse(text, spec.replace(/\.[cm]?js$/, ".ts")));
    for (const e of wanted) {
      const alias = other.aliases.get((e.propertyName ?? e.name).text);
      if (alias) types.aliases.set(e.name.text, alias);
    }
    for (const [name, words] of other.keys) if (!types.keys.has(name)) types.keys.set(name, words);
  }
}

/**
 * The exported components declared in one `.tsx`/`.jsx` file, with their props.
 * Pure (no file access) unless `readImport` is given, so prop extraction can be
 * unit tested on strings. `unexported` also reads the ones the file keeps to itself.
 */
export function extractComponents(text: string, file = "Component.tsx", readImport?: ImportReader, unexported = false): ExtractedComponent[] {
  const sf = parse(text, file);
  const types = localTypes(sf);
  if (readImport) addImportedAliases(sf, types, readImport);
  const out: ExtractedComponent[] = [];
  // Exported on a line of their own: `export { Button, buttonVariants }` (how shadcn/ui writes its parts), `export default Button`.
  const listed = new Set<string>();
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s) && !s.moduleSpecifier && s.exportClause && ts.isNamedExports(s.exportClause)) {
      for (const e of s.exportClause.elements) if (!e.propertyName) listed.add(e.name.text);
    } else if (ts.isExportAssignment(s) && ts.isIdentifier(s.expression)) listed.add(s.expression.text);
  }
  const exported = (s: ts.Statement, name: string) => unexported || hasModifier(s, ts.SyntaxKind.ExportKeyword) || listed.has(name);
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name && !exported(s, s.name.text)) continue;
    if (ts.isFunctionDeclaration(s) && s.name && PASCAL.test(s.name.text) && s.body && rendersJsx(s.body)) {
      out.push(buildComponent(s.name.text, s, s, undefined, sf, types));
    } else if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !PASCAL.test(d.name.text) || !d.initializer || !exported(s, d.name.text)) continue;
        const u = unwrap(d.initializer, sf);
        if (!u || (!u.wrapped && (!u.fn.body || !rendersJsx(u.fn.body)))) continue;
        // `const X: FC<Props> = …`
        let fcType: ts.TypeNode | undefined;
        if (d.type && ts.isTypeReferenceNode(d.type) && FC_TYPES.has(d.type.typeName.getText(sf))) fcType = d.type.typeArguments?.[0];
        out.push(buildComponent(d.name.text, s, u.fn, u.propsType ?? fcType, sf, types));
      }
    }
  }
  return out;
}

/** Every JSX element named `name` (`<Button …>` / `<Ui.Button …/>`) in one file. */
export function findCallSites(text: string, file: string, name?: string): CallSite[] {
  const sf = parse(text, file);
  const out: CallSite[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf);
      if ((name === undefined && /^[A-Z]/.test(tag)) || tag === name) out.push(callSite(n, tag, sf, file));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function callSite(n: ts.JsxOpeningElement | ts.JsxSelfClosingElement, tag: string, sf: ts.SourceFile, file: string): CallSite {
  const { line, column } = lineOf(sf, n);
  const props: CallSiteProp[] = [];
  const spreads: string[] = [];
  for (const a of n.attributes.properties) {
    if (ts.isJsxSpreadAttribute(a)) {
      spreads.push(oneLine(a.getText(sf)));
      continue;
    }
    const pname = a.name.getText(sf);
    const init = a.initializer;
    if (!init) props.push({ name: pname, value: "true", literal: true });
    else if (ts.isStringLiteral(init)) props.push({ name: pname, value: init.text, literal: true });
    else if (ts.isJsxExpression(init) && init.expression) {
      const e = init.expression;
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) props.push({ name: pname, value: e.text, literal: true });
      else if (ts.isNumericLiteral(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) {
        props.push({ name: pname, value: e.getText(sf), literal: true });
      } else {
        const t = oneLine(e.getText(sf));
        props.push({ name: pname, value: `{${t.length > 60 ? `${t.slice(0, 57)}…` : t}}`, literal: false });
      }
    } else props.push({ name: pname, value: oneLine(init.getText(sf)), literal: false });
  }
  const full = oneLine(n.getText(sf));
  const tagText = full.length > 160 ? `${full.slice(0, 157)}…` : full;
  return { file, line, column, src: `${file}:${line}:${column}`, tag, props, spreads, text: tagText };
}

const toPosix = (p: string) => p.split(path.sep).join("/");

const NEXT_APP_SPECIAL = /^(?:src\/)?app\/(?:.*\/)?(?:page|layout|template|loading|error|global-error|not-found|default|route)\.(?:js|jsx|ts|tsx|mjs)$/;
const NEXT_PAGES_FILE = /^(?:src\/)?pages\/.+\.(?:js|jsx|ts|tsx|mjs)$/;

/**
 * A Next.js route or special file (#1216), given its project-relative POSIX path:
 * `page`/`layout`/`template`/`loading`/`error`/`global-error`/`not-found`/`default`/`route`
 * under `app/` or `src/app/`, or any file under `pages/` or `src/pages/` (including `_app`
 * and `_document`). These are screens, not reusable components. Only meaningful in a Next app.
 */
export function isNextRouteFile(rel: string): boolean {
  return NEXT_APP_SPECIAL.test(rel) || NEXT_PAGES_FILE.test(rel);
}

function inDirs(rel: string, dirs: string[]): boolean {
  return dirs.some((d) => {
    const dir = toPosix(path.normalize(d)).replace(/\/+$/, "").replace(/^\.\//, "");
    return dir === "." || dir === "" || rel === dir || rel.startsWith(`${dir}/`);
  });
}

/** Source files tried for a relative import specifier, in order (`./x.js` → `./x.ts`, `./x.tsx`, …). */
export function importCandidates(spec: string): string[] {
  const bare = spec.replace(/\.[cm]?[jt]sx?$/, "");
  const exts = [".ts", ".tsx", ".d.ts", ".js", ".jsx"];
  const out = [spec, ...exts.map((e) => bare + e), ...exts.map((e) => `${bare}/index${e}`)];
  return [...new Set(out)];
}

/** Text of a relative import of `fromFile` (absolute), staying inside `root`. */
function readRelative(root: string, fromFile: string, spec: string, dep?: (abs: string) => void): string | undefined {
  for (const c of importCandidates(spec)) {
    const abs = path.resolve(path.dirname(fromFile), c);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
    dep?.(abs);
    try {
      return readFileSync(abs, "utf8");
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

/** CSS custom property names used as `var(--name…)` in `text`, in order of first use. */
export function cssVarsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** Relative stylesheet imports of a module: `import "./Button.css"`, `import s from "./x.module.css"`. */
export function cssImportsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*import\s+(?:[^"';]+\s+from\s+)?["'](\.{1,2}\/[^"']+\.(?:css|scss|sass|less))["']/gm)) {
    if (!out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/** The tokens a component file uses: its own `var(--…)`s, then those of the local stylesheets it imports. */
export function componentTokens(root: string, file: string): string[] {
  const abs = path.resolve(root);
  const full = path.resolve(abs, file);
  let text: string;
  try {
    text = readFileSync(full, "utf8");
  } catch {
    return [];
  }
  const out = cssVarsIn(text);
  for (const spec of cssImportsIn(text)) {
    const css = readRelative(abs, full, spec);
    if (css) for (const t of cssVarsIn(css)) if (!out.includes(t)) out.push(t);
  }
  return out;
}

interface Scan {
  components: Array<ExtractedComponent & { file: string; folder: string; shared: boolean }>;
  callSites: Map<string, CallSite[]>;
}

/** What one source file contributes to a scan; cached per file (#958). */
interface FileScan {
  components: ExtractedComponent[];
  callSites: CallSite[];
  /** The component the file exports as its default. */
  main?: string;
  /** Default imports, by the name this file gives each: `import Link from "@/components/Link"`. */
  imports: { as: string; from: string }[];
}

/** One cache per project root: a file is re-parsed only when it (or a module it reads types from) changed. */
const scanCaches = new Map<string, FileCache<FileScan>>();

function scanCache(abs: string): FileCache<FileScan> {
  let c = scanCaches.get(abs);
  if (!c) scanCaches.set(abs, (c = new FileCache<FileScan>()));
  return c;
}

/** Files parsed (cache misses) for `root` since its cache was created; for tests and benchmarks. */
export function componentScanParses(root: string): number {
  return scanCaches.get(path.resolve(root))?.computed ?? 0;
}

/** Forget cached parse results (one root, or all). */
export function clearComponentCache(root?: string): void {
  if (root === undefined) scanCaches.clear();
  else scanCaches.delete(path.resolve(root));
}

function scanFile(abs: string, f: string, rel: string, dep: (p: string) => void): FileScan {
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch {
    return { components: [], callSites: [], imports: [] };
  }
  const components = COMPONENT_FILE.test(f) ? extractComponents(text, rel, (spec) => readRelative(abs, f, spec, dep)) : [];
  const callSites = text.includes("<") ? findCallSites(text, rel) : [];
  const main = /^export\s+default\s+(?:async\s+)?(?:function\s+)?([A-Z]\w*)/m.exec(text)?.[1];
  const imports = [...text.matchAll(/^import\s+([A-Z]\w*)\s*(?:,\s*\{[^}]*\}\s*)?from\s*["']([^"'\n]+)["']/gm)].map((m) => ({ as: m[1]!, from: m[2]! }));
  return { components, callSites, imports, ...(main ? { main } : {}) };
}

const moduleOf = (file: string) => file.replace(/\.[^./]+$/, "").replace(/\/index$/, "");

/** The names `file` gives to components that call themselves something else: `Link` for the `CustomLink` it imports. */
function renamedIn(file: string, imports: FileScan["imports"], mains: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const { as, from } of imports) {
    let main: string | undefined;
    if (from.startsWith(".")) main = mains.get(moduleOf(path.posix.join(path.posix.dirname(file), from)));
    else {
      const tail = moduleOf(from.replace(/^[@~#]?\//, ""));
      main = mains.get(tail) ?? mains.get(`src/${tail}`);
    }
    if (main && main !== as) out.set(as, main);
  }
  return out;
}

function scan(root: string, config: InspaConfig): Scan {
  const abs = path.resolve(root);
  const shared = config.components ?? ["src/components"];
  // In a Next app, route files render JSX but are screens (#1216): their call sites still
  // count, but their default exports are not Library components. Explicit dirs win.
  const next = isNextProject(abs);
  const isRoute = (rel: string) => next && isNextRouteFile(rel) && !(config.components && inDirs(rel, config.components));
  const cache = scanCache(abs);
  const seen = new Set<string>();
  const components: Scan["components"] = [];
  const callSites = new Map<string, CallSite[]>();
  const files: { rel: string; result: FileScan }[] = [];
  const mains = new Map<string, string>();
  for (const f of walkProjectFiles(abs)) {
    if (!SOURCE_FILE.test(f) || SKIP_FILE.test(f)) continue;
    seen.add(f);
    const rel = toPosix(path.relative(abs, f));
    const result = cache.get(f, (dep) => scanFile(abs, f, rel, dep));
    if (!result) continue;
    for (const c of isRoute(rel) ? [] : result.components) {
      components.push({ ...c, file: rel, folder: path.posix.dirname(rel), shared: inDirs(rel, shared) });
    }
    files.push({ rel, result });
    if (result.main) mains.set(moduleOf(rel), result.main);
  }
  for (const { rel, result } of files) {
    const renamed = renamedIn(rel, result.imports, mains);
    for (const site of result.callSites) {
      const name = renamed.get(site.tag) ?? site.tag;
      const list = callSites.get(name) ?? [];
      list.push(site);
      callSites.set(name, list);
    }
  }
  cache.prune(seen);
  components.sort((a, b) => Number(b.shared) - Number(a.shared) || a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
  return { components, callSites };
}

/**
 * Fill the component scan's per-file cache, yielding to the event loop every few milliseconds (#1285), so the first
 * catalog read of a project (the editor asks for it while the app's screens load) does not hold the server up for the
 * whole parse: on a busy hosted runner that held a designer's first text lookup for seconds. {@link componentCatalog}
 * and {@link componentDetail} then answer from the cache. Same files and results as their own scan; never throws.
 */
export async function warmComponentScan(root: string, sliceMs = 8): Promise<void> {
  const abs = path.resolve(root);
  const cache = scanCache(abs);
  let since = performance.now();
  try {
    for (const f of walkProjectFiles(abs)) {
      if (!SOURCE_FILE.test(f) || SKIP_FILE.test(f)) continue;
      const rel = toPosix(path.relative(abs, f));
      cache.get(f, (dep) => scanFile(abs, f, rel, dep));
      if (performance.now() - since >= sliceMs) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        since = performance.now();
      }
    }
  } catch {
    /* best effort: the synchronous scan reports any real error */
  }
}

/** All components in the app with props and usage counts; shared components first, then by folder and name. */
export function componentCatalog(root: string, config: InspaConfig = loadConfig(root)): CatalogComponent[] {
  const { components, callSites } = scan(root, config);
  // Copies, so a caller that mutates the result cannot corrupt the cache.
  return structuredClone(components.map((c) => ({ ...c, uses: callSites.get(c.name)?.length ?? 0 })));
}

/** The components (without `uses`) and every call site by tag, as copies: what the catalogue (#1607) builds on. */
export function componentScan(
  root: string,
  config: InspaConfig = loadConfig(root),
): { components: Omit<CatalogComponent, "uses">[]; callSites: Map<string, CallSite[]> } {
  const { components, callSites } = scan(root, config);
  return structuredClone({ components, callSites });
}

/**
 * One component with its call sites. `name` is the component name, or `file#Name`
 * to pick one of several components that share a name. Undefined if not found.
 */
export function componentDetail(root: string, name: string, config: InspaConfig = loadConfig(root)): ComponentDetail | undefined {
  const { components, callSites } = scan(root, config);
  const [file, comp] = name.includes("#") ? (name.split("#", 2) as [string, string]) : [undefined, name];
  const c = components.find((x) => x.name === comp && (file === undefined || x.file === file));
  if (!c) return undefined;
  const sites = callSites.get(c.name) ?? [];
  return structuredClone({ ...c, uses: sites.length, callSites: sites, tokens: componentTokens(root, c.file) });
}
