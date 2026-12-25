/**
 * Calls in the app's source and the shape each expects, read with the TypeScript compiler API (DA-5): `fetch`,
 * axios/ky style `x.get(url)`, `useQuery`/`useSWR` around them, tRPC procedures, with the type at the call site
 * (a generic, a cast, a return type), a zod/valibot schema the response is parsed with, or the name of the endpoint
 * (`/api/invoices` -> `Invoice`, the convention the sample-data feature already uses).
 */
import path from "node:path";
import { walkProjectFiles } from "@inspa/core";
import ts = require("typescript");
import { fixtureStem } from "../codec.js";
import { objectOf, type Shape, unionOf } from "../shape.js";
import type { ShapeSource } from "@inspa/protocol";

export interface Candidate {
  /** Only the address's own name says so (`/api/invoices` -> `Invoice`): anything written at a call wins. */
  byName?: boolean;
  kind: ShapeSource["kind"];
  shape: Shape;
  ref: string;
}
export interface FoundCall {
  key: string;
  /** Repo-relative file of the call. */
  file: string;
  candidates: Candidate[];
}

const SOURCE = /\.(?:tsx?|jsx?|mjs)$/;
const TEST = /\.(?:test|spec)\.|[\\/]__tests__[\\/]/;
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head"]);
const WRAPPERS = new Set(["useQuery", "useSuspenseQuery", "useInfiniteQuery", "useMutation", "useSWR", "useSWRImmutable", "useSWRInfinite"]);
/** A name for something that makes requests: `apiFetch`, `http`, `axiosInstance`, `request`. */
const CLIENT = /(?:fetch|axios|request|api|http|client|^ky)/i;
const ANY: Shape = { type: "any" };
const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");

export function createProjectProgram(root: string): ts.Program {
  const files = walkProjectFiles(root).filter((f) => SOURCE.test(f) && !/\.d\.ts$/.test(f));
  const options: ts.CompilerOptions = {
    ...aliasesOf(root),
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  };
  // The project's own types say what it expects; its libraries' (React, a component kit) only take time to read. The
  // ones a project writes its types with are kept, and so is a package that is there for its types (`@acme/types`).
  const typed = /^(?:@(?!types\/)[\w.-]+\/)?(?:[\w.]+-)*(?:types?|schemas?|contracts?|models?|dtos?|sdk)(?:-[\w.]+)*(?:\/|$)/;
  const packageOf = (file: string) => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? "";
  const host = ts.createCompilerHost(options);
  const cache = ts.createModuleResolutionCache(root, (f) => f, options);
  host.resolveModuleNameLiterals = (names, from) =>
    names.map((n) => {
      const r = ts.resolveModuleName(n.text, from, options, host, cache);
      const lib = r.resolvedModule?.isExternalLibraryImport && r.resolvedModule.resolvedFileName.includes("/node_modules/");
      if (lib && typed.test(packageOf(r.resolvedModule!.resolvedFileName))) return r;
      return lib && !/^(?:zod|valibot|@trpc\/|@graphql-typed-document-node)/.test(n.text) && !/node_modules\/(?:zod|valibot|@trpc)\//.test(from)
        ? { resolvedModule: undefined }
        : r;
    });
  return ts.createProgram(files, options, host);
}

/** The project's import aliases (`@/types`), from its own tsconfig, so a type behind one is found. */
function aliasesOf(root: string): ts.CompilerOptions {
  for (const name of ["tsconfig.app.json", "tsconfig.json", "jsconfig.json"]) {
    const file = path.join(root, name);
    if (!ts.sys.fileExists(file)) continue;
    const { paths, baseUrl, pathsBasePath } = ts.parseJsonConfigFileContent(ts.readConfigFile(file, ts.sys.readFile).config ?? {}, ts.sys, root).options;
    if (paths || baseUrl) return { ...(paths ? { paths } : {}), ...(baseUrl ? { baseUrl } : {}), ...(pathsBasePath ? { pathsBasePath } : {}) };
  }
  return {};
}

