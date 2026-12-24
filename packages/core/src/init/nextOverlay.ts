/**
 * `inspa init` in a Next.js app, second half (#1618): add `<InspaScript />` from
 * `@inspa/next/client` to the file that wraps every page, so the overlay loads. Without it
 * `withInspa` stamps the elements and nothing in the page can be selected.
 *
 * - App Router: the root layout (`app/layout.tsx`). The component goes last inside `<body>`.
 * - Pages Router: the custom App (`pages/_app.tsx`). The component goes last in what the App
 *   returns; a single root element is wrapped in a fragment so the App still returns one node.
 *   An app with no `_app` gets a new one (`newPagesApp`), which is what Next uses by default plus
 *   the component.
 *
 * Like the config codemods next to it, everything is found in the syntax tree (the default export,
 * the component behind it, its `<body>` or its one `return`) and written as insertions at token
 * positions; a shape it does not recognise is refused with a reason, and the caller prints the lines
 * to paste (`inspaScriptManual`). Pure functions.
 */
import ts = require("typescript");
import { applyConfigEdits, configLineEnding, configLineIndent, configSyntaxErrorCount, unwrapConfigExpression, type ConfigTextEdit } from "./configSyntax.js";

/** The module `<InspaScript />` is imported from. */
export const NEXT_CLIENT_PACKAGE = "@inspa/next/client";
const NAME = "InspaScript";

/** Which file is being edited: the App Router's root layout or the Pages Router's custom App. */
export type InspaScriptHost = "layout" | "app";

export interface AddInspaScriptResult {
  /** True when `source` differs from the input. */
  changed: boolean;
  /** The (possibly) edited source; untouched lines keep their bytes, line endings included. */
  source: string;
  /** What was done, one phrase each (empty when nothing changed). */
  edits: string[];
  /** Set when the file already imports from `@inspa/next/client`. */
  alreadyConfigured?: boolean;
  /** Set when the file could not be edited safely. */
  reason?: string;
}

/** The lines to paste when a file can't be edited: the import and where the component goes. */
export function inspaScriptManual(host: InspaScriptHost, filename: string): string {
  const where =
    host === "layout"
      ? `// ...and inside <body>, after {children}:\n<${NAME} />`
      : `// ...and next to <Component {...pageProps} />, inside one fragment:\n<>\n  <Component {...pageProps} />\n  <${NAME} />\n</>`;
  return `// ${filename}\nimport { ${NAME} } from "${NEXT_CLIENT_PACKAGE}";\n${where}`;
}

/** A custom App for a Pages Router app that has none: Next's default App plus the component. */
export function newPagesApp(typescript: boolean): string {
  return typescript
    ? `import type { AppProps } from "next/app";\nimport { ${NAME} } from "${NEXT_CLIENT_PACKAGE}";\n\n` +
        `export default function App({ Component, pageProps }: AppProps) {\n  return (\n    <>\n      <Component {...pageProps} />\n      <${NAME} />\n    </>\n  );\n}\n`
    : `import { ${NAME} } from "${NEXT_CLIENT_PACKAGE}";\n\n` +
        `export default function App({ Component, pageProps }) {\n  return (\n    <>\n      <Component {...pageProps} />\n      <${NAME} />\n    </>\n  );\n}\n`;
}

type FunctionLike = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;
type JsxRoot = ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;

const isJsxRoot = (node: ts.Node): node is JsxRoot => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);

/** The top-level declaration a name refers to: a function, a class, or a variable's initializer. */
function topLevelBinding(sf: ts.SourceFile, name: string): ts.Node | undefined {
  for (const stmt of sf.statements) {
    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name?.text === name) return stmt;
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations)
        if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) return decl.initializer;
    }
  }
  return undefined;
}

/**
 * The function that renders the component behind `node`: the function itself, a class's `render`,
 * the declaration a name points at, or the component passed to a wrapper (`memo(App)`,
 * `appWithTranslation(App)`, `connect(mapState)(App)`).
 */
