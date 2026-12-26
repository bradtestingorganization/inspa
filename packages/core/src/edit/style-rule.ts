/**
 * Direct write for CSS token projects (#1373), no agent: set one property of the selected
 * JSX element in its own stylesheet rule.
 *
 *   editStyleRule(root, { src: "src/Card.tsx:4:7", changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }] }, tokens)
 *     → `.card-title { padding: var(--space-2) }` becomes `padding: var(--space-3)` in src/Card.css
 *
 * It only writes when the edit is certain, and refuses (`StyleRuleError`, the UI hands the
 * request to the agent) in every other case:
 *
 * - the element's `className` is a plain string (or the string arguments of `cn()` / `clsx()`),
 *   and it has no inline `style` (`no-class`, `mismatch`);
 * - exactly one top-level rule in the project's `.css` files has one of its classes as the whole
 *   selector (`.card-title { … }`; not a selector list, not inside `@media`, no nested rules)
 *   and sets the property to what the browser computed for the element (`from`): `var(--token)`
 *   is resolved with the project's tokens, lengths and colours are compared by value
 *   (`no-rule`, `ambiguous`, `mismatch`);
 * - when no rule sets the property, it is added to the element's only class rule, and only for
 *   an inherited property (`color`, `font-size`, …) or one still at its initial value
 *   (`padding: 0px`): otherwise another rule sets it, and that one can't be found from here;
 * - the class is used by this element only: it is written once in the project's source, so the
 *   change can't restyle anything the designer didn't select (`shared`).
 *
 * An element styled in the page's code (`style={{ … }}`) has no rule: its own style object takes the change (inline-style.ts).
 *
 * Only the declaration's value changes (or one line is added); the rest of the file stays byte
 * for byte.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { writeFileAtomic } from "../atomic-write.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { tokenNamePattern, tokenSourceFiles } from "../token-refs.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { parseColour } from "./selection-colours.js";
import { inlineStyleEdit, type InlineStyleEdit } from "./inline-style.js";
import { borderPart, longhandsOf, namesFor, saysAbout, scriptKind, valueParts, withBorderPart } from "./style-values.js";
import { findJsxElement } from "./text.js";
import { readResolved, resolveSource } from "../source-resolve.js";

export type StyleRuleRefusal = "invalid" | "not-found" | "no-class" | "no-rule" | "ambiguous" | "shared" | "mismatch" | "unchanged" | "no-dark";

export class StyleRuleError extends Error {
  readonly reason: StyleRuleRefusal;
  constructor(reason: StyleRuleRefusal, message: string) {
    super(message);
    this.name = "StyleRuleError";
    this.reason = reason;
  }
}

export interface StyleRuleChange {
  prop: string;
  /** The value to write, e.g. `var(--space-3)`. */
  value: string;
  token?: string;
  /** What the browser computed for the element before the change (`8px`, `rgb(14, 15, 18)`). */
  from: string;
  /** The element's computed font size before the change (`32px`): what `line-height: 1.2` and `1em` are worth on it. */
  fontSize?: string;
  /** What the page's own CSS says there, where the browser computes something else (`width: 50%` is `640px`). */
  authored?: string;
}

export interface StyleRuleEditRequest {
  /** The element, `file:line:col` (its JSX start). */
  src: string;
  changes: StyleRuleChange[];
  /**
   * The inspector's scope chip (IN-3): a media condition (`(min-width: 768px)`) to write into
   * `@media <media> { .class { … } }` instead of the element's own rule.
   */
  media?: string;
  /** The themes the write is for. `dark` alone writes the project's dark rule; both also update a dark rule that sets the property. */
  themes?: Array<"light" | "dark">;
  /**
   * #995: the call site of the component instance `src` belongs to (`data-inspa-usage`, `<Button>` in
   * InvoicesPage.tsx). When `src`'s className is built at run time from a `className` the component forwards,
   * the change is written for this instance only: a class on the call site and a rule of its own (see
   * `instanceEdit`), never the component's shared rule.
   */
  usage?: string;
  /** With `usage`: refuse rather than change every instance, and let the instance's rule win over the component's. */
  only?: boolean;
}

export interface StyleRuleEditResult {
  files: string[];
  diffs: FileDiff[];
  tag: string;
  /** One per change: the rule it went into, and the declaration's value before (null: added) and after. */
  changes: Array<{ prop: string; file: string; selector: string; before: string | null; after: string; media?: string }>;
}

/** The project's tokens; `themes.dark` is a token's value in the dark theme, when one overrides it (cli `readTokens`). */
type TokenValues = ReadonlyArray<{ name: string; value: string; themes?: Readonly<Record<string, string>> }>;

/** Class-merging helpers whose string arguments are class lists (as the Tailwind edits read them). */
const CLASS_FNS = /^(cn|clsx|cx|classnames|classNames|twMerge|twJoin)$/;

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html|mdx)$/i;

/** Properties that inherit: an element's rule often doesn't set them, and adding them there is how they are set. */
const INHERITED = new Set(["color", "font-size", "font-weight", "font-family", "font-style", "line-height", "letter-spacing", "text-align", "text-transform"]);

/** A Hug element's first size, or where it sits, comes from layout, not a rule: its own rule takes the declaration (resize handles, Fixed size; #867). */
const SIZING = /^(?:(?:min-|max-)?(?:width|height)|top|right|bottom|left)$/;

/** What the browser shows when no rule sets the property. */
const INITIAL: Readonly<Record<string, RegExp>> = {
  "border-style": /^none$/,
  "justify-content": /^normal$/,
  "align-items": /^normal$/,
  "flex-direction": /^row$/,
  display: /^(?:block|inline)$/,
  opacity: /^1$/,
  "background-image": /^none$/,
  "text-decoration": /^none$/,
  "object-fit": /^fill$/,
  "object-position": /^50% 50%$/,
  "flex-wrap": /^nowrap$/,
  "aspect-ratio": /^auto$/,
  position: /^static$/,
  "z-index": /^auto$/,
  overflow: /^visible$/,
  rotate: /^none$/,
  filter: /^none$/,
  "backdrop-filter": /^none$/,
};

/** A computed value that means "nothing sets this property". */
function isInitial(prop: string, value: string): boolean {
  const v = value.trim().toLowerCase();
  if (INITIAL[prop]) return INITIAL[prop].test(v);
  if (prop === "background-color") return v === "transparent" || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(v);
  if (prop === "gap") return v === "normal" || v === "0px" || v === "normal normal";
  if (prop === "box-shadow") return v === "none";
  return v === "0px" || v === "0";
}

/** The stylesheet modules a file imports: `import styles from "./Card.module.css"`, by the name it uses. */
function moduleImports(code: string): Array<{ name: string; path: string }> {
  return [...code.matchAll(/^\s*import\s+(?:\*\s+as\s+)?([\w$]+)\s+from\s+["']([^"'\n]+\.module\.css)["']/gm)].map((m) => ({ name: m[1]!, path: m[2]! }));
}

/** Nothing sets the property on the element, or it only inherits it. */
export const isUnset = (c: StyleRuleChange) => INHERITED.has(c.prop) || SIZING.test(c.prop) || isInitial(c.prop, c.from);

/** What an element says about its classes, and where one more goes. */
export interface ClassSource {
  tag: string;
  classes: string[];
  /** The classes are a module's (`styles.card`): the name the file uses for it, and the path it imports. */
  module?: { name: string; path: string };
  /** The file's text with one more class on the element. */
  add: (cls: string, module?: string) => string;
}

/** The classes the JSX element at `line:column` always has. Throws `not-found` / `no-class` / `mismatch`; with `bare`, an element without a className has none. */
export function readClasses(code: string, file: string, line: number, column: number, bare = false): ClassSource {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el)
    throw new StyleRuleError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = open.tagName.getText(sf);
  let attr: ts.JsxAttribute | undefined;
  let spread = false;
  for (const p of open.attributes.properties) {
    if (!ts.isJsxAttribute(p)) {
      spread = true;
      continue;
    }
    const name = p.name.getText(sf);
    if (name === "style") throw new StyleRuleError("mismatch", `<${tag}> has inline styles, which win over its stylesheet rule.`);
    if (name === "className" || name === "class") attr = p;
  }
  const splice = (at: number, end: number, text: string) => code.slice(0, at) + text + code.slice(end);
  if (!attr) {
    if (!bare || spread) throw new StyleRuleError("no-class", `<${tag}> has no className, so there is no rule of its own to change.`);
    const at = (open.typeArguments ?? open.tagName).end;
    return { tag, classes: [], add: (cls, module) => splice(at, at, module ? ` className={${member(module, cls)}}` : ` className="${cls}"`) };
  }
  const init = attr.initializer;
  const expr = init && ts.isJsxExpression(init) ? init.expression : init;
  const isLit = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
  const isCall = !!expr && ts.isCallExpression(expr) && CLASS_FNS.test(expr.expression.getText(sf));
  const imports = moduleImports(code);
  /** `styles.card`, `styles["card"]`. */
  const refOf = (n: ts.Node): { from: string; cls: string } | null => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) return { from: n.expression.text, cls: n.name.text };
    if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression) && isLit(n.argumentExpression))
      return { from: n.expression.text, cls: n.argumentExpression.text };
    return null;
  };
  const parts: readonly ts.Node[] = !expr
    ? []
    : isCall
      ? (expr as ts.CallExpression).arguments
      : ts.isTemplateExpression(expr)
        ? expr.templateSpans.map((t) => t.expression)
        : [expr];
  const refs = parts.map(refOf).filter((r) => r !== null && imports.some((i) => i.name === r.from)) as Array<{ from: string; cls: string }>;
  const module = imports.find((i) => i.name === refs[0]?.from);
  const text =
    expr && isLit(expr)
      ? expr.text
      : isCall
        ? parts
            .filter(isLit)
            .map((l) => l.text)
            .join(" ")
        : null;
  const classes = module ? [...new Set(refs.map((r) => r.cls))] : [...new Set((text ?? "").split(/\s+/).filter(Boolean))];
  if (!expr || (!module && text === null) || !classes.length || refs.some((r) => r.from !== module?.name))
    throw new StyleRuleError("no-class", `The className of <${tag}> isn't a plain string, so its rule can't be found for certain.`);
  const add = (cls: string) => {
    if (isCall) {
      const last = parts.at(-1)!.end;
      return splice(last, last, `, ${module ? member(module.name, cls) : JSON.stringify(cls)}`);
    }
    if (isLit(expr) || ts.isTemplateExpression(expr)) return splice(expr.end - 1, expr.end - 1, ` ${module ? `\${${member(module.name, cls)}}` : cls}`);
    return splice(expr.getStart(sf), expr.end, `\`\${${expr.getText(sf)}} \${${member(module!.name, cls)}}\``);
  };
  return { tag, classes, ...(module ? { module } : {}), add };
}