/** `Invoice` -> `Invoice`, `Invoice[]` -> element, `Promise<X>` -> X: the symbol worth naming as the source. */
function refOf(root: string, c: ts.TypeChecker, t: ts.Type, fallback: string): string {
  let cur = t;
  for (let n = 0; n < 3; n++) {
    if (c.isArrayType(cur)) cur = c.getTypeArguments(cur as ts.TypeReference)[0] ?? cur;
    else if (cur.symbol?.name === "Promise") cur = c.getTypeArguments(cur as ts.TypeReference)[0] ?? cur;
    else break;
  }
  const sym = cur.aliasSymbol ?? cur.symbol;
  const decl = sym?.declarations?.[0];
  if (!sym || !decl || sym.name === "__type" || sym.name === "__object") return fallback;
  return `${rel(root, decl.getSourceFile().fileName)}#${sym.name}`;
}

export function typeToShape(c: ts.TypeChecker, t: ts.Type, depth = 0, seen: ts.Type[] = []): Shape {
  const f = t.flags;
  if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.Never)) return ANY;
  if (f & ts.TypeFlags.Boolean) return { type: "boolean" };
  if (f & ts.TypeFlags.StringLiteral) return { type: "enum", values: [(t as ts.StringLiteralType).value] };
  if (f & ts.TypeFlags.NumberLiteral) return { type: "enum", values: [(t as ts.NumberLiteralType).value] };
  if (f & ts.TypeFlags.BooleanLiteral) return { type: "enum", values: [c.typeToString(t) === "true"] };
  if (f & ts.TypeFlags.StringLike) return { type: "string" };
  if (f & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) return { type: "number" };
  if (f & ts.TypeFlags.Null) return { type: "null" };
  if (f & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return ANY; // dropped from unions below
  if (f & ts.TypeFlags.Union) {
    const members = (t as ts.UnionType).types.filter((m) => !(m.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)));
    const u = unionOf(members.map((m) => typeToShape(c, m, depth, seen)));
    return u.type === "enum" && u.values.length === 2 && u.values.every((v) => typeof v === "boolean") ? { type: "boolean" } : u;
  }
  // A thing inside itself (a category's parent): not followed round.
  if (seen.includes(t)) return { type: "null" };
  if (depth > 6) return ANY;
  if (c.isArrayType(t)) return { type: "array", items: typeToShape(c, c.getTypeArguments(t as ts.TypeReference)[0]!, depth + 1, [...seen, t]) };
  if (c.isTupleType(t)) return { type: "array", items: ANY };
  if (t.symbol?.name === "Date") return { type: "string" };
  if (t.getCallSignatures().length) return ANY;
  if (!(f & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return ANY;
  const props: Record<string, Shape> = {};
  const optional: string[] = [];
  for (const p of c.getPropertiesOfType(t)) {
    const decl = p.valueDeclaration ?? p.declarations?.[0];
    props[p.name] = typeToShape(c, c.getTypeOfSymbolAtLocation(p, decl as ts.Node), depth + 1, [...seen, t]);
    if (p.flags & ts.SymbolFlags.Optional) optional.push(p.name);
  }
  const index = c.getIndexInfosOfType(t)[0];
  return objectOf(props, optional, index ? typeToShape(c, index.type, depth + 1, [...seen, t]) : undefined);
}

const isUsable = (s: Shape) => s.type === "object" || s.type === "array" || (s.type === "union" && s.of.some((m) => m.type === "object" || m.type === "array"));

// -- zod / valibot --------------------------------------------------------------------------------------------------

interface Z {
  shape: Shape;
  optional?: boolean;
}
const NS = new Set(["z", "v", "zod", "valibot", "s"]);

function litValues(e: ts.Expression | undefined): Array<string | number | boolean> {
  if (!e) return [];
  const els = ts.isArrayLiteralExpression(e) ? e.elements : [e];
  return els.flatMap(
    (x): Array<string | number | boolean> =>
      ts.isStringLiteralLike(x)
        ? [x.text]
        : ts.isNumericLiteral(x)
          ? [Number(x.text)]
          : x.kind === ts.SyntaxKind.TrueKeyword
            ? [true]
            : x.kind === ts.SyntaxKind.FalseKeyword
              ? [false]
              : [],
  );
}

function zodShape(c: ts.TypeChecker, e: ts.Expression, depth = 0): Z | null {
  if (depth > 12) return null;
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e))
    return zodShape(c, e.expression, depth + 1);
  if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
    if (ts.isIdentifier(e) && NS.has(e.text)) return null;
    let sym = c.getSymbolAtLocation(e);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = c.getAliasedSymbol(sym);
    const decl = sym?.valueDeclaration;
    return decl && ts.isVariableDeclaration(decl) && decl.initializer ? zodShape(c, decl.initializer, depth + 1) : null;
  }
  if (!ts.isCallExpression(e)) return null;
  const callee = e.expression;
  const arg = (n: number) => e.arguments[n];
  const sub = (x: ts.Expression | undefined): Shape => (x && zodShape(c, x, depth + 1)?.shape) || ANY;
  const object = (x: ts.Expression | undefined): { props: Record<string, Shape>; optional: string[] } => {
    const props: Record<string, Shape> = {};
    const optional: string[] = [];
    if (x && ts.isObjectLiteralExpression(x))
      for (const p of x.properties) {
        const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : undefined;
        if (!name || !ts.isPropertyAssignment(p)) continue;
        const z = zodShape(c, p.initializer, depth + 1);
        props[name] = z?.shape ?? ANY;
        if (z?.optional) optional.push(name);
      }
    return { props, optional };
  };
  const make = (name: string, nameArgs: () => Z | null): Z | null => {
    switch (name) {
      case "string":
      case "date":
      case "email":
      case "uuid":
      case "url":
      case "iso":
        return { shape: { type: "string" } };
      case "number":
      case "int":
      case "bigint":
        return { shape: { type: "number" } };
      case "boolean":
        return { shape: { type: "boolean" } };
      case "null":
        return { shape: { type: "null" } };
      case "any":
      case "unknown":
        return { shape: ANY };
      default:
        return nameArgs();
    }
  };
  if (ts.isPropertyAccessExpression(callee)) {
    const name = callee.name.text;
    const base = callee.expression;
    const isNs =
      (ts.isIdentifier(base) && NS.has(base.text)) || (ts.isPropertyAccessExpression(base) && ts.isIdentifier(base.expression) && NS.has(base.expression.text));
    if (isNs)
      return make(name, () => {
        switch (name) {
          case "literal":
            return { shape: { type: "enum", values: litValues(arg(0)) } };
          case "enum":
          case "nativeEnum":
          case "picklist":
            return { shape: { type: "enum", values: litValues(arg(0)) } };
          case "array":
            return { shape: { type: "array", items: sub(arg(0)) } };
          case "object":
          case "strictObject":
          case "looseObject": {
            const o = object(arg(0));
            return { shape: objectOf(o.props, o.optional) };
          }
          case "union":
            return { shape: unionOf(ts.isArrayLiteralExpression(arg(0)!) ? (arg(0) as ts.ArrayLiteralExpression).elements.map(sub) : []) };
          case "optional":
          case "nullish":
          case "exactOptional":
            return { shape: name === "nullish" ? unionOf([sub(arg(0)), { type: "null" }]) : sub(arg(0)), optional: true };
          case "nullable":
            return { shape: unionOf([sub(arg(0)), { type: "null" }]) };
          case "pipe":
            return zodShape(c, arg(0)!, depth + 1);
          default:
            return null;
        }
      });
    const inner = zodShape(c, base, depth + 1);
    if (!inner) return null;
    switch (name) {
      case "optional":
      case "default":
      case "catch":
        return { ...inner, optional: true };
      case "nullable":
        return { shape: unionOf([inner.shape, { type: "null" }]), optional: inner.optional };
      case "nullish":
        return { shape: unionOf([inner.shape, { type: "null" }]), optional: true };
      case "array":
        return { shape: { type: "array", items: inner.shape } };
      case "extend":
      case "merge": {
        const more =
          name === "extend"
            ? object(arg(0))
            : { props: (zodShape(c, arg(0)!, depth + 1)?.shape as Extract<Shape, { type: "object" }> | undefined)?.props ?? {}, optional: [] };
        const cur = inner.shape.type === "object" ? inner.shape : objectOf({});
        return {
          shape: objectOf({ ...(cur as Extract<Shape, { type: "object" }>).props, ...more.props }, [
            ...Object.keys((cur as Extract<Shape, { type: "object" }>).props).filter((k) => !(cur as Extract<Shape, { type: "object" }>).required.includes(k)),
            ...more.optional,
          ]),
        };
      }
      default:
        return inner; // .min(1), .describe(...), .trim() and the like do not change the shape
    }
  }
  // valibot's bare imports: object({...}), optional(x)
  if (ts.isIdentifier(callee)) {
    const fake = (n: string) => ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier("v"), n);
    if (["object", "array", "optional", "nullable", "nullish", "picklist", "literal", "union", "string", "number", "boolean", "pipe"].includes(callee.text)) {
      const call = ts.factory.createCallExpression(fake(callee.text), undefined, e.arguments);
      return zodShape(c, ts.setTextRange(call, e) as ts.Expression, depth + 1);
    }
  }
  return null;
}

