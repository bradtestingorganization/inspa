/**
 * `inspa init` codemod: add the Inspa Vite plugin to a vite.config file.
 *
 * The file is parsed with the TypeScript parser and every edit is an insertion at a token position
 * taken from the syntax tree (see configSyntax.ts), never a guess from the text of a line: a
 * comment after the last plugin, a string holding a bracket, or CRLF line endings can't move the
 * edit. It only edits the shapes we can recognise safely (`defineConfig({...})`, and an object
 * literal set by `export default` or `module.exports =`), and otherwise refuses and tells the user the exact line to paste.
 * Pure function: string in, string out.
 *
 * How the plugin is brought in depends on how Vite loads the config (#1571). The plugin package is
 * ESM only. A config Vite loads as an ES module gets `import inspa from "..."` and `inspa()`.
 * A config Vite loads as CommonJS (a `.cjs`/`.cts` file, or any other one in a package without
 * `"type": "module"`) can neither `import` nor `require` it: Vite refuses with "This package is ESM
 * only". There the plugins array gets `import("...").then((m) => m.default())`, which Vite accepts
 * (a plugin may be a promise) and which is valid in every module system.
 */
import ts from "typescript";
import {
  applyConfigEdits,
  configLineEnding,
  configLineIndent,
  configSourceParses,
  configSyntaxErrorCount,
  parseConfigSource,
  scanTriviaBetween,
  unwrapConfigExpression,
  type ConfigTextEdit,
} from "./configSyntax.js";

export const PLUGIN_PACKAGE = "@inspa/vite-plugin";
const DEFAULT_NAME = "inspa";

/** How Vite loads a config file: as an ES module or as CommonJS. */
export type ViteConfigFormat = "esm" | "cjs";

/**
 * How Vite loads the config file `filename`, by Vite's own rule: `.mjs`/`.mts` are ES modules,
 * `.cjs`/`.cts` are CommonJS, and for any other extension the nearest package.json decides
 * (`packageType` is its `"type"` field; anything but "module" means CommonJS).
 */
export function viteConfigFormat(filename: string, packageType?: string): ViteConfigFormat {
  if (/\.m[jt]s$/.test(filename)) return "esm";
  if (/\.c[jt]s$/.test(filename)) return "cjs";
  return packageType === "module" ? "esm" : "cjs";
}

export interface AddPluginOptions {
  /**
   * How Vite loads the file (`viteConfigFormat`). Default "esm": an `import` line and `inspa()`.
   * With "cjs" the plugin is added as a dynamic `import()` in the plugins array instead.
   */
  format?: ViteConfigFormat;
}

export interface AddPluginResult {
  /** True when `source` differs from the input. */
  changed: boolean;
  /** The (possibly) edited source, with the input's line endings preserved. */
  source: string;
  /** Human-readable list of what was done (empty when nothing changed). */
  edits: string[];
  /** Set when the config already had the plugin. */
  alreadyConfigured?: boolean;
  /** Set when the file could not be edited safely. */
  reason?: string;
  /** Lines the user should paste by hand when `reason` is set. */
  manual?: string;
}

/** The config object literal: the argument of the first `defineConfig({...})`, else the object a top-level `export default` or `module.exports =` sets. */
function findConfigObject(sf: ts.SourceFile): ts.ObjectLiteralExpression | undefined {
  let found: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "defineConfig") {
      const arg = node.arguments[0] && unwrapConfigExpression(node.arguments[0]);
      if (arg && ts.isObjectLiteralExpression(arg)) {
        found = arg;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (found) return found;
  for (const stmt of sf.statements) {
    // `export default {...}`, `export = {...}` and `module.exports = {...}`.
    let value: ts.Expression | undefined;
    if (ts.isExportAssignment(stmt)) value = stmt.expression;
    else if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      stmt.expression.left.getText(sf).replace(/\s+/g, "") === "module.exports"
    ) {
      value = stmt.expression.right;
    }
    const expr = value && unwrapConfigExpression(value);
    if (expr && ts.isObjectLiteralExpression(expr)) return expr;
  }
  return undefined;
}

/** The object's own `plugins` property: its array literal, "not-array", or undefined when there is none. */
function findPlugins(obj: ts.ObjectLiteralExpression): ts.ArrayLiteralExpression | "not-array" | undefined {
  for (const prop of obj.properties) {
    const name = prop.name;
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name)) || name.text !== "plugins") continue;
    if (!ts.isPropertyAssignment(prop)) return "not-array";
    const value = unwrapConfigExpression(prop.initializer);
    return ts.isArrayLiteralExpression(value) ? value : "not-array";
  }
  return undefined;
}