const member = (module: string, cls: string) => (/^[A-Za-z_$][\w$]*$/.test(cls) ? `${module}.${cls}` : `${module}[${JSON.stringify(cls)}]`);

/** {@link readClasses}, for an element whose classes are plain ones. */
export function staticClasses(code: string, file: string, line: number, column: number): { tag: string; classes: string[] } {
  const { tag, classes, module } = readClasses(code, file, line, column);
  if (module) throw new StyleRuleError("no-class", `The className of <${tag}> isn't a plain string, so its rule can't be found for certain.`);
  return { tag, classes };
}

/** Comments and quoted strings, skipped while scanning CSS. */
function opaque(css: string): Uint8Array {
  const mask = new Uint8Array(css.length);
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const stop = end < 0 ? css.length : end + 2;
      mask.fill(1, i, stop);
      i = stop - 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
      mask.fill(1, i, Math.min(j + 1, css.length));
      i = j;
    }
  }
  return mask;
}

export interface TopRule {
  /** The whole prelude, comments dropped and whitespace collapsed (`.a, .b`). */
  selector: string;
  bodyStart: number;
  close: number;
  /** True when the body holds another block (CSS nesting). */
  nested: boolean;
}

/** The style rules at the top level of a stylesheet (not inside `@media` or another at-rule), in order. */
export function topLevelRules(css: string): TopRule[] {
  const mask = opaque(css);
  const out: TopRule[] = [];
  let depth = 0;
  let start = 0;
  let cur: TopRule | null = null;
  for (let i = 0; i < css.length; i++) {
    if (mask[i]) continue;
    const c = css[i];
    if (c === ";" && depth === 0) start = i + 1;
    else if (c === "{") {
      if (depth === 0) {
        const selector = css
          .slice(start, i)
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\s+/g, " ")
          .trim();
        cur = selector.startsWith("@") ? null : { selector, bodyStart: i + 1, close: -1, nested: false };
      } else if (depth === 1 && cur) cur.nested = true;
      depth++;
    } else if (c === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        if (cur) out.push({ ...cur, close: i });
        cur = null;
        start = i + 1;
      }
    }
  }
  return out;
}

export interface Declaration {
  prop: string;
  value: string;
  /** Where the value sits in the body (trimmed). */
  start: number;
  end: number;
}

/** The declarations of a rule body without nested blocks. Comments and quoted strings never split one. */
export function declarationsOf(body: string): Declaration[] {
  const mask = opaque(body);
  const out: Declaration[] = [];
  let paren = 0;
  let declStart = 0;
  for (let i = 0; i <= body.length; i++) {
    const atEnd = i === body.length;
    if (!atEnd && mask[i]) continue;
    const c = body[i];
    if (c === "(") paren++;
    else if (c === ")") paren = Math.max(0, paren - 1);
    if (!atEnd && !(c === ";" && paren === 0)) continue;
    let colon = -1;
    for (let k = declStart; k < i; k++) {
      if (!mask[k] && body[k] === ":") {
        colon = k;
        break;
      }
    }
    if (colon > declStart) {
      const prop = body
        .slice(declStart, colon)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .trim()
        .toLowerCase();
      let s = colon + 1;
      let e = i;
      while (s < e && /\s/.test(body[s]!)) s++;
      while (e > s && /\s/.test(body[e - 1]!)) e--;
      if (/^-{0,2}[a-z][\w-]*$/.test(prop) && e > s) out.push({ prop, value: body.slice(s, e), start: s, end: e });
    }
    declStart = i + 1;
  }
  return out;
}

/** `body` with `prop: value;` added as its last declaration, in the body's own indentation. */
export function appendDeclaration(body: string, prop: string, value: string): string {
  const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? "  ";
  const head = body.replace(/\s*$/, "");
  const sep = head.trim() && !/;$|\*\/$/.test(head) ? ";" : "";
  return body.includes("\n") || !head.trim()
    ? `${head}${sep}\n${indent}${prop}: ${value};\n${/\n([ \t]*)$/.exec(body)?.[1] ?? ""}`
    : `${head}${sep} ${prop}: ${value}; `;
}

const VAR = /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g;

/** `var(--x)` / `var(--x, fallback)` replaced by the token's value (or the fallback); null when a token is unknown. */
function resolveVars(value: string, tokens: TokenValues): string | null {
  let out = value;
  for (let round = 0; round < 8; round++) {
    if (!out.includes("var(")) return out;
    let failed = false;
    const next = out.replace(VAR, (_m, name: string, fallback: string | undefined) => {
      const t = tokens.find((x) => x.name === name);
      if (t) return t.value.trim();
      if (fallback !== undefined && fallback.trim()) return fallback.trim();
      failed = true;
      return "";
    });
    if (failed || next === out) return null;
    out = next;
  }
  return out.includes("var(") ? null : out;
}

const WEIGHTS: Record<string, number> = { normal: 400, bold: 700 };

/** A length or plain number as a px number: `12px`, `0.75rem` (16px root), `600`, `0`; NaN otherwise. */
function numberOf(part: string): number {
  const v = part.trim().toLowerCase();
  if (v in WEIGHTS) return WEIGHTS[v]!;
  const m = /^(-?\d*\.?\d+)(px|rem)?$/.exec(v);
  if (!m) return NaN;
  return m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1]);
}

/** A part measured by the element's font size, in px: `1.2` and `120%` for a line height, `1em` for anything but the font size itself (its parent's). */
function ofFontSize(prop: string, part: string, size: number): string {
  const m = /^(-?\d*\.?\d+)(em|%)?$/i.exec(part);
  if (!m || Number.isNaN(size) || prop === "font-size") return part;
  const unit = m[2]?.toLowerCase();
  if (unit !== "em" && prop !== "line-height") return part;
  return `${(Number(m[1]) * size) / (unit === "%" ? 100 : 1)}px`;
}

function samePart(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const x = numberOf(a);
  const y = numberOf(b);
  if (!Number.isNaN(x) && !Number.isNaN(y)) return Math.abs(x - y) < 0.01;
  const p = parseColour(a);
  const q = parseColour(b);
  return !!p && !!q && p[0] === q[0] && p[1] === q[1] && p[2] === q[2] && Math.abs(p[3] - q[3]) < 0.002;
}

/** `8px 16px` → top right bottom left, as the box shorthands expand. */
function fourSides(parts: string[]): string[] | null {
  if (parts.length === 1) return [parts[0]!, parts[0]!, parts[0]!, parts[0]!];
  if (parts.length === 2) return [parts[0]!, parts[1]!, parts[0]!, parts[1]!];
  if (parts.length === 3) return [parts[0]!, parts[1]!, parts[2]!, parts[1]!];
  return parts.length === 4 ? parts : null;
}

const BOX = new Set(["padding", "margin", "border-radius"]);