// -- usage ---------------------------------------------------------------------------------------------------------

const singular = (w: string) => (/ies$/.test(w) ? `${w.slice(0, -3)}y` : /(?:ss|us)$/.test(w) ? w : w.replace(/s$/, ""));
const pascal = (w: string) => w.replace(/(?:^|[-_])(\w)/g, (_, ch: string) => ch.toUpperCase());

/** `[a, b.c]` reads on identifier `name` anywhere in `files`: `invoice.amount`, `invoice.customer.name`, `const { due } = invoice`. */
export function readFields(files: ts.SourceFile[], name: string): Shape | null {
  interface Tree {
    [k: string]: Tree;
  }
  const tree: Tree = {};
  const add = (p: string[]) => {
    let n = tree;
    for (const k of p) n = n[k] ??= {};
  };
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
      const chain: string[] = [];
      let cur: ts.Expression = node;
      while (ts.isPropertyAccessExpression(cur) || ts.isNonNullExpression(cur)) {
        if (ts.isPropertyAccessExpression(cur)) chain.unshift(cur.name.text);
        cur = cur.expression;
      }
      if (ts.isIdentifier(cur) && cur.text === name) {
        // Stop at a call (`invoice.items.map`): the field is `items`.
        const end = chain.findIndex((k) => ARRAY_METHODS.has(k));
        add(end < 0 ? chain : chain.slice(0, end));
      }
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      ts.isIdentifier(node.initializer) &&
      node.initializer.text === name
    ) {
      for (const el of node.name.elements) add([(el.propertyName ?? el.name).getText()]);
    }
    ts.forEachChild(node, visit);
  };
  for (const sf of files) visit(sf);
  const build = (n: Tree): Shape =>
    Object.keys(n).length ? objectOf(Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Object.keys(v).length ? build(v) : ANY]))) : ANY;
  return Object.keys(tree).length ? build(tree) : null;
}
const ARRAY_METHODS = new Set(["map", "filter", "length", "forEach", "find", "some", "every", "reduce", "slice", "join"]);

