/**
 * Where a webpack 5 development bundle's runtime really is, by its syntax tree, not its text (#1614).
 *
 * The local proxy adds a few statements to the webpack runtime it serves (packages/cli/src/proxy/
 * webpack-runtime.ts). Finding the place by a text match is not safe: an app's module can hold the same
 * text in a string, a template literal, a comment or a regular expression, and the module table comes
 * before the runtime, so a match there would edit the app's code (QA on PR #1653: a blank page). So the
 * script is parsed (TypeScript's parser, which this package already uses for every edit), and a place
 * is only given when it is the statement itself, at the top level of webpack's bootstrap function:
 *
 *   (() => { // webpackBootstrap                      ← a top-level `(function)()` statement
 *     var __webpack_modules__ = ({ ... });            ← the module table: never looked into
 *     ...
 *     __webpack_require__.m = __webpack_modules__;    ┐ three consecutive statements of that body,
 *     __webpack_require__.c = __webpack_module_cache__;│ exactly these (the hook goes after the last)
 *     __webpack_require__.i = [];                     ┘
 *     ...
 *     (() => { ... <global>["webpackHotUpdate<name>"] = (chunkId, moreModules, runtime) => { ← note here
 *     (() => { ... var webpackJsonpCallback = (parentChunkLoadingFunction, data) => {
 *                    var [chunkIds, moreModules, runtime] = data;                            ← note after
 *   })();
 *
 * The callbacks are looked for in the bootstrap body's own runtime functions (its statements other than
 * the module table, and the functions they hold), never in a module. Anything else (a parse error, a
 * shape that is not this one, an edit already there) is null: the script is served as it is.
 *
 * Also here, for the proxy's text endpoint (packages/cli/src/proxy/source-text.ts): each module's factory
 * text in a script (the bundle's table, a chunk, a hot update), so a page's module code is compared with
 * a whole factory of the script, not looked for as any substring.
 */
import ts = require("typescript");

/** A place in a runtime script's text (a UTF-16 offset) where the proxy adds a statement. */
export interface WebpackRuntimeEdit {
  at: number;
  /** `hook`: hand `__webpack_require__` over. `note`: tell which script brought `moreModules`. */
  kind: "hook" | "note";
}

const HOOK_SLOT = "__inspaWebpack__";
const BLOCK = ["__webpack_require__.m = __webpack_modules__;", "__webpack_require__.c = __webpack_module_cache__;", "__webpack_require__.i = [];"];

function parse(text: string): ts.SourceFile | null {
  // No JSDoc and no parent links: only the tree is needed, and a bundle of megabytes is mostly comments and code.
  const source = ts.createSourceFile(
    "bundle.js",
    text,
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
    false,
    ts.ScriptKind.JS,
  );
  // Any syntax error: nothing about this script is certain.
  const diagnostics = (source as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  return diagnostics && diagnostics.length > 0 ? null : source;
}

const unwrap = (node: ts.Expression): ts.Expression => {
  let n = node;
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
};

/** The body of a top-level `(() => { ... })()` / `(function () { ... })()` statement. */
function iifeBody(statement: ts.Statement): ts.Block | null {
  if (!ts.isExpressionStatement(statement)) return null;
  const call = unwrap(statement.expression);
  if (!ts.isCallExpression(call) || call.arguments.length > 0) return null;
  const fn = unwrap(call.expression);
  if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters.length === 0 && fn.body && ts.isBlock(fn.body)) return fn.body;
  return null;
}

const declares = (statement: ts.Statement, name: string): boolean =>
  ts.isVariableStatement(statement) && statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name);

const paramNames = (fn: ts.SignatureDeclarationBase): string[] => fn.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : ""));

/** `<self|globalThis|window|this>["webpackHotUpdate<name>"] = (chunkId, moreModules, runtime) => { ... }`: the body's `{`. */
function hotUpdateBody(node: ts.Node): ts.Block | null {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  const left = node.left;
  if (!ts.isElementAccessExpression(left) || !ts.isStringLiteral(left.argumentExpression) || !left.argumentExpression.text.startsWith("webpackHotUpdate"))
    return null;
  const target = left.expression;
  if (!(target.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(target) && ["self", "globalThis", "window"].includes(target.text)))) return null;
  const fn = unwrap(node.right);
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body || !ts.isBlock(fn.body)) return null;
  return paramNames(fn).join(",") === "chunkId,moreModules,runtime" ? fn.body : null;
}

