/**
 * What the `inspa init` codemods (vite.config here, next.config in the CLI) share: parse a config
 * file with the TypeScript parser, find things by their place in the syntax tree, and write the
 * change as insertions at token positions. Nothing here decides where to edit from the text of a
 * line, so a comment, a string or an odd layout can't move an edit (#1556).
 */
import ts = require("typescript");

/** A replacement of `[pos, end)` with `text`; an insertion when `pos === end`. */
export interface ConfigTextEdit {
  pos: number;
  end: number;
  text: string;
}

/**
 * Apply edits to `src`. They must not overlap; two insertions at the same position land in the
 * order given.
 */
export function applyConfigEdits(src: string, edits: readonly ConfigTextEdit[]): string {
  const sorted = edits.map((e, i) => ({ e, i })).sort((a, b) => a.e.pos - b.e.pos || a.i - b.i);
  let out = "";
  let at = 0;
  for (const { e } of sorted) {
    out += src.slice(at, e.pos) + e.text;
    at = e.end;
  }
  return out + src.slice(at);
}

/**
 * Parse a config file. TypeScript syntax is a superset of what a `.js`, `.mjs` or `.cjs` config
 * holds, so one parse serves every extension.
 */
export function parseConfigSource(src: string): ts.SourceFile {
  return ts.createSourceFile("config.ts", src, ts.ScriptTarget.Latest, /* setParentNodes */ true, ts.ScriptKind.TS);
}

/** How many syntax errors the parser found in `sf`. */
export function configSyntaxErrorCount(sf: ts.SourceFile): number {
  return ((sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics ?? []).length;
}

/** True when `src` parses without a syntax error. */
export function configSourceParses(src: string): boolean {
  return configSyntaxErrorCount(parseConfigSource(src)) === 0;
}

/** The line ending a config file uses: CRLF if it has any, else LF. */
export function configLineEnding(src: string): "\r\n" | "\n" {
  return src.includes("\r\n") ? "\r\n" : "\n";
}

/** The spaces and tabs that start the line `pos` is on. */
export function configLineIndent(src: string, pos: number): string {
  const lineStart = src.lastIndexOf("\n", pos - 1) + 1;
  return /^[ \t]*/.exec(src.slice(lineStart))?.[0] ?? "";
}

/** `expr` without the parentheses, `as` and `satisfies` around it. */
export function unwrapConfigExpression(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
}

export interface TriviaBetween {
  /** End of the comma token in the range, if there is one. */
  commaEnd?: number;
  /** End of the last comment in the range (a `//` comment ends before its line break), if any. */
  lastCommentEnd?: number;
  /** Start of that last comment. */
  lastCommentStart?: number;
  /** True when the range holds a line break outside comments or inside a block comment. */
  hasNewline: boolean;
}

/**
 * Scan the tokens of `src` in `[from, to)`: a range that holds only commas, white space and
 * comments (what sits between an array's last element and its `]`).
 */
export function scanTriviaBetween(src: string, from: number, to: number): TriviaBetween {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, /* skipTrivia */ false, ts.LanguageVariant.Standard, src, undefined, from, to - from);
  const found: TriviaBetween = { hasNewline: false };
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.CommaToken) {
      found.commaEnd ??= scanner.getTokenEnd();
    } else if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      found.lastCommentStart = scanner.getTokenStart();
      found.lastCommentEnd = scanner.getTokenEnd();
      if (/\n/.test(scanner.getTokenText())) found.hasNewline = true;
    } else if (kind === ts.SyntaxKind.NewLineTrivia) {
      found.hasNewline = true;
    }
  }
  return found;
}

/** One place a config file sets its default export. */
export interface ConfigExport {
  /**
   * `expression`: a value that can be wrapped in a call, at `[start, end)`.
   * `declaration`: `export default function ...` or `export default class ...`.
   * `type`: `export default interface ...` and other non-values.
   */
  kind: "expression" | "declaration" | "type";
  /** Start of the exported expression (or of the declaration). */
  start: number;
  /** End of the exported expression: its last token, before any comment or `;` after it. */
  end: number;
}

export interface ConfigExports {
  /** False when the file has a syntax error; `esm` and `cjs` are then empty. */
  parses: boolean;
  /** Every `export default ...`. */
  esm: ConfigExport[];
  /** Every `module.exports = ...`. */
  cjs: ConfigExport[];
}

/**
 * Find where a config file sets its default export, by syntax: `export default <expr>` statements
 * and `module.exports = <expr>` assignments, with the exact span of each expression.
 */
export function findConfigExports(src: string): ConfigExports {
  const sf = parseConfigSource(src);
  const found: ConfigExports = { parses: configSyntaxErrorCount(sf) === 0, esm: [], cjs: [] };
  if (!found.parses) return found;

  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      found.esm.push({ kind: "expression", start: stmt.expression.getStart(sf), end: stmt.expression.getEnd() });
      continue;
    }
    const modifiers = ts.canHaveModifiers(stmt) ? (ts.getModifiers(stmt) ?? []) : [];
    const defaultKeyword = modifiers.find((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (defaultKeyword) {
      const kind = ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) ? "declaration" : "type";
      found.esm.push({ kind, start: defaultKeyword.getEnd(), end: stmt.getEnd() });
    }
  }

  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      ts.isIdentifier(node.left.expression) &&
      node.left.expression.text === "module" &&
      node.left.name.text === "exports"
    ) {
      found.cjs.push({ kind: "expression", start: node.right.getStart(sf), end: node.right.getEnd() });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

// The Next.js overlay codemod (#1618) is exported through this module: index.ts is a shared barrel
// that this lane does not edit, and it already re-exports everything here.
export * from "./nextOverlay.js";