/** True when `root` holds a call `name(...)`. */
function hasCallTo(root: ts.Node, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** The local name the plugin is imported (default import) or required as, if any. */
function findImportName(sf: ts.SourceFile): string | undefined {
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === PLUGIN_PACKAGE) {
      const name = stmt.importClause?.name;
      if (name) return name.text;
    }
  }
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      const init = decl.initializer;
      if (
        ts.isIdentifier(decl.name) &&
        init &&
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === "require" &&
        init.arguments.length === 1 &&
        ts.isStringLiteral(init.arguments[0]!) &&
        init.arguments[0].text === PLUGIN_PACKAGE
      ) {
        return decl.name.text;
      }
    }
  }
  return undefined;
}

/** True when `root` holds a dynamic `import("@inspa/vite-plugin")`. */
function hasDynamicImport(root: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    const arg = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (arg && ts.isStringLiteralLike(arg) && arg.text === PLUGIN_PACKAGE) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** The quote character the file's first top-level `import` or `require` uses (default `"`). */
function moduleQuote(src: string, sf: ts.SourceFile): string {
  let at: number | undefined;
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) at = stmt.moduleSpecifier.getStart(sf);
    else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        const init = decl.initializer;
        const arg = init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === "require" ? init.arguments[0] : undefined;
        if (arg && ts.isStringLiteral(arg)) at ??= arg.getStart(sf);
      }
    }
    if (at !== undefined) break;
  }
  return at !== undefined && src[at] === "'" ? "'" : '"';
}

/** The plugins-array element that loads the plugin in a config Vite loads as CommonJS. */
function dynamicElement(quote = '"'): string {
  return `import(${quote}${PLUGIN_PACKAGE}${quote}).then((m) => m.default())`;
}

function manualInstructions(name: string, format: ViteConfigFormat = "esm"): string {
  if (format === "cjs") {
    return `// add this to your config's plugins array (the plugin is an ES module, so this config can't \`require\` it):\nplugins: [/* your plugins */, ${dynamicElement()}],`;
  }
  return `import ${name} from "${PLUGIN_PACKAGE}";\n// ...and add ${name}() to your config's plugins array:\nplugins: [/* your plugins */, ${name}()],`;
}

/**
 * The edits that add `call` as the last element of `array`.
 *
 * The comma goes right after the last element's own last token, and the new element goes after
 * whatever comments follow it, so a comment is never rewritten and never swallows the comma.
 */
function appendToArray(src: string, sf: ts.SourceFile, array: ts.ArrayLiteralExpression, call: string, eol: string): ConfigTextEdit[] {
  const open = array.getStart(sf);
  const close = array.getEnd() - 1; // the `]`
  const last = array.elements[array.elements.length - 1];

  if (!last) {
    const inside = scanTriviaBetween(src, open + 1, close);
    // Nothing but white space between the brackets: the array becomes `[call]`.
    if (inside.lastCommentEnd === undefined) return [{ pos: open + 1, end: close, text: call }];
    // Only comments: keep them, and put the call after the last one.
    const at = inside.lastCommentEnd;
    const text = inside.hasNewline ? `${eol}${configLineIndent(src, inside.lastCommentStart ?? at)}${call}` : ` ${call}`;
    return [{ pos: at, end: at, text }];
  }

  const lastEnd = last.getEnd();
  const after = scanTriviaBetween(src, lastEnd, close);
  const hadComma = after.commaEnd !== undefined;
  // Where the new element goes: past the comma and past the comments that follow the last element.
  const at = Math.max(after.commaEnd ?? lastEnd, after.lastCommentEnd ?? lastEnd);
  const edits: ConfigTextEdit[] = [];
  if (!hadComma) edits.push({ pos: lastEnd, end: lastEnd, text: "," });
  if (after.hasNewline) {
    // The `]` is on a later line: the new element gets a line of its own, indented like the last
    // one, and keeps the array's trailing-comma style.
    const indent = configLineIndent(src, last.getStart(sf));
    edits.push({ pos: at, end: at, text: `${eol}${indent}${call}${hadComma ? "," : ""}` });
  } else {
    edits.push({ pos: at, end: at, text: ` ${call}` });
  }
  return edits;
}

/** The edits that add `plugins: [call]` as the first property of the config object. */
function addPluginsProperty(src: string, sf: ts.SourceFile, obj: ts.ObjectLiteralExpression, call: string, eol: string): ConfigTextEdit[] {
  const afterOpen = obj.getStart(sf) + 1;
  const close = obj.getEnd() - 1; // the `}`
  const rest = src.slice(afterOpen, close);
  const ownLine = /^[ \t]*\r?\n/.exec(rest);
  if (ownLine) {
    // `{` ends its line: `plugins` gets the next line, indented like the first property.
    const first = obj.properties[0];
    const indent = first ? configLineIndent(src, first.getStart(sf)) : `${configLineIndent(src, close)}  `;
    const at = afterOpen + ownLine[0].length;
    return [{ pos: at, end: at, text: `${indent}plugins: [${call}],${eol}` }];
  }
  const blank = /^[ \t]*/.exec(rest)?.[0].length ?? 0;
  const empty = blank === rest.length;
  return [{ pos: afterOpen, end: afterOpen + blank, text: ` plugins: [${call}]${empty ? " " : ", "}` }];
}