/** `var [chunkIds, moreModules, runtime] = data;` or `var moreModules = data[1];` in a runtime function. */
function chunkStatement(node: ts.Node): ts.VariableStatement | null {
  if (!ts.isVariableStatement(node) || node.declarationList.declarations.length !== 1) return null;
  const d = node.declarationList.declarations[0]!;
  if (!d.initializer) return null;
  if (ts.isArrayBindingPattern(d.name) && ts.isIdentifier(d.initializer) && d.initializer.text === "data") {
    const names = d.name.elements.map((e) => (ts.isBindingElement(e) && ts.isIdentifier(e.name) ? e.name.text : ""));
    return names.join(",") === "chunkIds,moreModules,runtime" ? node : null;
  }
  if (ts.isIdentifier(d.name) && d.name.text === "moreModules" && ts.isElementAccessExpression(d.initializer)) {
    const e = d.initializer;
    return ts.isIdentifier(e.expression) && e.expression.text === "data" && ts.isNumericLiteral(e.argumentExpression) && e.argumentExpression.text === "1"
      ? node
      : null;
  }
  return null;
}

/**
 * Where the proxy's statements go in a webpack 5 development runtime script, or null when `text` is not
 * one by its syntax tree (or already has them). The offsets are in ascending order.
 */
export function webpackRuntimeEdits(text: string): WebpackRuntimeEdit[] | null {
  let source: ts.SourceFile | null;
  try {
    source = parse(text);
  } catch {
    return null;
  }
  if (!source) return null;
  const edits: WebpackRuntimeEdit[] = [];
  for (const top of source.statements) {
    const body = iifeBody(top);
    if (!body) continue;
    const statements = body.statements;
    if (!statements.some((s) => declares(s, "__webpack_modules__"))) continue; // not a webpack bootstrap
    if (statements.some((s) => declares(s, HOOK_SLOT))) return null; // edited already
    let block = -1;
    for (let i = 0; i + 2 < statements.length; i++) {
      if (BLOCK.every((want, k) => ts.isExpressionStatement(statements[i + k]!) && statements[i + k]!.getText(source) === want)) {
        if (block >= 0) return null; // twice in one bootstrap: not webpack's
        block = i;
      }
    }
    if (block < 0) continue; // no hot updates (a production build): nothing to hand over
    edits.push({ at: statements[block + 2]!.end, kind: "hook" });
    // The runtime's own functions: every statement of the bootstrap body except the module table.
    let hot: ts.Block | null = null;
    let chunk: ts.VariableStatement | null = null;
    let doubt = false;
    const visit = (node: ts.Node): void => {
      const h = hotUpdateBody(node);
      if (h) {
        if (hot) doubt = true;
        hot = h;
      }
      const c = chunkStatement(node);
      if (c) {
        if (chunk) doubt = true;
        chunk = c;
      }
      ts.forEachChild(node, visit);
    };
    for (const statement of statements) if (!declares(statement, "__webpack_modules__")) visit(statement);
    if (doubt) return null;
    if (hot) edits.push({ at: (hot as ts.Block).getStart(source) + 1, kind: "note" });
    if (chunk) edits.push({ at: (chunk as ts.VariableStatement).end, kind: "note" });
  }
  if (!edits.some((e) => e.kind === "hook")) return null;
  return edits.sort((a, b) => a.at - b.at);
}

/**
 * Each module's factory in a webpack script, by module id: the exact text of every function that is the
 * value of a string-keyed property (`"./src/App.tsx": ((module, ...) => { ... })`, or the method shorthand
 * `"./src/App.tsx"(module, ...) { ... }`), wherever the script
 * keeps its modules (the bundle's table, a chunk's `push`, a hot update's call). Null when it does not parse.
 */
export function webpackModuleFactories(text: string): Map<string, string[]> | null {
  let source: ts.SourceFile | null;
  try {
    source = parse(text);
  } catch {
    return null;
  }
  if (!source) return null;
  const out = new Map<string, string[]>();
  const add = (id: string, fn: ts.Node): void => {
    const list = out.get(id) ?? [];
    list.push(text.slice(fn.getStart(source!), fn.end));
    out.set(id, list);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        const named = property.name && (ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name)) ? property.name.text : null;
        // webpack 5's method shorthand output (`"./src/App.tsx"(module, ...) { ... }`): the function's text, as
        // `Function.prototype.toString` gives it, starts at its name.
        if (named !== null && ts.isMethodDeclaration(property)) {
          add(named, property);
          continue; // a module's own code is not looked into
        }
        if (named !== null && ts.isPropertyAssignment(property)) {
          const fn = unwrap(property.initializer);
          if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
            add(named, fn);
            continue;
          }
        }
        visit(property);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}
