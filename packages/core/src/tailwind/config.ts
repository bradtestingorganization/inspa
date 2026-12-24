/**
 * A Tailwind v3 config's theme (#444, RN-12): the values a `tailwind.config.{js,cjs,mjs,ts,cts,mts}` adds to the scale
 * (`theme.extend.colors.brand` → `bg-brand`) or puts in place of it (`theme.colors`), read as v4-style theme variables
 * (`--color-brand: #ff3366`) so `themeFrom` builds them into the theme like any `@theme` block.
 *
 * The config is code; it is parsed, never run. Only literal values are read: a string, a number, or an array of them
 * (font families, a `fontSize` tuple). Anything else (`colors.blue`, `require(…)`, a function, a spread, `theme(…)`)
 * is left out rather than guessed. Presets and plugins are not read.
 */
import path from "node:path";
import ts = require("typescript");

/** v3 theme key → the v4 variable namespace `classTokenNames` (check-pass.ts) and `themeFrom` use. */
const NAMESPACES: Readonly<Record<string, string>> = {
  colors: "--color-",
  spacing: "--spacing-",
  borderRadius: "--radius-",
  fontSize: "--text-",
  fontWeight: "--font-weight-",
  lineHeight: "--leading-",
  letterSpacing: "--tracking-",
  fontFamily: "--font-",
};

export interface ThemeVar {
  name: string;
  value: string;
}

const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  ".ts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".mts": ts.ScriptKind.TS,
};

/** `x as T`, `x satisfies T`, `(x)`, `x!` → `x`. */
function unwrap(node: ts.Expression): ts.Expression {
  let n = node;
  for (;;) {
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
    else if (ts.isTypeAssertionExpression(n)) n = n.expression;
    else return n;
  }
}

/** A property's key as text (`colors`, `'brand'`, `500`); undefined for a computed key. */
function keyOf(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

/** The object a property holds, when it is an object literal. */
function objectValue(p: ts.ObjectLiteralElementLike): ts.ObjectLiteralExpression | undefined {
  if (!ts.isPropertyAssignment(p)) return undefined;
  const v = unwrap(p.initializer);
  return ts.isObjectLiteralExpression(v) ? v : undefined;
}

/** A literal value as text: a string or number, or for an array its literal items (`fontFamily`) or first item (`fontSize`). */
function literal(node: ts.Expression, first: boolean): string | undefined {
  const n = unwrap(node);
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isNumericLiteral(n)) return n.text.trim() || undefined;
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)) return `-${n.operand.text}`;
  if (ts.isArrayLiteralExpression(n)) {
    const items = n.elements.map((e) => (ts.isSpreadElement(e) ? undefined : literal(e, true)));
    if (first) return items[0];
    const kept = items.filter((s): s is string => !!s);
    return kept.length ? kept.join(", ") : undefined;
  }
  return undefined;
}

/** A theme value that is Tailwind's `theme(…)` helper or a callback reads other values at build time: never guessed. */
const DYNAMIC = /\btheme\s*\(/;

/** One namespace's values: nested colour objects flatten with `-` (`DEFAULT` is the bare key); `0.5` → `0_5`. */
function namespaceVars(obj: ts.ObjectLiteralExpression, prefix: string, key: string, out: ThemeVar[]): void {
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const k = keyOf(p.name);
    if (k === undefined) continue;
    const part = k === "DEFAULT" ? "" : k.replace(/\./g, "_");
    const name = part ? (key ? `${key}-${part}` : part) : key;
    const nested = objectValue(p);
    if (nested) {
      if (prefix === "--color-") namespaceVars(nested, prefix, name, out);
      continue;
    }
    if (!name) continue;
    const value = literal(p.initializer, prefix === "--text-");
    if (value && !DYNAMIC.test(value)) out.push({ name: `${prefix}${name}`, value });
  }
}

/** The vars of one theme object (`theme` or `theme.extend`); `replace`: a namespace here clears Tailwind's defaults first. */
function themeVars(theme: ts.ObjectLiteralExpression, replace: boolean, out: ThemeVar[]): void {
  for (const p of theme.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const k = keyOf(p.name);
    const prefix = k ? NAMESPACES[k] : undefined;
    const obj = objectValue(p);
    if (!prefix || !obj) continue;
    // `--spacing-*: initial` would leave the numeric steps (tailwindTokens always lists them), so spacing only adds.
    if (replace && prefix !== "--spacing-") out.push({ name: `${prefix}*`, value: "initial" });
    namespaceVars(obj, prefix, "", out);
  }
}

/** The config object: the first object literal with a `theme: { … }` property, wherever it is exported from. */
function findTheme(sf: ts.SourceFile): ts.ObjectLiteralExpression | undefined {
  let found: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (ts.isPropertyAssignment(p) && keyOf(p.name) === "theme") {
          const obj = objectValue(p);
          if (obj) {
            found = obj;
            return;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/**
 * The theme variables a v3 config sets, in the order `themeFrom` should apply them after Tailwind's defaults: each
 * namespace `theme` replaces (cleared with `--color-*: initial`, then its values), then everything `theme.extend` adds.
 * Empty for a config with no literal theme, or one that does not parse.
 */
export function tailwindConfigTheme(source: string, file = "tailwind.config.js"): ThemeVar[] {
  let sf: ts.SourceFile;
  try {
    const kind = SCRIPT_KINDS[path.extname(file)] ?? ts.ScriptKind.JS;
    sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, kind);
  } catch {
    return [];
  }
  const theme = findTheme(sf);
  if (!theme) return [];
  const out: ThemeVar[] = [];
  themeVars(theme, true, out);
  for (const p of theme.properties) {
    if (!ts.isPropertyAssignment(p) || keyOf(p.name) !== "extend") continue;
    const extend = objectValue(p);
    if (extend) themeVars(extend, false, out);
  }
  return out;
}