/** The words the app compares a field to or labels it by: `invoice.status === "paid"` gives `status: ["paid"]`. */
export function comparedWords(files: ts.SourceFile[]): Record<string, string[]> {
  const out = new Map<string, Set<string>>();
  const nameOf = (e: ts.Expression) => (ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : "");
  const add = (e: ts.Expression, word: string) => {
    const k = nameOf(e);
    if (!/(?:status|state|type|role|kind|priority|category|plan|tier|severity|stage)$/i.test(k) || !word || word.length > 30 || word === "all") return;
    (out.get(k) ?? out.set(k, new Set()).get(k)!).add(word);
  };
  const visit = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && /^[!=]==?$/.test(n.operatorToken.getText())) {
      if (ts.isStringLiteralLike(n.right)) add(n.left, n.right.text);
    } else if (ts.isSwitchStatement(n)) {
      for (const cl of n.caseBlock.clauses) if (ts.isCaseClause(cl) && ts.isStringLiteralLike(cl.expression)) add(n.expression, cl.expression.text);
    }
    ts.forEachChild(n, visit);
  };
  for (const sf of files) visit(sf);
  return Object.fromEntries([...out].map(([k, v]) => [k, [...v]]));
}

// -- calls ---------------------------------------------------------------------------------------------------------

/** The function a call names, when it is in the project (`getUsersUrl(params)`). */
function calledFn(c: ts.TypeChecker, e: ts.CallExpression): ts.FunctionLikeDeclaration | null {
  let sym = c.getSymbolAtLocation(e.expression);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = c.getAliasedSymbol(sym);
  const d = sym?.valueDeclaration;
  if (d && ts.isFunctionDeclaration(d)) return d;
  const init = d && ts.isVariableDeclaration(d) ? d.initializer : undefined;
  return init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : null;
}