/** The families of a font stack, however they are quoted: a browser writes `'Open Sans',serif` as `"Open Sans", serif`. */
const families = (stack: string) =>
  stack
    .split(",")
    .map((f) => f.replace(/["']/g, "").trim().replace(/\s+/g, " ").toLowerCase())
    .join();

/** A gradient as its parts, however its colours and spaces are written: `to bottom` is what it does when it doesn't say. */
const pictureKey = (value: string) =>
  value
    .replace(/#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^()]*\)|\b[a-z]+\b(?!\()/gi, (c) => parseColour(c)?.join("|") ?? c)
    .toLowerCase()
    .replace(/gradient\(\s*(?:to bottom|180deg)\s*,/g, "gradient(")
    .split(/([(),]|\s+)/)
    .filter((t) => t.trim())
    .map((t) => t.replace(/^(-?\d*\.?\d+)(?=[a-z%]*$)/, (n) => String(Math.round(Number(n) * 100) / 100)))
    .join(" ");

/** A shadow's layers as their colour and four sizes: a browser puts the colour first and writes every size out. */
const shadowKey = (value: string) =>
  value
    .split(/,(?![^(]*\))/)
    .map((layer) => {
      const parts = valueParts(layer);
      const sizes = parts.map(numberOf).filter((n) => !Number.isNaN(n));
      const words = parts.filter((p) => Number.isNaN(numberOf(p))).map((p) => parseColour(p)?.join("|") ?? p.toLowerCase());
      return [...words.sort(), ...[...sizes, 0, 0, 0, 0].slice(0, 4)].join(" ");
    })
    .join();

/** A value without the spaces and units a browser adds when it writes a stylesheet out. */
const spelled = (value: string) =>
  value
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/(?<![\d.])0px/g, "0")
    .replace(/(?<!\d)\./g, "0.");

/**
 * Does the declared value (as written in the rule) render as `computed` (what the browser
 * reported)? Tokens are resolved, lengths and colours compared by value, box shorthands by side. `fontSize`, the
 * element's own, tells what `line-height: 1.2` and `1em` come to.
 */
export function rendersAs(prop: string, declared: string, computed: string, tokens: TokenValues, fontSize?: string): boolean {
  if (/!important/i.test(declared)) return false;
  const resolved = resolveVars(declared, tokens);
  if (resolved === null) return false;
  if (prop === "font-family") return families(resolved) === families(computed);
  if (prop === "box-shadow") return shadowKey(resolved) === shadowKey(computed);
  if (prop === "background-image") return pictureKey(resolved) === pictureKey(computed);
  const size = fontSize ? numberOf(fontSize) : NaN;
  let a = valueParts(resolved).map((p) => ofFontSize(prop, p, size));
  let b = valueParts(computed);
  if (!a.length || !b.length) return false;
  if (prop === "gap") {
    // `gap: 8px` computes to `8px`, or `8px 8px` when read as row and column.
    if (a.length === 1) a = [a[0]!, a[0]!];
    if (b.length === 1) b = [b[0]!, b[0]!];
  }
  if (BOX.has(prop)) {
    const x = fourSides(a);
    const y = fourSides(b);
    if (!x || !y) return false;
    a = x;
    b = y;
  }
  return a.length === b.length && a.every((p, i) => samePart(p, b[i]!));
}

interface Candidate {
  /** An instance's own rule (`.btn.button-new-invoice`): it wins over the component's. */
  wins: boolean;
  cls: string;
  file: string;
  abs: string;
  css: string;
  rule: TopRule;
  decls: Declaration[];
}

const STRING = /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g;

/**
 * How many times `cls` is written in a string of the project's JSX / HTML sources
 * (`className="card title"`), as a whole class name. `.card` in a string is a selector that
 * points at the class (a test's `querySelector(".card")`), not another element using it. Inspa's own drafts are
 * sketches of the app's pages, not elements of the app.
 */
export function classUses(root: string, cls: string): number {
  const re = new RegExp(`(?<![.#])${tokenNamePattern(cls).source}`, "g");
  let n = 0;
  for (const f of tokenSourceFiles(root)) {
    if (!SOURCE.test(f.rel) || f.rel.startsWith("inspa/drafts/") || !f.text.includes(cls)) continue;
    for (const lit of f.text.match(STRING) ?? []) n += lit.match(re)?.length ?? 0;
    if (n > 1) break;
  }
  return n;
}

/** A media condition the scope chip sends: `(min-width: 768px)`, `(min-width: 768px) and (max-width: 1023px)`. Letters, digits, spaces, `( ) : - . ,` only. */
const MEDIA = /^[a-z0-9 ().:,-]+$/i;

export function validate(req: StyleRuleEditRequest): void {
  if (!req.changes.length) throw new StyleRuleError("invalid", "No changes to write.");
  const props = new Set<string>();
  for (const c of req.changes) {
    if (!/^[a-z][a-z-]{1,40}$/.test(c.prop)) throw new StyleRuleError("invalid", `Not a property this edit writes: ${c.prop}`);
    if (!c.value.trim() || c.value.length > 300 || /[;{}<>\n\r\\]|\/\*|!important/i.test(c.value))
      throw new StyleRuleError("invalid", `Not a value this edit writes: ${c.value}`);
    if (!c.from.trim()) throw new StyleRuleError("invalid", "Each change needs `from`, the element's current computed value.");
    if (props.has(c.prop)) throw new StyleRuleError("invalid", `Two changes to ${c.prop}.`);
    props.add(c.prop);
  }
  if (req.media !== undefined && (!req.media.trim() || req.media.length > 200 || !MEDIA.test(req.media))) {
    throw new StyleRuleError("invalid", `Not a media condition this edit writes: ${req.media}`);
  }
  if (req.themes !== undefined && (!req.themes.length || req.themes.some((t) => t !== "light" && t !== "dark"))) {
    throw new StyleRuleError("invalid", "`themes` lists `light` and / or `dark`.");
  }
}

/** Where an element's classes are declared, and how often each is used. */
export interface ClassScope {
  /** The stylesheets that hold them: the project's plain ones, or the one module. */
  sheets: Sheet[];
  /** The plain ones, when `sheets` is a module: their rules can still reach the element by its tag. */
  around: Sheet[];
  uses: (cls: string) => number;
}

const camelCase = (s: string) => s.replace(/-+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase());

/** The stylesheet module `spec` is, imported by `file`: beside it, or under an alias (`@/ui/Card.module.css`) when only one fits. */
function moduleSheet(root: string, file: string, spec: string): Sheet | undefined {
  const all = [...tokenSourceFiles(root)].filter((f) => /\.module\.css$/i.test(f.rel)).map((f) => ({ rel: f.rel, abs: f.abs, text: f.text }));
  return moduleOf(
    all.map((s) => s.rel),
    file,
    spec,
  )
    .map((rel) => all.find((s) => s.rel === rel)!)
    .at(0);
}

function moduleOf(rels: string[], file: string, spec: string): string[] {
  if (spec.startsWith(".")) {
    const rel = path.posix.normalize(path.posix.join(path.posix.dirname(file.replace(/\\/g, "/")), spec));
    return rels.filter((r) => r === rel);
  }
  const tail = spec.replace(/^[@~#][^/]*\//, "/").replace(/^(?!\/)/, "/");
  const found = rels.filter((r) => `/${r}`.endsWith(tail));
  return found.length === 1 ? found : [];
}

/** How many times a module's class is used: `styles.card` in the files that import it, and `composes: card`. */
function moduleUses(root: string, sheet: Sheet, cls: string): number {
  const names = [...new Set([cls, camelCase(cls)])].map((n) => n.replace(/[-\\^$*+?.()|[\]{}]/g, "\\$&")).join("|");
  let n = 0;
  for (const f of tokenSourceFiles(root)) {
    if (/\.css$/i.test(f.rel)) {
      if (f.rel === sheet.rel || f.text.includes(path.posix.basename(sheet.rel)))
        n += f.text.match(new RegExp(`composes:[^;}]*(?<![\\w-])(?:${names})(?![\\w-])`, "g"))?.length ?? 0;
      continue;
    }
    if (!f.text.includes(path.posix.basename(sheet.rel))) continue;
    // Imported in a way this doesn't read (`import { card } from`): it may be used there.
    const imports = moduleImports(f.text).filter((i) => moduleOf([sheet.rel], f.rel, i.path).length);
    if (!imports.length && /\{[^}]*\}\s*from\s*["'][^"']*\.module\.css/.test(f.text)) n += 2;
    for (const i of imports) {
      const re = new RegExp(`(?<![\\w$.])${i.name.replace(/\$/g, "\\$")}(?:\\.(?:${names})(?![\\w$])|\\[["'\`](?:${names})["'\`]\\])`, "g");
      n += f.text.match(re)?.length ?? 0;
    }
  }
  return n;
}

/** Where `el`'s classes live; a module's as its stylesheet spells them (`styles.cardTitle` can be `.card-title`). */
export function scopeOf(root: string, file: string, el: Pick<ClassSource, "tag" | "classes" | "module">): ClassScope & { classes: string[] } {
  const plain = plainSheets(root);
  if (!el.module) return { classes: el.classes, sheets: plain, around: [], uses: (cls) => classUses(root, cls) };
  const sheet = moduleSheet(root, file, el.module.path);
  if (!sheet) throw new StyleRuleError("no-rule", `The stylesheet <${el.tag}> gets its class from can't be found, so the agent will make this change.`);
  const inSheet = [...sheet.text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!);
  const classes = el.classes.map((c) => (inSheet.includes(c) ? c : (inSheet.find((k) => camelCase(k) === c) ?? c)));
  return { classes, sheets: [sheet], around: plain, uses: (cls) => moduleUses(root, sheet, cls) };
}

/**
 * The element's own rules: every top-level `.class { … }` rule of its static classes, in the project's plain
 * stylesheets or the module they come from, and one of several of them (`.card.card-new`). Throws the refusals that hold
 * whatever property is asked for (`not-found`, `no-class`, inline styles, `no-rule`, a nested or repeated rule). With
 * `bare`, no rule at all is an answer too: a class can have one for the dark theme only.
 */
async function ownRules(
  root: string,
  src: string,
  own: readonly string[] = [],
  bare = false,
): Promise<{ tag: string; classes: string[]; candidates: Candidate[]; lists: boolean; scope: ClassScope }> {
  const at = await readAt(root, src);
  const el = readClasses(at.code, at.file, at.line, at.column);
  const { tag } = el;
  const { classes, ...scope } = scopeOf(root, at.file, el);

  let candidates: Candidate[] = [];
  let lists = false;
  for (const f of scope.sheets) {
    if (!classes.some((c) => f.text.includes(`.${c}`))) continue;
    for (const rule of topLevelRules(f.text)) {
      const parts = /^(?:\.[\w-]+){2,}$/.test(rule.selector) ? rule.selector.slice(1).split(".") : [];
      const wins = parts.length > 1 && classes.includes(parts.at(-1)!) && parts.every((c) => classes.includes(c) || own.includes(c));
      const cls = wins ? parts.at(-1)! : classes.find((c) => rule.selector === `.${c}`);
      if (!cls) {
        if (rule.selector.split(",").some((p) => classes.some((c) => p.trim() === `.${c}`))) lists = true;
        continue;
      }
      if (rule.nested) throw new StyleRuleError("ambiguous", `The rule .${cls} in ${f.rel} nests other rules, so the agent will make this change.`);
      candidates.push({ cls, wins, file: f.rel, abs: f.abs, css: f.text, rule, decls: declarationsOf(f.text.slice(rule.bodyStart, rule.close)) });
    }
  }
  // `.card.is-wide` beside a rule for `.is-wide` alone: that one is the class's own.
  if (!own.length) candidates = candidates.filter((c) => !c.wins || !candidates.some((o) => o !== c && o.cls === c.cls && !o.wins));
  if (!candidates.length && !bare) {
    throw noRuleError(tag, classes);
  }
  const dup = candidates.find((c, i) => candidates.findIndex((o) => o.cls === c.cls) !== i);
  if (dup) throw new StyleRuleError("ambiguous", `.${dup.cls} has more than one rule, so which one to change isn't certain.`);
  return { tag, classes, candidates, lists, scope };
}

function noRuleError(tag: string, classes: string[]): StyleRuleError {
  return new StyleRuleError("no-rule", `No stylesheet rule styles <${tag}> by one of its classes alone (${classes.map((c) => `.${c}`).join(", ")}).`);
}

function sharedError(cls: string): StyleRuleError {
  return new StyleRuleError("shared", `.${cls} styles other elements too, so changing its rule would change them as well.`);
}

/**
 * Whether `editOwnRule` could write any property of the element at `src` (#1493): the checks
 * above that don't depend on the property. Resolves when it could; throws the same
 * `StyleRuleError` the edit would when no change to this element can be written directly.
 * A change can still be refused later for its own property (`mismatch`, `no-rule`).
 */
export async function checkOwnRule(root: string, src: string): Promise<void> {
  const el = await readAt(root, src);
  const inline = inlineStyleEdit(el.code, el.file, el.line, el.column, []);
  if (inline && "code" in inline) return;
  const { candidates, scope } = await ownRules(root, src);
  // Every rule it could write to styles other elements too: whichever is picked, the edit refuses.
  if (candidates.every((c) => scope.uses(c.cls) > 1)) throw sharedError(candidates[0]!.cls);
}

export interface MediaBlock {
  /** The condition as written, whitespace collapsed (`(min-width: 768px)`). */
  raw: string;
  /** The condition compared: lower case, one space after a colon, none inside the parentheses. */
  condition: string;
  bodyStart: number;
  close: number;
  /** The style rules directly inside, offsets in the whole stylesheet. */
  rules: TopRule[];
}

/** A media condition as compared: `( MIN-WIDTH:768px )` and `(min-width: 768px)` are the same. */
export function normalizeMedia(media: string): string {
  return media
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s*:\s*/g, ": ")
    .trim();
}

/** The widths a condition holds at, in px; null when it asks for anything but a width. */
function widthsOf(condition: string): { min: number; max: number } | null {
  let min = 0;
  let max = Infinity;
  for (const part of condition.split(" and ")) {
    const m = /^\((min|max)-width: (\d+(?:\.\d+)?)(px|em|rem)\)$/.exec(part);
    if (!m) return null;
    const px = Number(m[2]) * (m[3] === "px" ? 1 : 16);
    if (m[1] === "min") min = Math.max(min, px);
    else max = Math.min(max, px);
  }
  return { min, max };
}

/** Whether no window is wide enough for one and narrow enough for the other, so neither rule can override the other. */
function neverTogether(a: string, b: string): boolean {
  const x = widthsOf(a);
  const y = widthsOf(b);
  return !!x && !!y && (x.max < y.min || y.max < x.min);
}

/** Both "this wide and up", and `b` starts wider: `b` keeps its own value as long as it comes later in the file. */
function widerAndUp(a: string, b: string): boolean {
  const x = widthsOf(a);
  const y = widthsOf(b);
  return !!x && !!y && x.max === Infinity && y.max === Infinity && x.min < y.min;
}

/** The `@media` blocks at the top level of a stylesheet, with the rules directly inside them. */
export function mediaBlocks(css: string): MediaBlock[] {
  const mask = opaque(css);
  const out: MediaBlock[] = [];
  let depth = 0;
  let start = 0;
  let cur: { raw: string; bodyStart: number } | null = null;
  for (let i = 0; i < css.length; i++) {
    if (mask[i]) continue;
    const c = css[i];
    if (c === ";" && depth === 0) start = i + 1;
    else if (c === "{") {
      if (depth === 0) {
        const prelude = css
          .slice(start, i)
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\s+/g, " ")
          .trim();
        const m = /^@media\s+(.+)$/i.exec(prelude);
        cur = m ? { raw: m[1]!, bodyStart: i + 1 } : null;
      }
      depth++;
    } else if (c === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        if (cur) {
          const at = cur.bodyStart;
          const rules = topLevelRules(css.slice(at, i)).map((r) => ({ ...r, bodyStart: r.bodyStart + at, close: r.close + at }));
          out.push({ raw: cur.raw, condition: normalizeMedia(cur.raw), bodyStart: at, close: i, rules });
        }
        cur = null;
        start = i + 1;
      }
    }
  }
  return out;
}

const DARK_MEDIA = "(prefers-color-scheme: dark)";
/** A selector that means "in the dark theme": `.dark`, `html.dark`, `[data-theme=dark]`, `:root[data-theme="dark"]`. */
const DARK_PREFIX = /^(?:html|:root|body)?(?:\.dark|\[data-theme=(["']?)dark\1\])$/i;

type DarkKind = "class" | "attr" | "media";

export interface Sheet {
  rel: string;
  abs: string;
  text: string;
}

/** A pseudo-element: a rule for it styles the generated box, not the element. */
export const PSEUDO_ELEMENT = /::|:(?:before|after|first-line|first-letter)\b/i;

/** The last compound of a selector (`.card > h1.title` is `h1.title`): the element it styles. */
export const subjectOf = (selector: string) =>
  selector
    .trim()
    .split(/\s*[\s>+~]\s*/)
    .pop() ?? "";

/**
 * Another rule that sets one of `names` on the element (#867): a selector whose subject (its last
 * compound, `.card .card-title`, `.card-title.is-wide`, `.card-title:hover`) has one of its classes, or could be it by its
 * tag (`.card h1`, `.card > *`), at the top level or inside `@media`. Its own `.class` rules (top level, or a size's) are not
 * others, nor a pseudo-element's or a descendant's, nor `h1` and `*` alone, which its class rule wins over.
 * Returns that rule's selector, or null.
 */
function otherSetter(sheets: Sheet[], tag: string, classes: string[], names: string[]): string | null {
  const pats = classes.map((c) => new RegExp(`\\.${tokenNamePattern(c).source}`));
  // A component's own tag isn't known from here.
  const html = /^[a-z][a-z0-9]*$/.test(tag);
  const reaches = (part: string): boolean => {
    const last = subjectOf(part);
    if (PSEUDO_ELEMENT.test(last)) return false;
    if (pats.some((p) => p.test(last))) return true;
    if (!html || !/[.#[]/.test(part) || /[.]/.test(last)) return false;
    const type = /^[a-z][a-z0-9-]*/i.exec(last)?.[0];
    return type ? type.toLowerCase() === tag : true;
  };
  for (const s of sheets) {
    const rules = [...topLevelRules(s.text), ...mediaBlocks(s.text).flatMap((b) => b.rules)];
    for (const r of rules) {
      if (classes.some((c) => r.selector === `.${c}`)) continue;
      if (!r.selector.split(",").some(reaches)) continue;
      if (declarationsOf(s.text.slice(r.bodyStart, r.close)).some((d) => names.includes(d.prop))) return r.selector;
    }
  }
  return null;
}

/** The project's plain stylesheets (CSS modules are left out: their class names are rewritten). */
function plainSheets(root: string): Sheet[] {
  return [...tokenSourceFiles(root)]
    .filter((f) => /\.css$/i.test(f.rel) && !/\.module\.css$/i.test(f.rel))
    .map((f) => ({ rel: f.rel, abs: f.abs, text: f.text }));
}

/** How the project writes its dark theme, with the selector it uses (`.dark`, `[data-theme="dark"]`). */
function darkConventions(sheets: Sheet[]): Map<DarkKind, string> {
  const out = new Map<DarkKind, string>();
  for (const s of sheets) {
    for (const r of topLevelRules(s.text)) {
      for (const part of r.selector.split(",")) {
        const head = part.trim().split(" ")[0] ?? "";
        if (DARK_PREFIX.test(head)) {
          const kind: DarkKind = head.includes("[") ? "attr" : "class";
          if (!out.has(kind)) out.set(kind, head);
        }
      }
    }
    if (mediaBlocks(s.text).some((b) => b.condition === DARK_MEDIA) && !out.has("media")) out.set("media", DARK_MEDIA);
  }
  return out;
}

/** The one way the project writes its dark theme: a selector in front, or its `@media`. Throws when it has none, or several. */
export function darkForm(sheets: Sheet[]): { media: string } | { prefix: string } {
  const forms = darkConventions(sheets);
  if (!forms.size) {
    throw new StyleRuleError(
      "no-dark",
      `This project has no dark theme rule (.dark, [data-theme=dark] or @media (prefers-color-scheme: dark)), so there is nowhere to write a dark-only change.`,
    );
  }
  if (forms.size > 1) {
    throw new StyleRuleError(
      "ambiguous",
      `This project writes its dark theme more than one way (${[...forms.values()].join(", ")}), so the agent will make this change.`,
    );
  }
  const [kind, prefix] = [...forms][0]!;
  return kind === "media" ? { media: DARK_MEDIA } : { prefix };
}

/** A new rule's text, for every theme or (`dark`) the way the project writes its dark one, with what the result says of it. */
export function newRule(sheets: Sheet[], selector: string, decls: string[], ind: string, dark: boolean): { text: string; selector: string; media?: string } {
  const block = (sel: string, pad: string) => `${pad}${sel} {\n${decls.map((d) => `${pad}${ind}${d}`).join("\n")}\n${pad}}`;
  if (!dark) return { text: block(selector, ""), selector };
  const form = darkForm(sheets);
  if ("media" in form) return { text: `@media ${form.media} {\n${block(selector, ind)}\n}`, selector, media: form.media };
  return { text: block(`${form.prefix} ${selector}`, ""), selector: `${form.prefix} ${selector}` };
}

/** The last class of a selector made of classes alone (`.btn.btn-new`), when it is one of `classes` and the others are the element's too. */
function ownClassOf(selector: string, classes: readonly string[], own: readonly string[]): string | undefined {
  if (!/^(?:\.[\w-]+)+$/.test(selector)) return undefined;
  const parts = selector.slice(1).split(".");
  const last = parts.at(-1)!;
  return classes.includes(last) && parts.every((c) => classes.includes(c) || own.includes(c)) ? last : undefined;
}

/** The class of `classes` that has a rule for the dark theme and none for every theme, and where in its sheet that starts. */
export function darkOnlyClass(sheets: Sheet[], classes: string[], own: readonly string[] = []): { cls: string; sheet: Sheet; at: number } | null {
  const plain = (cls: string) => sheets.some((s) => topLevelRules(s.text).some((r) => ownClassOf(r.selector, [cls], [...classes, ...own])));
  const rule = scopedRules(sheets, classes, "dark", own).find((t) => !plain(t.cls));
  if (!rule) return null;
  const sheet = sheets.find((s) => s.rel === rule.file)!;
  const head = rule.media ? "@media" : rule.selector;
  const at = sheet.text.lastIndexOf(head, rule.rule!.bodyStart);
  return { cls: rule.cls, sheet, at: at < 0 ? sheet.text.length : at };
}

/** A rule a write can go into, or a new one it adds. */
interface Target {
  key: string;
  cls: string;
  file: string;
  abs: string;
  css: string;
  /** The rule's selector, as the result reports it. */
  selector: string;
  media?: string;
  /** An existing rule, changed in place. */
  rule: TopRule | null;
  decls: Declaration[];
  /** A new rule: where it goes, and its text from its declarations. */
  insertAt?: number;
  build?: (decls: string[]) => string;
}

function ruleTarget(sheet: Sheet, cls: string, rule: TopRule, selector: string, media?: string): Target {
  return {
    key: `${sheet.rel}:${rule.bodyStart}`,
    cls,
    file: sheet.rel,
    abs: sheet.abs,
    css: sheet.text,
    selector,
    ...(media ? { media } : {}),
    rule,
    decls: declarationsOf(sheet.text.slice(rule.bodyStart, rule.close)),
  };
}

function candidateTarget(c: Candidate): Target {
  return ruleTarget({ rel: c.file, abs: c.abs, text: c.css }, c.cls, c.rule, c.rule.selector);
}

/** The indentation a stylesheet's rule body uses. */
export function indentOf(css: string, rule: TopRule): string {
  return /\n([ \t]+)\S/.exec(css.slice(rule.bodyStart, rule.close))?.[1] ?? "  ";
}

/**
 * Rules for one of `classes` at the scope: inside `@media <condition>`, or the dark theme's (any form). One of several of
 * them (`.card.card-new`) counts for the last; `own` are classes the element has besides (a component's).
 */
function scopedRules(sheets: Sheet[], classes: string[], scope: { media: string } | "dark", own: readonly string[] = []): Target[] {
  const out: Target[] = [];
  for (const s of sheets) {
    if (!classes.some((c) => s.text.includes(`.${c}`))) continue;
    if (scope === "dark") {
      for (const r of topLevelRules(s.text)) {
        const parts = r.selector.split(" ");
        const cls = parts.length === 2 && DARK_PREFIX.test(parts[0]!) ? ownClassOf(parts[1]!, classes, own) : undefined;
        if (cls) out.push(ruleTarget(s, cls, r, r.selector));
      }
    }
    const condition = scope === "dark" ? DARK_MEDIA : normalizeMedia(scope.media);
    for (const b of mediaBlocks(s.text)) {
      if (b.condition !== condition) continue;
      for (const r of b.rules) {
        const cls = ownClassOf(r.selector, classes, own);
        if (cls) out.push(ruleTarget(s, cls, r, r.selector, b.raw));
      }
    }
  }
  return out;
}

/** A new rule for the class of `base` at the scope, after `base` (or at the end of a later block of the same `@media`). */
function newScopedTarget(base: Target, scope: { media: string } | { prefix: string }): Target {
  const ind = base.rule ? indentOf(base.css, base.rule) : "  ";
  const decl = (d: string[], pad: string) => d.map((x) => `${pad}${x}`).join("\n");
  // `.card.card-new` again, or its own rule would win over the new one.
  const sel = base.selector;
  const common = { cls: base.cls, file: base.file, abs: base.abs, css: base.css, rule: null, decls: [] };
  const after = base.rule!.close + 1;
  if ("prefix" in scope) {
    const selector = `${scope.prefix} ${sel}`;
    return { ...common, key: `new:${base.file}:${selector}`, selector, insertAt: after, build: (d) => `\n\n${selector} {\n${decl(d, ind)}\n}` };
  }
  const condition = normalizeMedia(scope.media);
  const later = mediaBlocks(base.css).filter((b) => b.condition === condition && b.bodyStart > after);
  const block = later[later.length - 1];
  if (block) {
    const body = base.css.slice(block.bodyStart, block.close);
    const at = block.bodyStart + body.replace(/\s*$/, "").length;
    return {
      ...common,
      key: `new:${base.file}:${at}`,
      selector: sel,
      media: block.raw,
      insertAt: at,
      build: (d) => `\n${ind}${sel} {\n${decl(d, ind + ind)}\n${ind}}`,
    };
  }
  const media = scope.media.replace(/\s+/g, " ").trim();
  return {
    ...common,
    key: `new:${base.file}:@media ${media}`,
    selector: sel,
    media,
    insertAt: after,
    build: (d) => `\n\n@media ${media} {\n${ind}${sel} {\n${decl(d, ind + ind)}\n${ind}}\n}`,
  };
}

/**
 * `tokens` and the variables a class of the project's own declares (`.dash { --ink: … }`), which are no design tokens.
 * One declared twice with different values at the top level is left out: which one the element gets isn't certain.
 */
function withLocalVars(sheets: Sheet[], tokens: TokenValues): TokenValues {
  const known = new Set(tokens.map((t) => t.name));
  const found = new Map<string, Set<string>>();
  for (const s of sheets)
    for (const r of topLevelRules(s.text))
      for (const d of declarationsOf(s.text.slice(r.bodyStart, r.close)))
        if (d.prop.startsWith("--") && !known.has(d.prop)) found.set(d.prop, (found.get(d.prop) ?? new Set()).add(d.value));
  return [...tokens, ...[...found].filter(([, v]) => v.size === 1).map(([name, v]) => ({ name, value: [...v][0]! }))];
}

/**
 * The change in the element's own `style={{ … }}`, or null when it has none and its stylesheet rule is the place. One use of
 * a component that hands its `style` on (`<Button style={{ … }}>`) gets the change where it is used, so the others stay.
 */
async function editInline(root: string, req: StyleRuleEditRequest): Promise<StyleRuleEditResult | null> {
  const el = await readAt(root, req.src);
  let at = el;
  let done: InlineStyleEdit | null = inlineStyleEdit(el.code, el.file, el.line, el.column, req.changes);
  if (!done) return null;
  if (req.media || (req.themes?.length === 1 && req.themes[0] === "dark"))
    throw new StyleRuleError("ambiguous", "A style in the page's code holds for every size and theme, so the agent will make this change.");
  const usage = req.usage?.trim();
  if (usage && usage !== req.src.trim()) {
    if (done.forwards) {
      at = await readAt(root, usage);
      done = inlineStyleEdit(at.code, at.file, at.line, at.column, req.changes, true);
      if (!done) throw new StyleRuleError("not-found", `No JSX element starts at ${usage}; the file may have changed. Reload the app and try again.`);
    } else if (req.only) throw new StyleRuleError("shared", "This part looks the same everywhere it is used, so the agent will make this change.");
  }
  if (!("code" in done)) throw new StyleRuleError(done.reason, done.message);
  const { code: after, tag, before } = done;
  if (after === at.code) throw new StyleRuleError("unchanged", "Nothing to change.");
  assertInDesignerScope(root, [at.abs]);
  await writeFileAtomic(at.abs, after, "utf8");
  return {
    files: [at.file],
    diffs: await diffsOf([{ file: at.file, before: at.code, after }]),
    tag,
    changes: req.changes.map((c, i) => ({ prop: c.prop, file: at.file, selector: `<${tag}>`, before: before[i] ?? null, after: c.value.trim() })),
  };
}

/** Write the changes into the element's own rule, or the scope's (`media`, `themes`). Throws {@link StyleRuleError}; nothing is written on a refusal. */
export async function editOwnRule(root: string, req: StyleRuleEditRequest, tokens: TokenValues, own: readonly string[] = []): Promise<StyleRuleEditResult> {
  validate(req);
  const inline = await editInline(root, req);
  if (inline) return inline;
  tokens = withLocalVars(plainSheets(root), tokens);
  const usage = req.usage?.trim();
  if (usage && usage !== req.src.trim()) {
    const done = await instanceEdit(root, req, usage, tokens);
    if (done) return done;
  }
  const darkOnly = !req.media?.trim() && req.themes?.length === 1 && req.themes[0] === "dark";
  const { tag, classes, candidates, lists, scope: from } = await ownRules(root, req.src, own, darkOnly);
  if (from.around.length) tokens = withLocalVars(from.sheets, tokens);
  const media = req.media?.trim() || undefined;
  const dark = req.themes?.includes("dark") ?? false;
  const light = !req.themes?.length || req.themes.includes("light");
  if (media && dark && !light) {
    throw new StyleRuleError("ambiguous", `A change for one size in the dark theme isn't written directly yet, so the agent will make this change.`);
  }
  const scope: { media: string } | "dark" | null = media ? { media } : dark && !light ? "dark" : null;
  const sheets = scope || dark ? from.sheets : [];
  const atScope = scope ? scopedRules(sheets, classes, scope, own) : [];
  // The rule of a class only this element has wins over its shared one.
  const joined = (t: Target) => t.selector.split(" ").at(-1)!.lastIndexOf(".") > 0;
  const alone = atScope.filter((t) => joined(t) && from.uses(t.cls) <= 1);
  const scoped = alone.length ? alone : atScope.filter((t) => !joined(t));
  if (!candidates.length && !scoped.length) throw noRuleError(tag, classes);
  const scopeName = scope === "dark" ? "the dark theme" : media ? `@media ${media}` : "";
  if (scoped.length > 1) throw new StyleRuleError("ambiguous", `<${tag}> has more than one rule for ${scopeName}, so which one to change isn't certain.`);
  const darkRules = dark && light ? scopedRules(sheets, classes, "dark", own) : [];
  // `from` is read on the frame in the theme it shows: a dark-only write checks it with the tokens' dark values,
  // a both-themes write (the frame may show either) with either theme's.
  const darkTokens = dark ? tokens.map((t) => ({ name: t.name, value: t.themes?.dark ?? t.value })) : tokens;
  const renders = ({ prop, from, fontSize, authored }: StyleRuleChange, declared: string) =>
    (light && rendersAs(prop, declared, from, tokens, fontSize)) ||
    (dark && rendersAs(prop, declared, from, darkTokens, fontSize)) ||
    (!!authored && (rendersAs(prop, declared, authored, tokens) || spelled(declared) === spelled(authored)));
  const fits = (change: StyleRuleChange, d: Declaration) => {
    if (d.prop !== "border") return renders(change, d.value);
    const part = borderPart(change.prop, d.value);
    // `border: none` has no width to compare.
    return part === undefined ? isInitial(change.prop, change.from) || newBorder : part !== null && renders(change, part);
  };
  const says = (prop: string, d: Declaration) => namesFor(prop).includes(d.prop) && saysAbout(prop, d.prop, d.value);

  // A border that isn't drawn has a colour all the same (the text's), which no rule needs to have set.
  const newBorder = req.changes.some((c) => /^border-(style|width)$/.test(c.prop) && isInitial(c.prop, c.from));
  /** The element's own rule that sets the property (or takes it), checked against the page. */
  const base = (change: StyleRuleChange): { target: Target; decl: Declaration | null } => {
    const names = namesFor(change.prop);
    const setters = candidates.flatMap((c) => c.decls.filter((d) => says(change.prop, d)).map((d) => ({ c, d })));
    if (!setters.length) {
      const single = candidates.length === 1 && !lists;
      const sizing = SIZING.test(change.prop);
      const unset = INHERITED.has(change.prop) || (!sizing && isInitial(change.prop, change.from)) || (newBorder && change.prop === "border-color");
      if (!(single && (candidates[0]!.wins || unset))) {
        const other = otherSetter(from.sheets, tag, classes, names) ?? otherSetter(from.around, tag, [], names);
        // A class with no rule in the project's stylesheets can come from a library's, which can't be read here.
        const foreign = !unset && !sizing && classes.some((c) => !candidates.some((k) => k.cls === c));
        if (other || foreign) {
          const by = other ? ` (${other})` : "";
          throw new StyleRuleError("no-rule", `.${candidates[0]!.cls} doesn't set ${change.prop}; another rule does${by}, so the agent will make this change.`);
        }
      }
      // Of several, the class only this element has.
      const own = single ? candidates[0]! : (candidates.find((c) => c.wins) ?? candidates.filter((c) => from.uses(c.cls) <= 1).at(-1) ?? candidates[0]!);
      return { target: candidateTarget(own), decl: null };
    }
    const fitting = setters.filter((s) => fits(change, s.d));
    const winning = fitting.filter((s) => s.c.wins);
    const matching = winning.length ? winning : fitting;
    if (!matching.length) {
      throw new StyleRuleError(
        "mismatch",
        `The ${change.prop} of <${tag}> on the page (${change.from}) isn't what its rule sets (${setters[0]!.d.value}); something else styles it.`,
      );
    }
    // One declaration, in a rule that sets the property once (a repeated one is a fallback pair).
    if (matching.length > 1 || setters.filter((s) => s.c === matching[0]!.c).length > 1) {
      throw new StyleRuleError("ambiguous", `More than one declaration sets ${change.prop} for <${tag}>, so which one to change isn't certain.`);
    }
    // Set in a class other elements have, with a rule of its own that wins over it: that one takes the change.
    const alone = from.uses(matching[0]!.c.cls) > 1 ? candidates.find((c) => c.wins && from.uses(c.cls) <= 1) : undefined;
    if (alone) return { target: candidateTarget(alone), decl: null };
    return { target: candidateTarget(matching[0]!.c), decl: matching[0]!.d };
  };

  /** The declaration in a scoped rule that sets the property: one, matching the page when `check`. */
  const scopedDecl = (t: Target, change: StyleRuleChange, check: boolean): Declaration | null => {
    const set = t.decls.filter((d) => says(change.prop, d));
    if (!set.length) return null;
    if (set.length > 1)
      throw new StyleRuleError("ambiguous", `More than one declaration sets ${change.prop} in ${t.selector}, so which one to change isn't certain.`);
    if (check && !fits(change, set[0]!)) {
      throw new StyleRuleError(
        "mismatch",
        `The ${change.prop} of <${tag}> on the page (${change.from}) isn't what ${t.selector} sets (${set[0]!.value}); something else styles it.`,
      );
    }
    return set[0]!;
  };

  const plan: Array<{ change: StyleRuleChange; target: Target; decl: Declaration | null }> = [];
  const targets = new Map<string, Target>();
  const use = (t: Target): Target => {
    const seen = targets.get(t.key);
    if (seen) return seen;
    targets.set(t.key, t);
    return t;
  };
  /** What the declaration says after the change: a `border` keeps its other parts. */
  const written = (d: Declaration, change: StyleRuleChange, now = d.value) =>
    d.prop === "border" ? withBorderPart(change.prop, now, change.value.trim()) : change.value.trim();
  const same = (a: string, b: string) => a.replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");

  for (const change of req.changes) {
    const names = namesFor(change.prop);
    const long = longhandsOf(change.prop);
    if (long && [...candidates.map((c) => c.decls), ...scoped.map((t) => t.decls)].some((ds) => ds.some((d) => long.test(d.prop)))) {
      throw new StyleRuleError("mismatch", `<${tag}> sets ${change.prop} side by side (${change.prop}-…), so the agent will make this change.`);
    }
    if (media) {
      // Another size's rule (or, for both themes, a dark rule) that sets the property makes the outcome depend on the cascade.
      const condition = normalizeMedia(media);
      const sets = (s: Sheet, r: TopRule) =>
        classes.some((c) => r.selector === `.${c}`) && declarationsOf(s.text.slice(r.bodyStart, r.close)).some((d) => names.includes(d.prop));
      // A new block goes right after the element's own rule, so a wider size's rule further down still wins at its size.
      const isNew = !sheets.some((s) => mediaBlocks(s.text).some((b) => b.condition === condition));
      const only = candidates.length === 1 ? candidates[0]! : null;
      const staysAbove = (s: Sheet, b: MediaBlock) =>
        isNew && !!only && s.rel === only.file && b.bodyStart > only.rule.close && widerAndUp(condition, b.condition);
      const rival = sheets.some((s) =>
        mediaBlocks(s.text).some(
          (b) => b.condition !== condition && !neverTogether(condition, b.condition) && !staysAbove(s, b) && b.rules.some((r) => sets(s, r)),
        ),
      );
      if (rival || darkRules.some((t) => t.decls.some((d) => names.includes(d.prop)))) {
        throw new StyleRuleError("ambiguous", `Another rule for a size or theme of <${tag}> sets ${change.prop}, so the agent will make this change.`);
      }
    }

    let target: Target;
    let decl: Declaration | null;
    const existing = scoped[0];
    const set = existing ? scopedDecl(existing, change, true) : null;
    if (existing && set) {
      target = existing;
      decl = set;
    } else if (existing && atScope.some((t) => t !== existing && scopedDecl(t, change, true))) {
      target = existing;
      decl = null;
    } else if (existing && !candidates.length) {
      const other = otherSetter(from.sheets, tag, classes, names) ?? otherSetter(from.around, tag, [], names);
      if (other) throw new StyleRuleError("no-rule", `${other} sets ${change.prop} for <${tag}>, so the agent will make this change.`);
      target = existing;
      decl = null;
    } else {
      const b = base(change);
      if (!scope) {
        target = b.target;
        decl = b.decl;
      } else if (existing) {
        // Same specificity as the element's own rule (`@media … { .card }`): it only wins when it comes after it.
        if (!existing.selector.includes(" ") && (existing.file !== b.target.file || existing.rule!.bodyStart < b.target.rule!.close)) {
          throw new StyleRuleError(
            "ambiguous",
            `The ${scopeName} rule for <${tag}> comes before its own rule, so a change there wouldn't show; the agent will make this change.`,
          );
        }
        target = existing;
        decl = null;
      } else if (scope === "dark") {
        target = newScopedTarget(b.target, darkForm(sheets));
        decl = null;
      } else {
        target = newScopedTarget(b.target, { media: media! });
        decl = null;
      }
      if (scope && b.decl && same(written(b.decl, change), b.decl.value)) throw new StyleRuleError("unchanged", `${change.prop} is already ${change.value}.`);
    }
    if (decl?.prop === "background" && valueParts(decl.value).length !== 1) {
      throw new StyleRuleError("mismatch", `The background of <${tag}> is more than a colour, so the agent will make this change.`);
    }
    if (decl && same(written(decl, change), decl.value)) throw new StyleRuleError("unchanged", `${change.prop} is already ${change.value}.`);
    plan.push({ change, target: use(target), decl });

    // Both themes: a dark rule that sets the property takes the new value too, or the change would show in light only.
    for (const t of darkRules) {
      const d = scopedDecl(t, change, false);
      if (d && !same(written(d, change), d.value)) plan.push({ change, target: use(t), decl: d });
    }
  }

  for (const cls of new Set(plan.map((p) => p.target.cls))) {
    if (from.uses(cls) > 1) throw sharedError(cls);
  }

  // Per file, every rule's new text as one splice, applied from the end so earlier offsets stay valid.
  const byFile = new Map<string, { abs: string; before: string; splices: Array<{ start: number; end: number; text: string }> }>();
  for (const t of targets.values()) {
    const entry = byFile.get(t.file) ?? { abs: t.abs, before: t.css, splices: [] };
    byFile.set(t.file, entry);
    const mine = plan.filter((p) => p.target === t);
    if (t.rule) {
      let body = t.css.slice(t.rule.bodyStart, t.rule.close);
      // Several changes can be parts of one declaration (`border`).
      const values = new Map<number, { end: number; text: string }>();
      for (const { decl: d, change } of mine) if (d) values.set(d.start, { end: d.end, text: written(d, change, values.get(d.start)?.text) });
      for (const [start, v] of [...values].sort((a, b) => b[0] - a[0])) body = body.slice(0, start) + v.text + body.slice(v.end);
      for (const p of mine.filter((x) => !x.decl)) body = appendDeclaration(body, p.change.prop, p.change.value.trim());
      entry.splices.push({ start: t.rule.bodyStart, end: t.rule.close, text: body });
    } else {
      entry.splices.push({ start: t.insertAt!, end: t.insertAt!, text: t.build!(mine.map((p) => `${p.change.prop}: ${p.change.value.trim()};`)) });
    }
  }
  const writes: Array<{ file: string; abs: string; before: string; after: string }> = [];
  for (const [file, entry] of byFile) {
    let css = entry.before;
    for (const s of entry.splices.sort((a, b) => b.start - a.start)) css = css.slice(0, s.start) + s.text + css.slice(s.end);
    if (css !== entry.before) writes.push({ file, abs: entry.abs, before: entry.before, after: css });
  }
  if (!writes.length) throw new StyleRuleError("unchanged", "Nothing to change.");
  assertInDesignerScope(
    root,
    writes.map((w) => w.abs),
  );
  for (const w of writes) await writeFileAtomic(w.abs, w.after, "utf8");

  const diffs = await diffsOf(writes);
  return {
    files: writes.map((w) => w.file),
    diffs,
    tag,
    changes: plan.map((p) => ({
      prop: p.decl?.prop ?? p.change.prop,
      file: p.target.file,
      selector: p.target.selector,
      before: p.decl?.value ?? null,
      after: p.decl ? written(p.decl, p.change) : p.change.value.trim(),
      ...(p.target.media ? { media: p.target.media } : {}),
    })),
  };
}

/** The History / step line: `.card-title padding: var(--space-2) → var(--space-3) (Card.css)`. */
export function styleRuleEditSummary(result: StyleRuleEditResult): string {
  return result.changes
    .map(
      (c) =>
        `${c.media ? `@media ${c.media} ` : ""}${c.selector} ${c.prop}: ${c.before === null ? "" : `${c.before} → `}${c.after} (${path.posix.basename(c.file)})`,
    )
    .join("; ");
}

// ── #995: a component instance's own style ──

/** What a component does with the `className` it is given, read from the element it renders. */
interface Forwarded {
  tag: string;
  /** Classes the component always writes (`"btn"`). */
  classes: string[];
  /** Heads of class names built from a template (`btn--` of `` `btn--${variant}` ``). */
  prefixes: string[];
}

const CLASS_NAME = /^-?[_a-zA-Z][\w-]*$/;

/**
 * The element at `line:column` gets its className from an expression that holds the `className` the component is
 * given (`["btn", className].join(" ")`, directly or through a `const`), so a class on the call site reaches it.
 * Null when it doesn't, or when a later `{...rest}` that may hold `className` would replace it.
 */
export function forwardedClassName(code: string, file: string, line: number, column: number): Forwarded | null {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) return null;
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const props = open.attributes.properties;
  const at = props.findIndex((p) => ts.isJsxAttribute(p) && /^(?:className|class)$/.test(p.name.getText(sf)));
  if (at < 0) return null;
  const attr = props[at] as ts.JsxAttribute;
  const init = attr.initializer;
  let expr: ts.Node | undefined = init && ts.isJsxExpression(init) ? init.expression : init;
  const fn = enclosingFunction(open);
  if (expr && ts.isIdentifier(expr) && fn) expr = localConst(fn, expr.text) ?? expr;
  if (!expr) return null;
  let forwards = false;
  const classes: string[] = [];
  const prefixes: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === "className" && !(ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n)) forwards = true;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) classes.push(...n.text.split(/\s+/).filter((c) => CLASS_NAME.test(c)));
    if (ts.isTemplateExpression(n)) {
      const words = n.head.text.split(/\s+/);
      const last = words.pop() ?? "";
      classes.push(...words.filter((c) => CLASS_NAME.test(c)));
      if (last && CLASS_NAME.test(`${last}x`)) prefixes.push(last);
    }
    ts.forEachChild(n, visit);
  };
  visit(expr);
  if (!forwards) return null;
  // `<button className={classes} {...rest} />`: a `className` left in `rest` would win over the forwarded one.
  const spreadAfter = props.slice(at + 1).some((p) => ts.isJsxSpreadAttribute(p));
  if (spreadAfter && !(fn && destructuresClassName(fn))) return null;
  return { tag: open.tagName.getText(sf), classes: [...new Set(classes)], prefixes: [...new Set(prefixes)] };
}

function enclosingFunction(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) || ts.isArrowFunction(p) || ts.isFunctionExpression(p)) return p;
  }
  return undefined;
}

/** The initializer of `const <name> = …` in the function's body. */
function localConst(fn: ts.FunctionLikeDeclaration, name: string): ts.Expression | undefined {
  let found: ts.Expression | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) found = n.initializer;
    else if (n === fn || !ts.isFunctionLike(n)) ts.forEachChild(n, visit);
  };
  if (fn.body) visit(fn.body);
  return found;
}

/** `function Button({ className, ...rest })`: `className` is taken out of the props, so a spread of the rest can't hold it. */
function destructuresClassName(fn: ts.FunctionLikeDeclaration): boolean {
  const first = fn.parameters[0]?.name;
  return !!first && ts.isObjectBindingPattern(first) && first.elements.some((e) => (e.propertyName ?? e.name).getText() === "className");
}

/** The call site: a component's JSX element (`<Button>`), its className (static classes, `dynamic`, or none), and where a new attribute goes. */
function callSite(
  code: string,
  file: string,
  line: number,
  column: number,
): { name: string; className: "none" | "static" | "dynamic"; insertAt: number; text: string } {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el)
    throw new StyleRuleError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const name = open.tagName.getText(sf);
  let className: "none" | "static" | "dynamic" = "none";
  for (const p of open.attributes.properties) {
    if (ts.isJsxSpreadAttribute(p)) {
      throw new StyleRuleError("no-class", `<${name}> here takes spread props, which may set its className, so the agent will make this change.`);
    }
    const n = p.name.getText(sf);
    if (n === "style") throw new StyleRuleError("mismatch", `<${name}> has inline styles here, which win over a stylesheet rule.`);
    if (n === "className" || n === "class") {
      const init = p.initializer;
      const expr = init && ts.isJsxExpression(init) ? init.expression : init;
      className = expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) ? "static" : "dynamic";
      if (className === "dynamic" && /\.module\.css["']/.test(code)) {
        try {
          if (readClasses(code, file, line, column).module) className = "static";
        } catch {
          /* worked out in the code */
        }
      }
    }
  }
  const tagEnd = (open.typeArguments ?? open.tagName).end;
  const text = ts.isJsxElement(el) ? el.children.map((c) => (ts.isJsxText(c) ? c.text : "\u0000")).join("") : "";
  return { name, className, insertAt: tagEnd, text: text.includes("\u0000") ? "" : text.trim() };
}

