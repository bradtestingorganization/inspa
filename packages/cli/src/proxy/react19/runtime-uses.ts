/**
 * Every use a module makes of React's JSX runtime, read from the module's code by parsing it (#1704,
 * QA on PR #1773): what the page's React 19 reader needs before it may trust a module version's
 * `jsxDEV` source arguments (packages/overlay/src/runtime-source/react19/arguments.ts).
 *
 * In JavaScriptCore a JSX call in tail position has no stack frame, so such an element can only be
 * placed by the source argument its `jsxDEV` call carries. The reader uses an argument of a module
 * version only when EVERY use of the runtime in it is a direct call whose source argument is written
 * out (`{ fileName, lineNumber: 4, columnNumber: 10 }`), so that each can be checked against the
 * source map. An element made any other way (an argument held in a variable, a maker passed on as a
 * value, called through `.call`, stored in an object) could carry any argument, another element's
 * place included, and makes the module unproven.
 *
 * Which bindings are the runtime is followed by data flow, not by name: the bindings of an `import`
 * of the runtime module (Vite's pre-bundled `/node_modules/.vite/deps/react_jsx-dev-runtime.js`, the
 * same path the proxy wraps, or a bare `react/jsx-dev-runtime`), then member reads with a literal key
 * (`rt["jsxDEV"]`, `rt.jsxDEV`), destructuring with literal keys, and `const` aliases, transitively.
 * `import { jsxDEV as make }` comes out of Vite as `const make = rt["jsxDEV"]`, and is followed too.
 * Anything this cannot follow is an escape and the answer is "unproven": a `let`/`var` holding one,
 * an assignment, an export, a computed key, a spread, `eval`, `new Function`, `with`, `require`, a
 * dynamic `import()` of the runtime or of a computed specifier, and any parse error.
 *
 * `createElement` (React's, not the JSX runtime's) is not followed: the capture never sees its
 * elements, so they are never placed by an argument and cannot be misplaced by one.
 */

/** One call of an element maker: its callee's place in the code, and the source argument it writes out, if it does. */
export interface RuntimeCall {
  /** 1-based line and column of the callee's first character in the module's code (what the source map is asked about). */
  line: number;
  column: number;
  /** The literal source argument, or null when the call does not write one out exactly. */
  argument: { line: number; column: number } | null;
}

export type RuntimeUses = { ok: true; calls: RuntimeCall[] } | { ok: false; reason: string };

type TS = typeof import("typescript");
let loaded: Promise<TS | null> | null = null;
/** TypeScript's parser, which arrives with @inspa/core; loaded on first use, null when it is not there. */
function typescript(): Promise<TS | null> {
  loaded ??= import("typescript").then(
    (m) => (m as { default?: TS }).default ?? (m as TS),
    () => null,
  );
  return loaded;
}

export async function runtimeUses(code: string): Promise<RuntimeUses> {
  const ts = await typescript();
  if (!ts) return { ok: false, reason: "no parser" };
  try {
    return analyse(ts, code);
  } catch (err) {
    return { ok: false, reason: `could not read the module (${String((err as Error)?.message ?? err).slice(0, 120)})` };
  }
}

/**
 * The analysis. ONE SELF-CONTAINED FUNCTION: ./runtime-uses-pool.ts runs its source text in a worker
 * thread (`analyse.toString()`), so it must not use anything declared outside its own body. Linear in
 * the size of the code: one walk collects the declarations, aliases are resolved with memoisation,
 * one walk checks the uses (QA on PR #1773: a reverse-ordered chain of 20,000 aliases took 67 s with
 * a fixed-point loop).
 */