/** What a function returns: its expression body, or its last `return`. */
function returned(fn: ts.FunctionLikeDeclaration): ts.Expression | undefined {
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return body;
  let out: ts.Expression | undefined;
  for (const st of body.statements) if (ts.isReturnStatement(st) && st.expression) out = st.expression;
  return out;
}

/** An address as written, each unknown part as `[name]`: a template, a sum, `new URL(path, base)`, a constant or a helper's result. */
function rawUrl(c: ts.TypeChecker, e: ts.Expression | undefined, depth = 0): string | null {
  if (!e || depth > 5) return null;
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return rawUrl(c, e.expression, depth + 1);
  const part = (x: ts.Expression): string => {
    const t = c.getTypeAtLocation(x);
    if (t.flags & ts.TypeFlags.StringLiteral) return (t as ts.StringLiteralType).value;
    let n = x;
    while (ts.isNonNullExpression(n) || ts.isAsExpression(n) || (ts.isCallExpression(n) && n.arguments.length === 1))
      n = ts.isCallExpression(n) ? n.arguments[0]! : n.expression;
    return `[${ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : "param"}]`;
  };
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => part(s.expression) + s.literal.text).join("");
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const side = (x: ts.Expression) =>
      (ts.isStringLiteralLike(x) || ts.isBinaryExpression(x) || ts.isTemplateExpression(x) ? rawUrl(c, x, depth + 1) : null) ?? part(x);
    return side(e.left) + side(e.right);
  }
  if (ts.isConditionalExpression(e)) return rawUrl(c, e.whenFalse, depth + 1) ?? rawUrl(c, e.whenTrue, depth + 1);
  if (ts.isNewExpression(e) && e.expression.getText() === "URL") return rawUrl(c, e.arguments?.[0], depth + 1);
  if (ts.isCallExpression(e)) {
    const fn = calledFn(c, e);
    return fn ? rawUrl(c, returned(fn), depth + 1) : null;
  }
  const t = c.getTypeAtLocation(e);
  if (t.flags & ts.TypeFlags.StringLiteral) return (t as ts.StringLiteralType).value;
  if (ts.isIdentifier(e)) {
    const d = c.getSymbolAtLocation(e)?.valueDeclaration;
    if (d && ts.isVariableDeclaration(d) && d.initializer) return rawUrl(c, d.initializer, depth + 1);
  }
  return null;
}

/** The path of an address: no origin (written out, or `${API_URL}` in front), no query. `loose`: `customers` counts as `/customers`. */
function urlOf(c: ts.TypeChecker, e: ts.Expression | undefined, loose = false): string | null {
  let url = rawUrl(c, e);
  if (!url) return null;
  url = url
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "")
    .replace(/^\[[^\]]*\](?=\/[^/])/, "")
    .split(/[?#]/)[0]!
    // `/customers${query}`: a name stuck to the end of a segment is the query, not a parameter.
    .replace(/([\w-])\[[^\]]*\](?=\/|$)/g, "$1")
    .replace(/:([A-Za-z_]\w*)/g, "[$1]");
  if (loose && /^[\w-]+(?:\/|$)/.test(url)) url = `/${url}`;
  return url.startsWith("/") ? url.replace(/\/+$/, "") || "/" : null;
}

