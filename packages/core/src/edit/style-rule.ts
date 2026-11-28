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
 * Only the declaration's value changes (or one line is added); the rest of the file stays byte
 * for byte.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts from "typescript";
import { writeFileAtomic } from "../atomic-write.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { tokenNamePattern, tokenSourceFiles } from "../token-refs.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { parseColour } from "./selection-colours.js";
import { findJsxElement } from "./text.js";
import { readResolved, resolveSource } from "../source-resolve.js";

export type StyleRuleRefusal = "invalid" | "not-found" | "no-class" | "no-rule" | "ambiguous" | "shared" | "mismatch" | "unchanged";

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
}

export interface StyleRuleEditRequest {
  /** The element, `file:line:col` (its JSX start). */
  src: string;
  changes: StyleRuleChange[];
}

export interface StyleRuleEditResult {
  files: string[];
  diffs: FileDiff[];
  tag: string;
  /** One per change: the rule it went into, and the declaration's value before (null: added) and after. */
  changes: Array<{ prop: string; file: string; selector: string; before: string | null; after: string }>;
}

type TokenValues = ReadonlyArray<{ name: string; value: string }>;

/** Class-merging helpers whose string arguments are class lists (as the Tailwind edits read them). */
const CLASS_FNS = /^(cn|clsx|cx|classnames|classNames|twMerge|twJoin)$/;

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html|mdx)$/i;

/** Properties that inherit: an element's rule often doesn't set them, and adding them there is how they are set. */
const INHERITED = new Set(["color", "font-size", "font-weight", "font-family", "line-height", "letter-spacing", "text-align"]);

/** A computed value that means "nothing sets this property". */
function isInitial(prop: string, value: string): boolean {
  const v = value.trim().toLowerCase();
  if (prop === "background-color") return v === "transparent" || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(v);
  if (prop === "gap") return v === "normal" || v === "0px" || v === "normal normal";
  if (prop === "box-shadow") return v === "none";
  return v === "0px" || v === "0";
}

/** Longhands that, next to their shorthand in one rule, make the result depend on their order. */
function longhandsOf(prop: string): RegExp | null {
  if (prop === "padding" || prop === "margin") return new RegExp(`^${prop}-(?:top|right|bottom|left|inline|block)`);
  if (prop === "gap") return /^(?:row|column)-gap$/;
  if (prop === "border-radius") return /^border-(?:top|bottom|start|end)-(?:left|right|start|end)-radius$/;
  return null;
}