export function analyse(ts: TS, code: string): RuntimeUses {
  /** The runtime module, as Vite (any bundler of the dev server: esbuild, oxc, SWC) or plain ESM imports it. */
  const RUNTIME_ID = /^(?:[^?#]*\/deps\/react_jsx-(?:dev-)?runtime\.js(?:\?[^#]*)?|react\/jsx-(?:dev-)?runtime(?:\.js)?)$/;
  /** The runtime's element makers. Its other exports (`Fragment`) make no element by themselves. */
  const MAKERS = new Set(["jsxDEV", "jsx", "jsxs"]);
  type Kind = "module" | "maker" | "other";
  type Node = import("typescript").Node;
  type Expression = import("typescript").Expression;

  const sf = ts.createSourceFile("module.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? []).length > 0) return { ok: false, reason: "a parse error" };

  let escape: string | null = null;
  const fail = (why: string) => {
    escape ??= why;
  };
  const literalKey = (node: Node): string | null => {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node) && (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)))
      return node.argumentExpression.text;
    return null;
  };
  const unwrap = (node: Expression): Expression => {
    let n = node;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    return n;
  };
  const keyKind = (key: string): Kind => (MAKERS.has(key) ? "maker" : key === "default" ? "module" : "other");

  // 1. One walk: the runtime's imports (known kinds), every `const`/`let`/`var` declaration by name.
  const known = new Map<string, Kind>();
  /** Name -> the declaration that binds it, when it is a single identifier or an object-pattern element. */
  const declared = new Map<string, { decl: import("typescript").VariableDeclaration; key?: string }>();
  const twice = new Set<string>();
  const bind = (name: string, entry: { decl: import("typescript").VariableDeclaration; key?: string }) => {
    if (declared.has(name) || known.has(name)) twice.add(name);
    else declared.set(name, entry);
  };
  const imported = (name: string, kind: Kind) => {
    if (known.has(name) || declared.has(name)) twice.add(name);
    known.set(name, kind);
  };
  const collect = (node: Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && RUNTIME_ID.test(node.moduleSpecifier.text) && node.importClause) {
      const clause = node.importClause;
      if (clause.name) imported(clause.name.text, "module");
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) imported(bindings.name.text, "module");
      if (bindings && ts.isNamedImports(bindings))
        for (const spec of bindings.elements) imported(spec.name.text, keyKind((spec.propertyName ?? spec.name).text));
    }
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name)) bind(node.name.text, { decl: node });
      else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const key = element.propertyName
            ? ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName)
              ? element.propertyName.text
              : undefined
            : element.name.text;
          bind(element.name.text, { decl: node, key: element.dotDotDotToken || element.initializer ? undefined : key });
        }
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  // 2. What each name is, resolved once and remembered. Iterative: a chain of 20,000 aliases is no deeper a stack than one.
  const kinds = new Map<string, Kind | null>();
  /** Nodes whose value an alias or a destructuring that this follows consumes: not a use. */
  const consumed = new Set<Node>();
  /** An initializer as a base name and the literal keys read off it (`rt["default"].jsxDEV` -> rt, [default, jsxDEV]); null when it is not one. */
  const pathOf = (expr: Expression): { base: string; keys: string[] } | null => {
    const keys: string[] = [];
    let e = unwrap(expr);
    while ((ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) && !e.questionDotToken) {
      const key = literalKey(e);
      if (key === null) return null;
      keys.unshift(key);
      e = unwrap(e.expression);
    }
    return ts.isIdentifier(e) ? { base: e.text, keys } : null;
  };
  const apply = (kind: Kind | null, keys: string[]): Kind | null => {
    let k = kind;
    for (const key of keys) k = k === "module" ? keyKind(key) : null;
    return k;
  };
  const resolved = (name: string): boolean => known.has(name) || kinds.has(name) || !declared.has(name);
  const kindNow = (name: string): Kind | null => (known.has(name) ? known.get(name)! : (kinds.get(name) ?? null));
  for (const start of declared.keys()) {
    const stack = [start];
    const onStack = new Set(stack);
    while (stack.length) {
      const name = stack[stack.length - 1]!;
      if (resolved(name)) {
        stack.pop();
        continue;
      }
      const entry = declared.get(name)!;
      const path = entry.decl.initializer ? pathOf(entry.decl.initializer) : null;
      if (path && !resolved(path.base) && !onStack.has(path.base)) {
        stack.push(path.base);
        onStack.add(path.base);
        continue;
      }
      let kind = path && !onStack.has(path.base) ? apply(kindNow(path.base), path.keys) : null;
      if (kind !== null && !ts.isIdentifier(entry.decl.name)) {
        // `const { jsxDEV: m } = rt`: only out of the module object, by a literal key.
        kind = kind === "module" && entry.key !== undefined ? keyKind(entry.key) : null;
        if (kind === null) fail("a destructuring of the runtime this does not follow");
      }
      kinds.set(name, kind);
      stack.pop();
      onStack.delete(name);
    }
  }
  for (const name of declared.keys()) {
    const kind = kindNow(name);
    if (kind === null || kind === "other") continue;
    if (twice.has(name)) fail(`the name ${name} is bound twice`);
    const { decl } = declared.get(name)!;
    const list = decl.parent;
    const isConst = ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
    const statement = list.parent;
    const exported = ts.isVariableStatement(statement) && !!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!isConst || exported) fail("a maker held where it can change or leave the module");
    consumed.add(unwrap(decl.initializer!));
  }
  for (const name of known.keys()) if (twice.has(name) && known.get(name) !== "other") fail(`the name ${name} is bound twice`);
  const kindOf = kindNow;

  // 3. One walk over every use.
  const calls: RuntimeCall[] = [];
  const position = (node: Node) => {
    const at = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return { line: at.line + 1, column: at.character + 1 };
  };
  const sourceArgument = (call: import("typescript").CallExpression): RuntimeCall["argument"] => {
    const args = call.arguments;
    if (args.length < 5 || args.slice(0, 5).some((a) => ts.isSpreadElement(a))) return null;
    const source = unwrap(args[4]!);
    if (!ts.isObjectLiteralExpression(source)) return null;
    const seen = new Map<string, Expression>();
    for (const prop of source.properties) {
      if (!ts.isPropertyAssignment(prop)) return null;
      const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
      if (name === null || seen.has(name) || !["fileName", "lineNumber", "columnNumber"].includes(name)) return null;
      seen.set(name, prop.initializer);
    }
    const file = seen.get("fileName");
    const line = seen.get("lineNumber");
    const column = seen.get("columnNumber");
    if (!file || !line || !column) return null;
    if (!(ts.isStringLiteral(file) || ts.isNoSubstitutionTemplateLiteral(file) || ts.isIdentifier(file))) return null;
    if (!ts.isNumericLiteral(line) || !ts.isNumericLiteral(column)) return null;
    return { line: Number(line.text), column: Number(column.text) };
  };
  /** True when `node` only names a property or a declaration, and is no reference to a binding. */
  const notReference = (node: import("typescript").Identifier): boolean => {
    const p = node.parent;
    if (
      (ts.isPropertyAccessExpression(p) && p.name === node) ||
      (ts.isPropertyAssignment(p) && p.name === node) ||
      (ts.isMethodDeclaration(p) && p.name === node)
    )
      return true;
    if ((ts.isPropertyDeclaration(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isPropertySignature(p)) && p.name === node) return true;
    if (ts.isBindingElement(p) && p.propertyName === node) return true;
    if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) return true;
    if (ts.isVariableDeclaration(p) && p.name === node) return true;
    if (ts.isBindingElement(p) && p.name === node) return true;
    if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return true;
    return false;
  };
  const use = (ref: import("typescript").Identifier, kind: Kind): void => {
    if (kind === "other") return;
    // Climb member reads of the module object with literal keys: `rt.jsxDEV`, `rt["default"]["jsxDEV"]`.
    let node: Expression = ref;
    let k: Kind = kind;
    for (;;) {
      let p = node.parent;
      while (ts.isParenthesizedExpression(p)) {
        node = p;
        p = p.parent;
      }
      if (k === "module" && (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === node && !p.questionDotToken) {
        const key = literalKey(p);
        if (key === null) return fail("a computed member of the runtime");
        node = p;
        k = keyKind(key);
        if (k === "other") return;
        continue;
      }
      break;
    }
    if (consumed.has(node)) return; // an alias or destructuring followed above
    const p = node.parent;
    if (k === "maker" && ts.isCallExpression(p) && p.expression === node && !p.questionDotToken) {
      calls.push({ ...position(node), argument: sourceArgument(p) });
      return;
    }
    fail(k === "maker" ? "a maker used other than by a direct call" : "the runtime module used as a value");
  };
  const visit = (node: Node): void => {
    if (escape !== null) return;
    if (ts.isWithStatement(node)) fail("a with statement");
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && (callee.text === "eval" || callee.text === "Function" || callee.text === "require")) fail(callee.text);
      if (node.kind === ts.SyntaxKind.CallExpression && callee.kind === ts.SyntaxKind.ImportKeyword) {
        const spec = (node as import("typescript").CallExpression).arguments[0];
        if (!spec || !(ts.isStringLiteral(spec) || ts.isNoSubstitutionTemplateLiteral(spec)) || RUNTIME_ID.test(spec.text))
          fail("a dynamic import this cannot follow");
      }
    }
    if (ts.isIdentifier(node) && !notReference(node)) {
      const kind = kindOf(node.text);
      if (kind !== null) use(node, kind);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (escape !== null) return { ok: false, reason: escape };
  return { ok: true, calls };
}
