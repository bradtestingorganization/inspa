/**
 * Calls in the app's source and the shape each expects, read with the TypeScript compiler API (DA-5): `fetch`,
 * axios/ky style `x.get(url)`, `useQuery`/`useSWR` around them, tRPC procedures, with the type at the call site
 * (a generic, a cast, a return type), a zod/valibot schema the response is parsed with, or the name of the endpoint
 * (`/api/invoices` -> `Invoice`, the convention the sample-data feature already uses).
 */
import path from "node:path";
import { walkProjectFiles } from "@inspa/core";
import ts from "typescript";
import { fixtureStem } from "../codec.js";
import { objectOf, type Shape, unionOf } from "../shape.js";
import type { ShapeSource } from "@inspa/protocol";

export interface Candidate {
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
const ANY: Shape = { type: "any" };
const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");

export function createProjectProgram(root: string): ts.Program {
  const files = walkProjectFiles(root).filter((f) => SOURCE.test(f) && !/\.d\.ts$/.test(f));
  return ts.createProgram(files, {
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  });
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
    return unionOf(members.map((m) => typeToShape(c, m, depth, seen)));
  }
  if (depth > 6 || seen.includes(t)) return ANY;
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

// -- calls ---------------------------------------------------------------------------------------------------------

function urlOf(c: ts.TypeChecker, e: ts.Expression | undefined): string | null {
  if (!e) return null;
  let url: string | null = null;
  if (ts.isStringLiteralLike(e)) url = e.text;
  else if (ts.isTemplateExpression(e)) {
    url = e.head.text;
    for (const span of e.templateSpans) {
      const lit = c.getTypeAtLocation(span.expression);
      const name = ts.isIdentifier(span.expression)
        ? span.expression.text
        : ts.isPropertyAccessExpression(span.expression)
          ? span.expression.name.text
          : "param";
      url += (lit.flags & ts.TypeFlags.StringLiteral ? (lit as ts.StringLiteralType).value : `[${name}]`) + span.literal.text;
    }
  } else {
    const t = c.getTypeAtLocation(e);
    if (t.flags & ts.TypeFlags.StringLiteral) url = (t as ts.StringLiteralType).value;
  }
  if (!url) return null;
  url = url
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "")
    .split(/[?#]/)[0]!
    .replace(/:([A-Za-z_]\w*)/g, "[$1]");
  return url.startsWith("/") ? url.replace(/\/+$/, "") || "/" : null;
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionLike(n) && !ts.isTypeNode(n as ts.Node);

/** Type nodes at the call site in priority order: a generic, a wrapper's generic, `.json<T>()`, a cast, an annotation, a return type. */
function typeCandidates(c: ts.TypeChecker, call: ts.CallExpression, ancestors: ts.Node[]): ts.Type[] {
  const out: ts.Type[] = [];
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
    push(fn.type, true);
  }
  return out;
}

/** Everything the program's calls say: one `FoundCall` per call (the same endpoint called twice is two). */
export function findCalls(root: string, program: ts.Program = createProjectProgram(root)): { calls: FoundCall[]; files: ts.SourceFile[] } {
  const c = program.getTypeChecker();
  const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile && !f.fileName.includes("node_modules") && !TEST.test(f.fileName));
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
    if (ts.isIdentifier(callee) && /^(?:fetch|\$fetch|ofetch|axios|ky)$/.test(callee.text)) urlArg = call.arguments[0];
    else if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "fetch" &&
      ts.isIdentifier(callee.expression) &&
      /^(?:window|globalThis|self)$/.test(callee.expression.text)
    )
      urlArg = call.arguments[0];
    else if (ts.isPropertyAccessExpression(callee) && VERBS.has(callee.name.text) && call.arguments.length > 0) {
      method = callee.name.text.toUpperCase();
      urlArg = call.arguments[0];
    } else return null;
    const path0 = urlOf(c, urlArg);
    if (!path0) return null;
    const init = call.arguments[1];
    if (ts.isIdentifier(callee) && init && ts.isObjectLiteralExpression(init)) {
      const m = init.properties.find((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "method") as
        | ts.PropertyAssignment
        | undefined;
      if (m && ts.isStringLiteralLike(m.initializer)) method = m.initializer.text.toUpperCase();
    }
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
    for (const t of typeCandidates(c, call, ancestors)) {
      const shape = typeToShape(c, t);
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
        if (isUsable(one)) candidates.push({ kind: "typescript", shape: list ? { type: "array", items: one } : one, ref: `${rel(root, hit.file)}#${name}` });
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