/** `{ data, status, headers }` typed by a generated client: the answer itself is `data` (of the 200 one). */
function unwrapped(c: ts.TypeChecker, t: ts.Type): ts.Type {
  // One type for each status (`{ 200: Items }`), as generated clients write it.
  const all = c.getPropertiesOfType(t);
  const good200 = all.length && all.every((p) => /^\d{3}$/.test(p.name)) ? all.find((p) => /^20\d$/.test(p.name)) : undefined;
  if (good200) return c.getTypeOfSymbol(good200);
  const parts = t.isUnion() ? t.types : [t];
  const own = parts.filter(
    (p) =>
      p.getProperty("data") &&
      p.getProperty("status") &&
      c.getPropertiesOfType(p).every((x) => /^(?:data|status|statusText|headers|config|request|ok)$/.test(x.name)),
  );
  if (!own.length || own.length !== parts.length) return t;
  const typeOf = (p: ts.Type, name: string) => c.getTypeOfSymbol(p.getProperty(name)!);
  const best = own.find((p) => /^20\d$/.test(c.typeToString(typeOf(p, "status")))) ?? own[0]!;
  return typeOf(best, "data");
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionLike(n) && !ts.isTypeNode(n as ts.Node);

/** Type nodes at the call site in priority order: a generic, a wrapper's generic, `.json<T>()`, a cast, an annotation, a return type. */
function typeCandidates(c: ts.TypeChecker, call: ts.CallExpression, ancestors: ts.Node[]): { types: ts.Type[]; returned: ts.Type | null } {
  const out: ts.Type[] = [];
  let returned: ts.Type | null = null;
  const push = (n: ts.TypeNode | undefined, unwrap = false) => {
    if (!n) return;
    let t = c.getTypeFromTypeNode(n);
    if (unwrap && t.symbol?.name === "Promise") t = c.getTypeArguments(t as ts.TypeReference)[0] ?? t;
    out.push(t);
  };
  push(call.typeArguments?.[0]);
  for (const a of [...ancestors].reverse()) {
    if (ts.isCallExpression(a) && a !== call) {
      const callee = ts.isIdentifier(a.expression) ? a.expression.text : ts.isPropertyAccessExpression(a.expression) ? a.expression.name.text : "";
      if (WRAPPERS.has(callee) && a.typeArguments?.[0]) push(a.typeArguments[0]);
    }
  }
  const fn = [...ancestors].reverse().find(isFn);
  if (fn) {
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "json") push(n.typeArguments?.[0]);
      else if ((ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) && !ts.isConstTypeReference(n.type)) push(n.type, true);
      else if (ts.isVariableDeclaration(n) && n.type && n.initializer) push(n.type, true);
      ts.forEachChild(n, visit);
    };
    visit(fn);
    const before = out.length;
    push(fn.type, true);
    returned = out[before] ? unwrapped(c, out[before]) : null;
    for (const n of setterTypes(c, call, ancestors, fn)) push(n);
  }
  return { types: out.map((t) => unwrapped(c, t)), returned };
}

/** A client that hands on only the body (`interceptors.response.use((r) => r.data)`): a `.data` after that is the answer's own. */
const HANDS_ON_BODY = /interceptors\s*\.response\s*\.use\(\s*(?:async\s*)?\(?\s*(\w+)[^)=]*\)?\s*=>\s*(?:\{[^}]*?return\s+)?\1\.data\b(?!\.)/;
/** Does the function return `x.data`, `x` being what the call gave? */
function returnsData(call: ts.CallExpression, ancestors: ts.Node[]): boolean {
  const fn = [...ancestors].reverse().find(isFn);
  const text = fn?.getText() ?? "";
  const held = [...ancestors].reverse().find(ts.isVariableDeclaration);
  return (
    !!held &&
    ts.isIdentifier(held.name) &&
    held.initializer?.getText().replace(/^await\s+/, "") === call.getText() &&
    new RegExp(`return\\s+${held.name.text}\\.data\\s*;?\\s*\\}`).test(text)
  );
}

/** `.then(setCustomers)` or `setCustomers(await res.json())`, where `setCustomers` is from `useState<Customer[]>()`: that type. */
function setterTypes(c: ts.TypeChecker, call: ts.CallExpression, ancestors: ts.Node[], fn: ts.Node): ts.TypeNode[] {
  const typeOfSetter = (e: ts.Node): ts.TypeNode | undefined => {
    if (!ts.isIdentifier(e)) return undefined;
    const d = c.getSymbolAtLocation(e)?.valueDeclaration;
    const v = d && ts.isBindingElement(d) && ts.isArrayBindingPattern(d.parent) && d.parent.elements[1] === d ? d.parent.parent : undefined;
    const init = v && ts.isVariableDeclaration(v) ? v.initializer : undefined;
    return init && ts.isCallExpression(init) && /useState$/.test(init.expression.getText()) ? init.typeArguments?.[0] : undefined;
  };
  const inside = (root: ts.Node): ts.TypeNode[] => {
    const out: ts.TypeNode[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) for (const x of [n.expression, ...n.arguments]) out.push(...[typeOfSetter(x)].filter((t) => !!t));
      ts.forEachChild(n, visit);
    };
    visit(root);
    return out.filter((t) => isUsable(typeToShape(c, c.getTypeFromTypeNode(t))));
  };
  // The call's own statement first (`fetch(…).then(…)`), then the whole function when this is its only setter.
  const statement = [...ancestors].reverse().find((a) => ts.isStatement(a) && !ts.isBlock(a)) ?? call;
  const near = inside(statement);
  if (near.length) return near;
  const all = [...new Set(inside(fn))];
  return all.length === 1 ? all : [];
}

