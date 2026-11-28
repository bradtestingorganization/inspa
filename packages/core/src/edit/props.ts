/**
 * Instance props (#212): read and rewrite the JSX attributes of one call site, found
 * by the `data-inspa-usage` location the Vite plugin stamps (`file:line:col` of the
 * `<Button …>` tag). No agent: the edit is a deterministic, formatting-preserving
 * splice of the source file.
 *
 *   readJsxProps(code, "src/App.tsx", 12, 5)
 *     → { tag: "Button", props: [{ name: "variant", kind: "string", value: "primary", … }], spreads: [] }
 *   rewriteJsxProp(code, "src/App.tsx", 12, 5, "variant", { kind: "string", value: "secondary" })
 *     → the new file text
 *
 * - **Change** replaces only the attribute's value (`"primary"` → `"secondary"`); the
 *   name, the whitespace and comments around it and the rest of the file stay byte for
 *   byte. A string keeps its quote style when it can.
 * - **Add** puts the attribute after the last one (or after the tag name). When the
 *   attributes are one per line, the new one gets its own line with the same indent.
 * - **Remove** deletes the attribute and the whitespace right before it, so neither a
 *   blank line nor a double space is left.
 * - `true` is written as a bare attribute (`disabled`), `false` as `disabled={false}`,
 *   numbers and code as `{…}`.
 *
 * When the same attribute is written twice, the last one (the one React uses) is edited.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

/** What to set a prop to. `remove` deletes the attribute (the component's default applies). */
export type PropValue =
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "number"; value: number }
  | { kind: "expression"; code: string }
  | { kind: "remove" };

export interface JsxPropInfo {
  name: string;
  /**
   * `string` (`a="x"` or `a={"x"}`), `boolean` (bare `a`, `a={true}`, `a={false}`),
   * `number` (`a={3}`), or `expression` (anything else in braces).
   */
  kind: "string" | "boolean" | "number" | "expression";
  /** The value: string text, `"true"`/`"false"`, the number, or the expression's source. */
  value: string;
  /** 1-based line of the attribute. */
  line: number;
}

export interface JsxPropsInfo {
  /** The tag as written, e.g. `Button` or `Ui.Button`. */
  tag: string;
  props: JsxPropInfo[];
  /** Spread attributes as written, e.g. `{...rest}`. */
  spreads: string[];
}

export type PropRefusal = "not-found" | "invalid" | "unchanged" | "stale";

/** Thrown by {@link rewriteJsxProp} / {@link editJsxProp} when the prop can't be edited in place. */
export class PropEditError extends Error {
  readonly reason: PropRefusal;
  constructor(reason: PropRefusal, message: string) {
    super(message);
    this.name = "PropEditError";
    this.reason = reason;
  }
}

const PROP_NAME = /^[A-Za-z_$][\w$-]*(?::[A-Za-z_$][\w$-]*)?$/;

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX; // .jsx, and .js files may contain JSX too
}

function openingOf(el: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxOpeningElement | ts.JsxSelfClosingElement {
  return ts.isJsxElement(el) ? el.openingElement : el;
}

function locate(code: string, file: string, line: number, column: number) {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) {
    throw new PropEditError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  }
  return { sf, open: openingOf(el) };
}

function attrName(a: ts.JsxAttribute): string {
  return a.name.getText();
}

function describeAttr(sf: ts.SourceFile, a: ts.JsxAttribute): JsxPropInfo {
  const line = sf.getLineAndCharacterOfPosition(a.getStart(sf)).line + 1;
  const name = attrName(a);
  const init = a.initializer;
  if (!init) return { name, kind: "boolean", value: "true", line };
  if (ts.isStringLiteral(init)) return { name, kind: "string", value: init.text, line };
  if (ts.isJsxExpression(init) && init.expression) {
    const e = init.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { name, kind: "string", value: e.text, line };
    if (e.kind === ts.SyntaxKind.TrueKeyword) return { name, kind: "boolean", value: "true", line };
    if (e.kind === ts.SyntaxKind.FalseKeyword) return { name, kind: "boolean", value: "false", line };
    if (ts.isNumericLiteral(e)) return { name, kind: "number", value: e.text, line };
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) {
      return { name, kind: "number", value: `-${e.operand.text}`, line };
    }
    return { name, kind: "expression", value: e.getText(sf), line };
  }
  return { name, kind: "expression", value: init.getText(sf), line };
}