/** The property names that set `prop` in a rule: itself, and `background` for a background colour. */
function namesFor(prop: string): string[] {
  return prop === "background-color" ? ["background-color", "background"] : [prop];
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/** The classes the JSX element at `line:column` always has, from a static `className`. Throws `not-found` / `no-class` / `mismatch`. */
export function staticClasses(code: string, file: string, line: number, column: number): { tag: string; classes: string[] } {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) throw new StyleRuleError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = open.tagName.getText(sf);
  let attr: ts.JsxAttribute | undefined;
  for (const p of open.attributes.properties) {
    if (!ts.isJsxAttribute(p)) continue;
    const name = p.name.getText(sf);
    if (name === "style") throw new StyleRuleError("mismatch", `<${tag}> has inline styles, which win over its stylesheet rule.`);
    if (name === "className" || name === "class") attr = p;
  }
  if (!attr) throw new StyleRuleError("no-class", `<${tag}> has no className, so there is no rule of its own to change.`);
  const init = attr.initializer;
  const expr = init && ts.isJsxExpression(init) ? init.expression : init;
  const isLit = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
  let text: string | null = null;
  if (expr && isLit(expr)) text = expr.text;
  else if (expr && ts.isCallExpression(expr) && CLASS_FNS.test(expr.expression.getText(sf))) text = expr.arguments.filter(isLit).map((l) => l.text).join(" ");
  const classes = [...new Set((text ?? "").split(/\s+/).filter(Boolean))];
  if (text === null || !classes.length) throw new StyleRuleError("no-class", `The className of <${tag}> isn't a plain string, so its rule can't be found for certain.`);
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
        const selector = css.slice(start, i).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim();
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
      const prop = body.slice(declStart, colon).replace(/\/\*[\s\S]*?\*\//g, "").trim().toLowerCase();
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
  return body.includes("\n") || !head.trim() ? `${head}${sep}\n${indent}${prop}: ${value};\n` : `${head}${sep} ${prop}: ${value}; `;
}

/** Split a CSS value on top-level whitespace: `var(--a) 16px` → [`var(--a)`, `16px`]. */
function valueParts(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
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

/**
 * Does the declared value (as written in the rule) render as `computed` (what the browser
 * reported)? Tokens are resolved, lengths and colours compared by value, box shorthands by side.
 */
export function rendersAs(prop: string, declared: string, computed: string, tokens: TokenValues): boolean {
  if (/!important/i.test(declared)) return false;
  const resolved = resolveVars(declared, tokens);
  if (resolved === null) return false;
  let a = valueParts(resolved);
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
 * points at the class (a test's `querySelector(".card")`), not another element using it.
 */
function classUses(root: string, cls: string): number {
  const re = new RegExp(`(?<![.#])${tokenNamePattern(cls).source}`, "g");
  let n = 0;
  for (const f of tokenSourceFiles(root)) {
    if (!SOURCE.test(f.rel) || !f.text.includes(cls)) continue;
    for (const lit of f.text.match(STRING) ?? []) n += lit.match(re)?.length ?? 0;
    if (n > 1) break;
  }
  return n;
}

function validate(req: StyleRuleEditRequest): void {
  if (!req.changes.length) throw new StyleRuleError("invalid", "No changes to write.");
  const props = new Set<string>();
  for (const c of req.changes) {
    if (!/^[a-z][a-z-]{1,40}$/.test(c.prop)) throw new StyleRuleError("invalid", `Not a property this edit writes: ${c.prop}`);
    if (!c.value.trim() || c.value.length > 300 || /[;{}<>\n\r\\]|\/\*|!important/i.test(c.value)) throw new StyleRuleError("invalid", `Not a value this edit writes: ${c.value}`);
    if (!c.from.trim()) throw new StyleRuleError("invalid", "Each change needs `from`, the element's current computed value.");
    if (props.has(c.prop)) throw new StyleRuleError("invalid", `Two changes to ${c.prop}.`);
    props.add(c.prop);
  }
}

/** Write the changes into the element's own rule. Throws {@link StyleRuleError}; nothing is written on a refusal. */
/**
 * The element's own rules: every top-level `.class { … }` rule of its static classes, in the
 * project's plain stylesheets. Throws the refusals that hold whatever property is asked for
 * (`not-found`, `no-class`, inline styles, `no-rule`, a nested or repeated rule).
 */
async function ownRules(root: string, src: string): Promise<{ tag: string; classes: string[]; candidates: Candidate[]; lists: boolean }> {
  let loc;
  try {
    loc = resolveSource(root, src);
  } catch (e) {
    throw new StyleRuleError("invalid", (e as Error).message);
  }
  let code: string;
  try {
    code = await readResolved(loc);
  } catch {
    throw new StyleRuleError("not-found", `Can't read ${loc.file}; reload the app and try again.`);
  }
  const { tag, classes } = staticClasses(code, loc.file, loc.line, loc.column ?? 1);

  const candidates: Candidate[] = [];
  let lists = false;
  for (const f of tokenSourceFiles(root)) {
    if (!/\.css$/i.test(f.rel) || /\.module\.css$/i.test(f.rel)) continue;
    if (!classes.some((c) => f.text.includes(`.${c}`))) continue;
    for (const rule of topLevelRules(f.text)) {
      const cls = classes.find((c) => rule.selector === `.${c}`);
      if (!cls) {
        if (rule.selector.split(",").some((p) => classes.some((c) => p.trim() === `.${c}`))) lists = true;
        continue;
      }
      if (rule.nested) throw new StyleRuleError("ambiguous", `The rule .${cls} in ${f.rel} nests other rules, so the agent will make this change.`);
      candidates.push({ cls, file: f.rel, abs: f.abs, css: f.text, rule, decls: declarationsOf(f.text.slice(rule.bodyStart, rule.close)) });
    }
  }
  if (!candidates.length) {
    throw new StyleRuleError("no-rule", `No stylesheet rule styles <${tag}> by one of its classes alone (${classes.map((c) => `.${c}`).join(", ")}).`);
  }
  const dup = candidates.find((c, i) => candidates.findIndex((o) => o.cls === c.cls) !== i);
  if (dup) throw new StyleRuleError("ambiguous", `.${dup.cls} has more than one rule, so which one to change isn't certain.`);
  return { tag, classes, candidates, lists };
}

function sharedError(cls: string): StyleRuleError {
  return new StyleRuleError("shared", `.${cls} styles other elements too, so changing its rule would change them as well.`);
}

/**
 * Whether `editStyleRule` could write any property of the element at `src` (#1493): the checks
 * above that don't depend on the property. Resolves when it could; throws the same
 * `StyleRuleError` the edit would when no change to this element can be written directly.
 * A change can still be refused later for its own property (`mismatch`, `no-rule`).
 */
export async function checkStyleRuleTarget(root: string, src: string): Promise<void> {
  const { candidates } = await ownRules(root, src);
  // Every rule it could write to styles other elements too: whichever is picked, the edit refuses.
  if (candidates.every((c) => classUses(root, c.cls) > 1)) throw sharedError(candidates[0]!.cls);
}

export async function editStyleRule(root: string, req: StyleRuleEditRequest, tokens: TokenValues): Promise<StyleRuleEditResult> {
  validate(req);
  const { tag, candidates, lists } = await ownRules(root, req.src);

  const plan: Array<{ change: StyleRuleChange; target: Candidate; decl: Declaration | null }> = [];
  for (const change of req.changes) {
    const names = namesFor(change.prop);
    const long = longhandsOf(change.prop);
    if (long && candidates.some((c) => c.decls.some((d) => long.test(d.prop)))) {
      throw new StyleRuleError("mismatch", `<${tag}> sets ${change.prop} side by side (${change.prop}-…), so the agent will make this change.`);
    }
    const setters = candidates.flatMap((c) => c.decls.filter((d) => names.includes(d.prop)).map((d) => ({ c, d })));
    if (!setters.length) {
      if (candidates.length > 1 || lists) throw new StyleRuleError("ambiguous", `None of the rules of <${tag}> sets ${change.prop}, and it has several: which one should isn't certain.`);
      if (!INHERITED.has(change.prop) && !isInitial(change.prop, change.from)) {
        throw new StyleRuleError("no-rule", `.${candidates[0]!.cls} doesn't set ${change.prop}; another rule does, so the agent will make this change.`);
      }
      plan.push({ change, target: candidates[0]!, decl: null });
      continue;
    }
    const matching = setters.filter((s) => rendersAs(change.prop, s.d.value, change.from, tokens));
    if (!matching.length) {
      throw new StyleRuleError("mismatch", `The ${change.prop} of <${tag}> on the page (${change.from}) isn't what its rule sets (${setters[0]!.d.value}); something else styles it.`);
    }
    // One declaration, in a rule that sets the property once (a repeated one is a fallback pair).
    if (matching.length > 1 || setters.filter((s) => s.c === matching[0]!.c).length > 1) {
      throw new StyleRuleError("ambiguous", `More than one declaration sets ${change.prop} for <${tag}>, so which one to change isn't certain.`);
    }
    const hit = matching[0]!;
    if (hit.d.prop === "background" && valueParts(hit.d.value).length !== 1) {
      throw new StyleRuleError("mismatch", `The background of <${tag}> is more than a colour, so the agent will make this change.`);
    }
    if (hit.d.value.replace(/\s+/g, " ") === change.value.trim().replace(/\s+/g, " ")) throw new StyleRuleError("unchanged", `${change.prop} is already ${change.value}.`);
    plan.push({ change, target: hit.c, decl: hit.d });
  }

  for (const cls of new Set(plan.map((p) => p.target.cls))) {
    if (classUses(root, cls) > 1) throw sharedError(cls);
  }

  // Per file, rules bottom-up and values right to left, so earlier offsets stay valid.
  const byFile = new Map<string, { abs: string; before: string; items: typeof plan }>();
  for (const p of plan) {
    const entry = byFile.get(p.target.file) ?? { abs: p.target.abs, before: p.target.css, items: [] };
    entry.items.push(p);
    byFile.set(p.target.file, entry);
  }
  const writes: Array<{ file: string; abs: string; before: string; after: string }> = [];
  for (const [file, entry] of byFile) {
    let css = entry.before;
    const rules = [...new Set(entry.items.map((p) => p.target))].sort((a, b) => b.rule.bodyStart - a.rule.bodyStart);
    for (const c of rules) {
      let body = css.slice(c.rule.bodyStart, c.rule.close);
      const mine = entry.items.filter((p) => p.target === c);
      for (const p of mine.filter((x) => x.decl).sort((a, b) => b.decl!.start - a.decl!.start)) {
        body = body.slice(0, p.decl!.start) + p.change.value.trim() + body.slice(p.decl!.end);
      }
      for (const p of mine.filter((x) => !x.decl)) body = appendDeclaration(body, p.change.prop, p.change.value.trim());
      css = css.slice(0, c.rule.bodyStart) + body + css.slice(c.rule.close);
    }
    if (css !== entry.before) writes.push({ file, abs: entry.abs, before: entry.before, after: css });
  }
  if (!writes.length) throw new StyleRuleError("unchanged", "Nothing to change.");
  assertInDesignerScope(root, writes.map((w) => w.abs));
  for (const w of writes) await writeFileAtomic(w.abs, w.after, "utf8");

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
  return {
    files: writes.map((w) => w.file),
    diffs,
    tag,
    changes: plan.map((p) => ({
      prop: p.decl?.prop ?? p.change.prop,
      file: p.target.file,
      selector: `.${p.target.cls}`,
      before: p.decl?.value ?? null,
      after: p.change.value.trim(),
    })),
  };
}

/** The History / step line: `.card-title padding: var(--space-2) → var(--space-3) (Card.css)`. */
export function styleRuleEditSummary(result: StyleRuleEditResult): string {
  return result.changes
    .map((c) => `${c.selector} ${c.prop}: ${c.before === null ? "" : `${c.before} → `}${c.after} (${path.posix.basename(c.file)})`)
    .join("; ");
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
    return { prop: x.prop, value: x.value, from: x.from, ...(typeof x.token === "string" ? { token: x.token } : {}) };
  });
  const req = { src: o.src, changes };
  validate(req);
  return req;
}