function componentFunction(sf: ts.SourceFile, node: ts.Node, depth = 0): FunctionLike | undefined {
  if (depth > 8) return undefined;
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return node;
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    return node.members.find((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === "render");
  }
  if (!ts.isExpression(node)) return undefined;
  const expr = unwrapConfigExpression(node);
  if (expr !== node) return componentFunction(sf, expr, depth + 1);
  if (ts.isIdentifier(expr)) {
    const bound = topLevelBinding(sf, expr.text);
    return bound ? componentFunction(sf, bound, depth + 1) : undefined;
  }
  if (ts.isCallExpression(expr)) {
    for (const arg of expr.arguments) {
      const found = componentFunction(sf, arg, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

/** The component the file exports by default, or why there is none to edit. */
function defaultComponent(sf: ts.SourceFile): FunctionLike | string {
  const found: ts.Node[] = [];
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) found.push(stmt.expression);
    else if (
      (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
      (ts.getModifiers(stmt) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    )
      found.push(stmt);
    else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        if (el.name.text !== "default" || stmt.moduleSpecifier) continue;
        const bound = topLevelBinding(sf, (el.propertyName ?? el.name).text);
        if (bound) found.push(bound);
      }
    }
  }
  if (found.length === 0) return "Could not find the component this file exports by default.";
  if (found.length > 1) return "Found more than one default export, so it can't be edited safely.";
  return componentFunction(sf, found[0]!) ?? "The default export is not a component written in this file, so it can't be edited safely.";
}

/** Every node inside `fn`, not looking into the functions and classes nested in it. */
function walkOwn(fn: FunctionLike, visit: (node: ts.Node) => void): void {
  const step = (node: ts.Node): void => {
    visit(node);
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    ts.forEachChild(node, step);
  };
  if (fn.body) ts.forEachChild(fn.body, step);
}

/** One indentation step of the file: a tab when it indents with tabs, else its smallest indent (2 by default). */
function indentUnit(src: string): string {
  let smallest = 0;
  for (const m of src.matchAll(/^([ \t]+)\S/gm)) {
    if (m[1]!.startsWith("\t")) return "\t";
    if (smallest === 0 || m[1]!.length < smallest) smallest = m[1]!.length;
  }
  return " ".repeat(smallest === 0 || smallest > 8 ? 2 : smallest);
}

/** True when nothing but spaces and tabs sits between the start of `pos`'s line and `pos`. */
function startsItsLine(src: string, pos: number): boolean {
  return /^[ \t]*$/.test(src.slice(src.lastIndexOf("\n", pos - 1) + 1, pos));
}

/**
 * Insert the component as the last child of an element or fragment whose closing tag starts at
 * `closeStart`: on its own line when the closing tag has one, else right before it.
 */
function appendChild(src: string, children: readonly ts.JsxChild[], closeStart: number, eol: string): ConfigTextEdit {
  const tag = `<${NAME} />`;
  if (!startsItsLine(src, closeStart)) return { pos: closeStart, end: closeStart, text: tag };
  const lineStart = src.lastIndexOf("\n", closeStart - 1) + 1;
  // Indent like the last child that starts a line; with none, one step deeper than the closing tag.
  let indent = configLineIndent(src, closeStart) + indentUnit(src);
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]!;
    if (ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces) continue;
    const start = ts.isJsxText(child) ? child.getFullStart() + (/^\s*/.exec(child.getFullText())?.[0].length ?? 0) : child.getStart();
    if (startsItsLine(src, start)) indent = configLineIndent(src, start);
    break;
  }
  return { pos: lineStart, end: lineStart, text: `${indent}${tag}${eol}` };
}

/** True when moving the lines of `node` sideways could change a value: a string or template that spans lines. */
function holdsMultilineText(node: ts.Node, sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && n.getText(sf).includes("\n")) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** The edits that add the component to a root layout, or the reason they can't be made. */
function layoutEdits(src: string, sf: ts.SourceFile, fn: FunctionLike, eol: string): ConfigTextEdit[] | string {
  const bodies: (ts.JsxElement | ts.JsxSelfClosingElement)[] = [];
  walkOwn(fn, (node) => {
    if ((ts.isJsxElement(node) ? node.openingElement.tagName : ts.isJsxSelfClosingElement(node) ? node.tagName : undefined)?.getText(sf) === "body") {
      bodies.push(node as ts.JsxElement | ts.JsxSelfClosingElement);
    }
  });
  if (bodies.length === 0) return "Could not find the `<body>` element in the layout's component.";
  if (bodies.length > 1) return "Found more than one `<body>` element, so it can't be edited safely.";
  const body = bodies[0]!;
  if (!ts.isJsxElement(body)) return "The `<body />` element has no children, so there is nowhere safe to add to.";
  return [appendChild(src, body.children, body.closingElement.getStart(sf), eol)];
}