/** The attributes written on the call site at `file:line:column` (1-based). */
export function readJsxProps(code: string, file: string, line: number, column = 1): JsxPropsInfo {
  const { sf, open } = locate(code, file, line, column);
  const props: JsxPropInfo[] = [];
  const spreads: string[] = [];
  for (const p of open.attributes.properties) {
    if (ts.isJsxAttribute(p)) {
      const info = describeAttr(sf, p);
      const i = props.findIndex((x) => x.name === info.name);
      if (i >= 0) props.splice(i, 1); // the last one wins, as in React
      props.push(info);
    } else spreads.push(p.getText(sf));
  }
  return { tag: open.tagName.getText(sf), props, spreads };
}

/** A JSX attribute string can't escape: pick a quote the value doesn't contain, or fall back to `{"…"}`. */
function stringInitializer(value: string, preferred: string): string {
  if (/[\r\n\\]/.test(value) || (value.includes('"') && value.includes("'"))) return `{${JSON.stringify(value)}}`;
  const q = value.includes(preferred) ? (preferred === '"' ? "'" : '"') : preferred;
  return `${q}${value}${q}`;
}

function checkExpression(code: string): string {
  const src = code.trim();
  if (!src) throw new PropEditError("invalid", "The expression is empty; remove the prop instead.");
  const sf = ts.createSourceFile("x.tsx", `(${src});`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const diags = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const stmt = sf.statements[0];
  if (diags.length || sf.statements.length !== 1 || !stmt || !ts.isExpressionStatement(stmt)) {
    throw new PropEditError("invalid", `\`${src}\` isn't a single JavaScript expression.`);
  }
  return src;
}

/** The `={…}` part for a value, given the existing initializer's quote style. */
function initializerFor(value: Exclude<PropValue, { kind: "remove" }>, quote: string): string | null {
  switch (value.kind) {
    case "string":
      return stringInitializer(value.value, quote);
    case "boolean":
      return value.value ? null : "{false}";
    case "number":
      if (!Number.isFinite(value.value)) throw new PropEditError("invalid", "The number isn't finite.");
      return `{${String(value.value)}}`;
    case "expression":
      return `{${checkExpression(value.code)}}`;
  }
}

function sameValue(info: JsxPropInfo, value: Exclude<PropValue, { kind: "remove" }>): boolean {
  switch (value.kind) {
    case "string":
      return info.kind === "string" && info.value === value.value;
    case "boolean":
      return info.kind === "boolean" && info.value === String(value.value);
    case "number":
      return info.kind === "number" && Number(info.value) === value.value;
    case "expression":
      return info.kind === "expression" && info.value.replace(/\s+/g, " ") === value.code.trim().replace(/\s+/g, " ");
  }
}

/** Start of the whitespace run right before `pos` (spaces, tabs and line breaks only, never comments). */
function wsStart(code: string, pos: number): number {
  let i = pos;
  while (i > 0 && /[ \t\r\n]/.test(code[i - 1]!)) i--;
  return i;
}

/**
 * Set (or remove) attribute `name` on the call site at `file:line:column` and return the
 * new file contents. Throws {@link PropEditError} (`not-found`, `invalid`, `unchanged`).
 */
export function rewriteJsxProp(code: string, file: string, line: number, column: number, name: string, value: PropValue): string {
  if (!PROP_NAME.test(name)) throw new PropEditError("invalid", `\`${name}\` isn't a valid prop name.`);
  if (name === "children") throw new PropEditError("invalid", "Children aren't a prop here: edit the text on the canvas, or use the prompt.");
  const { sf, open } = locate(code, file, line, column);
  const attrs = open.attributes.properties;
  let attr: ts.JsxAttribute | undefined;
  for (const p of attrs) if (ts.isJsxAttribute(p) && attrName(p) === name) attr = p;

  if (value.kind === "remove") {
    if (!attr) throw new PropEditError("unchanged", `<${open.tagName.getText(sf)}> has no \`${name}\` prop to remove.`);
    const start = wsStart(code, attr.getStart(sf));
    return code.slice(0, start) + code.slice(attr.end);
  }

  if (attr) {
    if (sameValue(describeAttr(sf, attr), value)) throw new PropEditError("unchanged", `\`${name}\` already has that value.`);
    const init = attr.initializer;
    const quote = init && ts.isStringLiteral(init) ? code[init.getStart(sf)]! : '"';
    // `a={"x"}` → keep the braces and quote style, change only the literal.
    if (value.kind === "string" && init && ts.isJsxExpression(init) && init.expression && ts.isStringLiteral(init.expression)) {
      const lit = init.expression;
      const s = lit.getStart(sf);
      const q = code[s]!;
      const next = q === "'" ? `'${value.value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'` : JSON.stringify(value.value);
      return code.slice(0, s) + next + code.slice(lit.end);
    }
    const next = initializerFor(value, quote);
    const nameEnd = attr.name.end;
    if (next === null) return code.slice(0, nameEnd) + code.slice(attr.end); // bare `disabled`
    if (!init) return code.slice(0, nameEnd) + "=" + next + code.slice(attr.end);
    return code.slice(0, init.getStart(sf)) + next + code.slice(init.end);
  }

  // Add after the last attribute, or after the tag name (and its type arguments).
  const next = initializerFor(value, '"');
  const text = next === null ? name : `${name}=${next}`;
  const last = attrs[attrs.length - 1];
  const anchor = last ? last.end : open.typeArguments ? code.indexOf(">", open.typeArguments.end) + 1 : open.tagName.end;
  let sep = " ";
  if (last) {
    // One attribute per line (`<Button\n  a="x"\n  b>`): put the new one on its own line, same indent.
    const lastStart = last.getStart(sf);
    const before = code.slice(wsStart(code, lastStart), lastStart);
    const nl = before.lastIndexOf("\n");
    if (nl >= 0) sep = before.slice(nl).replace(/^\r?\n/, "\n");
    if (nl >= 0 && before.includes("\r\n")) sep = "\r" + sep;
  }
  return code.slice(0, anchor) + sep + text + code.slice(anchor);
}

/** The value as the UI and History show it: `"secondary"`, `true`, `{3}`, `{total}`, or `(removed)`. */
export function propValueLabel(value: PropValue | JsxPropInfo | undefined): string {
  if (!value) return "(not set)";
  if (value.kind === "remove") return "(removed)";
  if (value.kind === "string") return JSON.stringify(value.value);
  if (value.kind === "boolean") return String(value.value);
  if (value.kind === "number") return `{${String(value.value)}}`;
  return `{${"code" in value ? value.code.trim() : value.value}}`;
}

export interface PropEditResult {
  /** Repo-root-relative file that changed (forward slashes). */
  file: string;
  /** The call site that was edited (`file:line:col`). */
  src: string;
  tag: string;
  name: string;
  before: string;
  after: string;
  /** The value before (undefined when the prop wasn't set) and the new one. */
  old?: JsxPropInfo;
  value: PropValue;
  /** The change as a unified diff, like an agent edit's `diffs` entry. */
  diff: FileDiff;
}

/** The call site's attributes, read from disk. */
export async function inspectProps(root: string, src: string): Promise<JsxPropsInfo & { src: string }> {
  const loc = resolveSource(root, src);
  const code = await readResolved(loc);
  return { ...readJsxProps(code, loc.file, loc.line, loc.column ?? 1), src };
}

/**
 * Set (or remove) prop `name` on the call site `src` on disk. With `expect` (the value
 * the designer saw, as {@link JsxPropInfo.value}, or null for "not set"), refuses
 * (`stale`) when the source no longer matches, so it never edits the wrong thing.
 */
export async function editJsxProp(
  root: string,
  opts: { src: string; name: string; value: PropValue; expect?: string | null },
): Promise<PropEditResult> {
  const loc = resolveSource(root, opts.src);
  const abs = loc.abs;
  const code = await readResolved(loc);
  const col = loc.column ?? 1;
  const info = readJsxProps(code, loc.file, loc.line, col);
  const old = info.props.find((p) => p.name === opts.name);
  if (opts.expect !== undefined && (opts.expect === null ? old !== undefined : old?.value !== opts.expect)) {
    throw new PropEditError("stale", `\`${opts.name}\` in the source no longer matches the page; reload the app and try again.`);
  }
  const after = rewriteJsxProp(code, loc.file, loc.line, col, opts.name, opts.value);
  assertInDesignerScope(root, [abs]);
  commitSource(loc, after, true);
  const dir = await mkdtemp(join(tmpdir(), "inspa-prop-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(code), Buffer.from(after));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: loc.file,
    src: opts.src,
    tag: info.tag,
    name: opts.name,
    before: code,
    after,
    ...(old ? { old } : {}),
    value: opts.value,
    diff,
  };
}

/** Parse a `PropValue` from untrusted JSON (the API body). Returns null when it's malformed. */
export function parsePropValue(v: unknown): PropValue | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  switch (o.kind) {
    case "string":
      return typeof o.value === "string" ? { kind: "string", value: o.value } : null;
    case "boolean":
      return typeof o.value === "boolean" ? { kind: "boolean", value: o.value } : null;
    case "number":
      return typeof o.value === "number" && Number.isFinite(o.value) ? { kind: "number", value: o.value } : null;
    case "expression":
      return typeof o.code === "string" ? { kind: "expression", code: o.code } : null;
    case "remove":
      return { kind: "remove" };
    default:
      return null;
  }
}