/** The edit that adds the import after the last top-level import, matching its quote and semicolon style. */
function addImport(src: string, sf: ts.SourceFile, eol: string): { edit: ConfigTextEdit; line: string } {
  let lastImport: ts.ImportDeclaration | undefined;
  for (const stmt of sf.statements) if (ts.isImportDeclaration(stmt)) lastImport = stmt;
  if (!lastImport) {
    const line = `import ${DEFAULT_NAME} from "${PLUGIN_PACKAGE}";`;
    return { edit: { pos: 0, end: 0, text: `${line}${eol}` }, line };
  }
  const quote = src[lastImport.moduleSpecifier.getStart(sf)] === "'" ? "'" : '"';
  const semi = src[lastImport.getEnd() - 1] === ";" ? ";" : "";
  const line = `import ${DEFAULT_NAME} from ${quote}${PLUGIN_PACKAGE}${quote}${semi}`;
  // After the import and any comment that trails it on its line.
  const trailing = ts.getTrailingCommentRanges(src, lastImport.getEnd()) ?? [];
  const at = trailing.length ? trailing[trailing.length - 1]!.end : lastImport.getEnd();
  return { edit: { pos: at, end: at, text: `${eol}${line}` }, line };
}

/**
 * Add `import inspa from "@inspa/vite-plugin"` and `inspa()` to the
 * `plugins` array of a vite.config source. Idempotent: running it on its own
 * output returns `changed: false`. With `format: "cjs"` (see `viteConfigFormat`) it adds a dynamic
 * `import()` to the plugins array and no import line. Only inserts text: every character of the input, its comments
 * and its line endings included, is kept (bar the white space inside an empty `[ ]` or `{ }`).
 */
export function addInspaPlugin(input: string, options: AddPluginOptions = {}): AddPluginResult {
  const format = options.format ?? "esm";
  const sf = parseConfigSource(input);
  const eol = configLineEnding(input);
  const existingName = findImportName(sf);
  const name = existingName ?? DEFAULT_NAME;
  const fail = (reason: string): AddPluginResult => ({
    changed: false,
    source: input,
    edits: [],
    reason,
    manual: manualInstructions(name, existingName ? "esm" : format),
  });
  const already = (): AddPluginResult => ({ changed: false, source: input, edits: [], alreadyConfigured: true });

  if (configSyntaxErrorCount(sf) > 0) return fail("The config has a syntax error, so it can't be edited safely; is the file valid?");

  const obj = findConfigObject(sf);
  if (!obj) {
    if ((existingName && hasCallTo(sf, existingName)) || hasDynamicImport(sf)) return already();
    return fail(
      "Could not find a `defineConfig({ ... })`, `export default { ... }` or `module.exports = { ... }` object to edit (is the config a function?).",
    );
  }

  const plugins = findPlugins(obj);
  if (plugins === "not-array") {
    return fail("`plugins` is not an array literal, so it can't be edited safely.");
  }
  if (plugins?.elements.some((e) => ts.isOmittedExpression(e))) {
    return fail("The plugins array has an empty slot (`,,`), so it can't be edited safely.");
  }

  const hasCall = plugins ? hasCallTo(plugins, name) : false;
  if ((existingName && hasCall) || (plugins && hasDynamicImport(plugins))) return already();
  // Loaded as CommonJS and not bound by hand: the plugin goes in as a dynamic import, with no import line.
  const dynamic = format === "cjs" && !existingName;
  if (dynamic && hasCall) {
    return fail(`The plugins array calls \`${name}()\`, but nothing imports it, so it can't be edited safely.`);
  }

  const textEdits: ConfigTextEdit[] = [];
  const edits: string[] = [];
  if (!hasCall) {
    const call = dynamic ? dynamicElement(moduleQuote(input, sf)) : `${name}()`;
    if (plugins) {
      textEdits.push(...appendToArray(input, sf, plugins, call, eol));
      edits.push(`added \`${call}\` to the plugins array`);
    } else {
      textEdits.push(...addPluginsProperty(input, sf, obj, call, eol));
      edits.push(`added \`plugins: [${call}]\` to the config`);
    }
  }
  if (!existingName && !dynamic) {
    const { edit, line } = addImport(input, sf, eol);
    textEdits.push(edit);
    edits.unshift(`added \`${line}\``);
  }

  const source = applyConfigEdits(input, textEdits);
  // Never hand back a file that doesn't parse.
  if (!configSourceParses(source)) return fail("The config has a shape this command can't edit safely.");
  return { changed: true, source, edits };
}