/** Everything the program's calls say: one `FoundCall` per call (the same endpoint called twice is two). */
export function findCalls(root: string, program: ts.Program = createProjectProgram(root)): { calls: FoundCall[]; files: ts.SourceFile[] } {
  const c = program.getTypeChecker();
  const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile && !f.fileName.includes("node_modules") && !TEST.test(f.fileName));
  const bodyOnly = files.some((f) => HANDS_ON_BODY.test(f.text));
  const calls: FoundCall[] = [];
  const namedCache = new Map<string, { symbol: ts.Symbol; file: string } | undefined>();

  for (const sf of files) {
    const file = rel(root, sf.fileName);
    const visit = (node: ts.Node, ancestors: ts.Node[]) => {
      if (ts.isCallExpression(node)) {
        const found = analyse(node, ancestors, file);
        if (found) calls.push(found);
      }
      const next = [...ancestors, node];
      ts.forEachChild(node, (ch) => visit(ch, next));
    };
    visit(sf, []);
  }

  function analyse(call: ts.CallExpression, ancestors: ts.Node[], file: string): FoundCall | null {
    const callee = call.expression;
    const here = `${file}`;
    // tRPC: trpc.invoices.list.useQuery() / .query() / .mutate()
    if (ts.isPropertyAccessExpression(callee) && /^(?:useQuery|useSuspenseQuery|useMutation|query|mutate|mutateAsync)$/.test(callee.name.text)) {
      const parts: string[] = [];
      let cur: ts.Expression = callee.expression;
      while (ts.isPropertyAccessExpression(cur)) {
        parts.unshift(cur.name.text);
        cur = cur.expression;
      }
      if (ts.isIdentifier(cur) && /trpc/i.test(cur.text) && parts.length) {
        let t = c.getTypeAtLocation(call);
        const data = t.getProperty("data");
        if (data) t = c.getTypeOfSymbolAtLocation(data, call);
        else if (t.symbol?.name === "Promise") t = c.getTypeArguments(t as ts.TypeReference)[0] ?? t;
        const shape = typeToShape(c, t);
        return {
          key: fixtureStem({ kind: "trpc", procedure: parts.join(".") }),
          file,
          candidates: shape.type === "any" ? [] : [{ kind: "typescript", shape, ref: here }],
        };
      }
    }
    let method = "GET";
    let urlArg: ts.Expression | undefined;
    let loose = false;
    let given: ts.TypeNode | undefined;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    const base = ts.isPropertyAccessExpression(callee) ? callee.expression.getText() : "";
    const firstArg = call.arguments[0];
    const prop = (o: ts.Expression | undefined, key: string): ts.Expression | undefined => {
      if (!o || !ts.isObjectLiteralExpression(o)) return undefined;
      const p = o.properties.find((x) => x.name && ts.isIdentifier(x.name) && x.name.text === key);
      return p && ts.isPropertyAssignment(p) ? p.initializer : undefined;
    };
    if (ts.isIdentifier(callee) && /^(?:fetch|\$fetch|ofetch|axios|ky)$/.test(callee.text)) urlArg = call.arguments[0];
    else if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "fetch" &&
      ts.isIdentifier(callee.expression) &&
      /^(?:window|globalThis|self)$/.test(callee.expression.text)
    )
      urlArg = call.arguments[0];
    else if (ts.isPropertyAccessExpression(callee) && VERBS.has(callee.name.text) && call.arguments.length > 0) {
      // A mock server's or a server's own handler (`http.get("/customers", () => …)`) is an answer, not a call.
      if (
        /^(?:http|rest|app|router|server)$/.test(base) &&
        call.arguments[1] &&
        (ts.isArrowFunction(call.arguments.at(-1)!) || ts.isFunctionExpression(call.arguments.at(-1)!))
      )
        return null;
      method = callee.name.text.toUpperCase();
      urlArg = call.arguments[0];
      loose = CLIENT.test(base);
    } else if (/^(?:query|mutation)$/.test(name) && prop(firstArg, "query")) {
      // RTK Query: builder.query<Customer[], void>({ query: () => "/customers" })
      const q = prop(firstArg, "query")!;
      let r = ts.isArrowFunction(q) || ts.isFunctionExpression(q) ? returned(q) : undefined;
      while (r && ts.isParenthesizedExpression(r)) r = r.expression;
      urlArg = prop(r, "url") ?? r;
      const m = prop(r, "method");
      method = m && ts.isStringLiteralLike(m) ? m.text.toUpperCase() : "GET";
      given = call.typeArguments?.[0];
      loose = true;
    } else if (WRAPPERS.has(name) && firstArg && !ts.isObjectLiteralExpression(firstArg)) {
      urlArg = firstArg; // useSWR<Customer[]>("/api/customers", fetcher)
    } else if (CLIENT.test(name) && !/route|link|navigate|redirect/i.test(name)) {
      urlArg = firstArg; // the project's own wrapper: apiFetch<Customer[]>("/customers")
    } else return null;
    if (urlArg && ts.isObjectLiteralExpression(urlArg)) {
      const m = prop(urlArg, "method");
      if (m && ts.isStringLiteralLike(m)) method = m.text.toUpperCase();
      urlArg = prop(urlArg, "url");
    }
    const path0 = urlOf(c, urlArg, loose);
    if (!path0) return null;
    const m = prop(call.arguments[1], "method");
    if (!VERBS.has(name) && m && ts.isStringLiteralLike(m)) method = m.text.toUpperCase();
    const key = fixtureStem({ kind: "rest", method, path: path0.replace(/\{([^}]+)\}/g, "[$1]") });
    const candidates: Candidate[] = [];
    // zod / valibot: a schema the response goes through
    const fn = [...ancestors].reverse().find(isFn);
    if (fn) {
      const findParse = (n: ts.Node): Z | null => {
        if (ts.isCallExpression(n)) {
          const ce = n.expression;
          if (ts.isPropertyAccessExpression(ce) && /^(?:parse|safeParse|parseAsync|safeParseAsync)$/.test(ce.name.text)) {
            const z = NS.has((ce.expression as ts.Identifier).text ?? "") ? zodShape(c, n.arguments[0]!) : zodShape(c, ce.expression);
            if (z && z.shape.type !== "any") return z;
          }
        }
        let r: Z | null = null;
        ts.forEachChild(n, (ch) => {
          r ??= findParse(ch);
        });
        return r;
      };
      const z = findParse(fn);
      if (z) {
        candidates.push({ kind: "zod", shape: z.shape, ref: here });
      }
    }
    const typed = typeCandidates(c, call, ancestors);
    for (const t of [...(given ? [c.getTypeFromTypeNode(given)] : []), ...typed.types]) {
      const own = typeToShape(c, t);
      const shape = t === typed.returned && bodyOnly && returnsData(call, ancestors) ? objectOf({ data: own }) : own;
      if (isUsable(shape)) {
        candidates.push({ kind: "typescript", shape, ref: refOf(root, c, t, here) });
        break;
      }
    }
    if (!candidates.some((x) => x.kind === "typescript")) {
      // The endpoint's name: /api/invoices -> Invoice (list) or /api/invoice -> Invoice (one).
      const last =
        path0
          .split("/")
          .filter((s) => s && !s.startsWith("["))
          .pop() ?? "";
      const name = pascal(singular(last));
      const hit = name ? findNamedType(name) : undefined;
      if (hit) {
        const t = c.getDeclaredTypeOfSymbol(hit.symbol);
        const one = typeToShape(c, t);
        const list = singular(last) !== last && !/\]$/.test(path0);
        if (isUsable(one))
          candidates.push({ kind: "typescript", shape: list ? { type: "array", items: one } : one, byName: true, ref: `${rel(root, hit.file)}#${name}` });
      }
    }
    return { key, file, candidates };
  }

  function findNamedType(name: string): { symbol: ts.Symbol; file: string } | undefined {
    if (namedCache.has(name)) return namedCache.get(name);
    let hit: { symbol: ts.Symbol; file: string } | undefined;
    for (const sf of files) {
      for (const st of sf.statements) {
        if ((ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) && st.name.text === name) {
          const symbol = c.getSymbolAtLocation(st.name);
          if (symbol) hit = { symbol, file: sf.fileName };
        }
      }
      if (hit) break;
    }
    namedCache.set(name, hit);
    return hit;
  }

  return { calls, files };
}