function kebab(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A rule whose subject has one of the component's classes (`.btn`, `.btn--primary`, `.btn:hover`) and sets one of `names`. */
function componentSetter(sheets: Sheet[], f: Forwarded, names: string[]): string | null {
  const pats = [
    ...f.classes.map((c) => new RegExp(`\\.${tokenNamePattern(c).source}`)),
    ...f.prefixes.map((p) => new RegExp(`\\.${p.replace(/[-\\^$*+?.()|[\]{}]/g, "\\$&")}[\\w-]*`)),
  ];
  if (!pats.length) return null;
  for (const s of sheets) {
    const rules = [...topLevelRules(s.text), ...mediaBlocks(s.text).flatMap((b) => b.rules)];
    for (const r of rules) {
      const hit = r.selector.split(",").some((part) => {
        const last = subjectOf(part);
        return !PSEUDO_ELEMENT.test(last) && pats.some((p) => p.test(last));
      });
      if (hit && declarationsOf(s.text.slice(r.bodyStart, r.close)).some((d) => names.includes(d.prop))) return r.selector;
    }
  }
  return null;
}

/** The plain stylesheet `file` imports (`import "./InvoicesPage.css"`), when it imports exactly one. */
export function importedSheet(code: string, file: string, sheets: Sheet[]): Sheet | undefined {
  const dir = path.posix.dirname(file.replace(/\\/g, "/"));
  const found = [...code.matchAll(/^\s*import\s+(?:[^'"\n]*?\s+from\s+)?["'](\.{1,2}\/[^"'\n]+\.css)["']/gm)]
    .map((m) => path.posix.normalize(path.posix.join(dir, m[1]!)))
    .map((rel) => sheets.find((s) => s.rel.replace(/\\/g, "/") === rel))
    .filter((s): s is Sheet => !!s);
  return found.length === 1 ? found[0] : undefined;
}

export async function diffsOf(writes: ReadonlyArray<{ file: string; before: string; after: string }>): Promise<FileDiff[]> {
  const diffs: FileDiff[] = [];
  const dir = await mkdtemp(join(tmpdir(), "inspa-style-diff-"));
  try {
    for (const w of writes) {
      try {
        diffs.push(await buildFileDiff(dir, w.file, Buffer.from(w.before), Buffer.from(w.after)));
      } catch {
        diffs.push({ file: w.file, status: "modified", diff: "", added: 0, removed: 0 });
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return diffs;
}

export async function readAt(root: string, src: string): Promise<{ file: string; abs: string; line: number; column: number; code: string }> {
  let loc;
  try {
    loc = resolveSource(root, src);
  } catch (e) {
    throw new StyleRuleError("invalid", (e as Error).message);
  }
  try {
    return { file: loc.file, abs: loc.abs, line: loc.line, column: loc.column ?? 1, code: await readResolved(loc) };
  } catch {
    throw new StyleRuleError("not-found", `Can't read ${loc.file}; reload the app and try again.`);
  }
}

/**
 * #995 (OV-7, IN-4 "This one"): an edit on a component instance whose element gets its className at run time from
 * the `className` the component forwards (`Button`). Returns null when `src`'s className is static (the usual path
 * writes it). Otherwise, for this instance only:
 *
 * - the call site already has a plain `className="…"`: that class's own rule takes the change (the usual path, at `usage`);
 * - it has none: it gets one (`<Button className="button-new-invoice">`), and a new rule for it goes at the end of the
 *   stylesheet the call site's file imports, else the component's own.
 *
 * The new rule has the specificity of the component's, so it is only written for a property no rule of the component
 * sets (a size on a Hug button, a padding still at 0); otherwise the order of the two would decide (`no-rule`).
 * Never the component's shared rule: that would change every instance.
 */
async function instanceEdit(root: string, req: StyleRuleEditRequest, usage: string, tokens: TokenValues): Promise<StyleRuleEditResult | null> {
  const el = await readAt(root, req.src);
  let refusal: StyleRuleError;
  try {
    const { tag } = readClasses(el.code, el.file, el.line, el.column);
    if (!req.only) return null;
    throw new StyleRuleError("shared", `<${tag}> has the same class everywhere it is used, so the agent will make this change.`);
  } catch (e) {
    if (!(e instanceof StyleRuleError) || e.reason !== "no-class") throw e;
    refusal = e;
  }
  const fwd = forwardedClassName(el.code, el.file, el.line, el.column);
  if (!fwd) throw refusal;
  const site = await readAt(root, usage);
  const call = callSite(site.code, site.file, site.line, site.column);
  const dark = !!req.themes?.includes("dark");
  const sheets = plainSheets(root);
  // Its class has a rule for the dark theme only: a change for the light one adds the other.
  let kept: ReturnType<typeof darkOnlyClass> = null;
  if (call.className === "static") {
    const { classes } = readClasses(site.code, site.file, site.line, site.column);
    if (!dark && !req.media) kept = darkOnlyClass(sheets, classes, fwd.classes);
    if (!kept || classUses(root, kept.cls) > 1) return editOwnRule(root, { ...req, src: usage, usage: undefined }, tokens, req.only ? fwd.classes : []);
  }
  if (call.className === "dynamic")
    throw new StyleRuleError("no-class", `The className of <${call.name}> here isn't a plain string, so its rule can't be found for certain.`);
  if (req.media || (dark && req.themes!.length > 1)) {
    throw new StyleRuleError(
      "ambiguous",
      `A change to one <${call.name}> for one size or theme isn't written directly yet, so the agent will make this change.`,
    );
  }

  // `.btn.button-new-invoice` wins over any rule with one class, wherever the two sheets load.
  const over = req.only ? fwd.classes[0] : undefined;
  for (const change of req.changes) {
    const names = namesFor(change.prop);
    const setter = componentSetter(sheets, fwd, names);
    if (setter && over && (setter.match(/\.[\w-]+/g)?.length ?? 0) < 2 && !/#/.test(setter)) continue;
    if (setter) {
      throw new StyleRuleError(
        "no-rule",
        `${setter} sets ${change.prop} for every <${call.name}>; a rule for this one alone would depend on stylesheet order, so the agent will make this change.`,
      );
    }
    if (!SIZING.test(change.prop) && !INHERITED.has(change.prop) && !isInitial(change.prop, change.from)) {
      throw new StyleRuleError(
        "no-rule",
        `Another rule sets the ${change.prop} of <${call.name}>, and it can't be found from here, so the agent will make this change.`,
      );
    }
  }

  const own = (s: Sheet) => topLevelRules(s.text).some((r) => fwd.classes.some((c) => r.selector === `.${c}`));
  const sheet = kept?.sheet ?? importedSheet(site.code, site.file, sheets) ?? sheets.find(own);
  if (!sheet) {
    throw new StyleRuleError("no-rule", `No stylesheet holds the rules of <${call.name}>, so there is nowhere certain to add one for this instance.`);
  }

  // A readable class that nothing uses yet: the component and what the instance says (`button-new-invoice`).
  const words = kebab(call.text).split("-").filter(Boolean).slice(0, 3).join("-");
  const stem = [kebab(call.name), words || kebab(path.posix.basename(site.file).replace(/\.[^.]+$/, ""))].filter(Boolean).join("-") || "instance";
  const taken = (c: string) => classUses(root, c) > 0 || sheets.some((s) => new RegExp(`\\.${tokenNamePattern(c).source}`).test(s.text));
  let cls = kept?.cls ?? stem;
  for (let i = 2; !kept && taken(cls); i++) cls = `${stem}-${i}`;

  const firstRule = topLevelRules(sheet.text)[0];
  const ind = firstRule ? indentOf(sheet.text, firstRule) : "  ";
  const decls = req.changes.map((c) => `${c.prop}: ${c.value.trim()};`);
  const { text, ...rule } = newRule(sheets, `${over ? `.${over}` : ""}.${cls}`, decls, ind, dark);
  const trimmed = sheet.text.replace(/\s*$/, "");
  const cssAfter = kept ? `${sheet.text.slice(0, kept.at)}${text}\n\n${sheet.text.slice(kept.at)}` : `${trimmed}${trimmed ? "\n\n" : ""}${text}\n`;
  const jsxAfter = `${site.code.slice(0, call.insertAt)} className="${cls}"${site.code.slice(call.insertAt)}`;

  const writes = [
    ...(kept ? [] : [{ file: site.file, abs: site.abs, before: site.code, after: jsxAfter }]),
    { file: sheet.rel, abs: sheet.abs, before: sheet.text, after: cssAfter },
  ];
  assertInDesignerScope(
    root,
    writes.map((w) => w.abs),
  );
  for (const w of writes) await writeFileAtomic(w.abs, w.after, "utf8");
  const diffs = await diffsOf(writes);
  return {
    files: writes.map((w) => w.file),
    diffs,
    tag: call.name,
    changes: req.changes.map((c) => ({ prop: c.prop, file: sheet.rel, ...rule, before: null, after: c.value.trim() })),
  };
}

/** Parse the API body (untrusted JSON). Throws `invalid`. */
export function parseStyleRuleEdit(raw: unknown): StyleRuleEditRequest {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o.src !== "string" || !o.src) throw new StyleRuleError("invalid", "`src` is required.");
  if (!Array.isArray(o.changes) || !o.changes.length || o.changes.length > 20) throw new StyleRuleError("invalid", "`changes` must be a non-empty array.");
  const changes = o.changes.map((c) => {
    const x = (c ?? {}) as Record<string, unknown>;
    if (typeof x.prop !== "string" || typeof x.value !== "string" || typeof x.from !== "string") {
      throw new StyleRuleError("invalid", "Each change needs `prop`, `value` and `from` strings.");
    }
    return {
      prop: x.prop,
      value: x.value,
      from: x.from,
      ...(typeof x.token === "string" ? { token: x.token } : {}),
      ...(typeof x.fontSize === "string" ? { fontSize: x.fontSize } : {}),
      ...(typeof x.authored === "string" && x.authored.trim() ? { authored: x.authored } : {}),
    };
  });
  const req: StyleRuleEditRequest = { src: o.src, changes };
  if (o.media !== undefined && o.media !== null) {
    if (typeof o.media !== "string") throw new StyleRuleError("invalid", "`media` must be a string.");
    req.media = o.media;
  }
  if (o.themes !== undefined && o.themes !== null) {
    if (!Array.isArray(o.themes) || o.themes.some((t) => typeof t !== "string")) throw new StyleRuleError("invalid", "`themes` must be an array of strings.");
    req.themes = o.themes as Array<"light" | "dark">;
  }
  if (o.usage !== undefined && o.usage !== null) {
    if (typeof o.usage !== "string" || !o.usage.trim()) throw new StyleRuleError("invalid", "`usage` must be a source location.");
    req.usage = o.usage;
    if (o.only === true) req.only = true;
  }
  validate(req);
  return req;
}