/** The edits that add the component to what a custom App returns, or the reason they can't be made. */
function appEdits(src: string, sf: ts.SourceFile, fn: FunctionLike, eol: string): ConfigTextEdit[] | string {
  // What the component returns: the arrow's expression body, or its one `return`.
  let returned: ts.Expression | undefined;
  if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) returned = fn.body;
  else {
    const returns: ts.ReturnStatement[] = [];
    walkOwn(fn, (node) => {
      if (ts.isReturnStatement(node)) returns.push(node);
    });
    if (returns.length !== 1)
      return returns.length === 0
        ? "Could not find what the App component returns."
        : "The App component has more than one `return`, so it can't be edited safely.";
    returned = returns[0]!.expression;
  }
  const root = returned ? unwrapConfigExpression(returned) : undefined;
  if (!returned || !root || !isJsxRoot(root)) return "The App component does not return JSX directly, so it can't be edited safely.";
  if (ts.isJsxFragment(root)) return [appendChild(src, root.children, root.closingFragment.getStart(sf), eol)];

  // One root element: wrap it and the component in a fragment, each on its own line.
  if (holdsMultilineText(root, sf)) return "The JSX the App returns holds text that spans lines, so it can't be re-indented safely.";
  const unit = indentUnit(src);
  const rootStart = root.getStart(sf);
  const tag = `<${NAME} />`;
  const shifted = (text: string, by: string): string => text.replace(/\n(?=[^\n])/g, `\n${by}`);
  if (ts.isParenthesizedExpression(returned) && startsItsLine(src, rootStart)) {
    // `return (\n    <Layout>...` : keep the parentheses, push the root one step in.
    const indent = configLineIndent(src, rootStart);
    return [
      { pos: rootStart, end: root.getEnd(), text: `<>${eol}${indent}${unit}${shifted(root.getText(sf), unit)}${eol}${indent}${unit}${tag}${eol}${indent}</>` },
    ];
  }
  // `return <Component {...pageProps} />;` (or an arrow's bare expression): add the parentheses too.
  const outer = configLineIndent(src, returned.getStart(sf));
  const text = `(${eol}${outer}${unit}<>${eol}${outer}${unit}${unit}${shifted(root.getText(sf), unit + unit)}${eol}${outer}${unit}${unit}${tag}${eol}${outer}${unit}</>${eol}${outer})`;
  return [{ pos: returned.getStart(sf), end: returned.getEnd(), text }];
}

/** The `import { InspaScript } ...` line, placed after the file's last import (or first of all), in its quote and semicolon style. */
function importEdit(src: string, sf: ts.SourceFile, eol: string): ConfigTextEdit {
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const last = imports.at(-1);
  let quote = '"';
  let semi = ";";
  if (last) {
    quote = last.moduleSpecifier.getText(sf)[0] === "'" ? "'" : '"';
    semi = last.getText(sf).endsWith(";") ? ";" : "";
  } else {
    const first = sf.statements.find((s) => !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)));
    if (first && !first.getText(sf).includes(";")) semi = "";
  }
  const line = `import { ${NAME} } from ${quote}${NEXT_CLIENT_PACKAGE}${quote}${semi}`;
  if (last) return { pos: last.getEnd(), end: last.getEnd(), text: `${eol}${line}` };
  // No imports: after the directives (`"use client"`), else before the first statement, below the file's opening comments.
  const directives = sf.statements.filter(
    (s, i) =>
      ts.isExpressionStatement(s) &&
      ts.isStringLiteral(s.expression) &&
      sf.statements.slice(0, i).every((p) => ts.isExpressionStatement(p) && ts.isStringLiteral(p.expression)),
  );
  const afterDirectives = directives.at(-1);
  if (afterDirectives) return { pos: afterDirectives.getEnd(), end: afterDirectives.getEnd(), text: `${eol}${line}` };
  const at = sf.statements[0]?.getStart(sf) ?? 0;
  return { pos: at, end: at, text: `${line}${eol}${eol}` };
}

/**
 * Add `<InspaScript />` and its import to a root layout (`host: "layout"`) or a custom App
 * (`host: "app"`). Idempotent: a file that already imports from `@inspa/next/client` (the
 * component, or `loadInspaOverlay`) comes back with `alreadyConfigured`.
 */
export function addInspaScript(input: string, host: InspaScriptHost, filename = host === "layout" ? "layout.tsx" : "_app.tsx"): AddInspaScriptResult {
  const fail = (reason: string): AddInspaScriptResult => ({ changed: false, source: input, edits: [], reason });
  const kind = /\.[cm]?tsx?$/.test(filename) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const parse = (text: string) => ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, /* setParentNodes */ true, kind);
  const sf = parse(input);
  if (configSyntaxErrorCount(sf) > 0) return fail("The file has a syntax error, so it can't be edited safely; is it valid?");
  if (sf.statements.some((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === NEXT_CLIENT_PACKAGE)) {
    return { changed: false, source: input, edits: [], alreadyConfigured: true };
  }
  if (new RegExp(`\\b${NAME}\\b`).test(input)) return fail(`The file already uses the name \`${NAME}\` for something else.`);

  const fn = defaultComponent(sf);
  if (typeof fn === "string") return fail(fn);
  const eol = configLineEnding(input);
  const placed = host === "layout" ? layoutEdits(input, sf, fn, eol) : appEdits(input, sf, fn, eol);
  if (typeof placed === "string") return fail(placed);
  const imported = importEdit(input, sf, eol);
  const source = applyConfigEdits(input, [imported, ...placed]);
  // Never hand back a file that doesn't parse.
  if (configSyntaxErrorCount(parse(source)) > 0) return fail("The file has a shape this command can't edit safely.");
  return {
    changed: true,
    source,
    edits: [
      `added \`${imported.text.trim()}\``,
      host === "layout" ? `added \`<${NAME} />\` at the end of \`<body>\`` : `added \`<${NAME} />\` after what the App renders`,
    ],
  };
}
