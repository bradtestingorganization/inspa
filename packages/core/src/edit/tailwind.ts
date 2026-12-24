/**
 * Tailwind class edits (#732), no agent: write the Inspector's changes into the `className`
 * of the selected JSX element as Tailwind utilities.
 *
 *   rewriteTailwindClassName(code, "src/Card.tsx", 12, 5, [{ prop: "padding", value: "24px" }], theme)
 *     → { code: <new file text>, before: "p-4 rounded", after: "p-6 rounded", … }
 *
 * The class list may be:
 * - a string literal: `className="p-4 flex"`, `className={"p-4"}`, ``className={`p-4`}``;
 * - a `cn(…)` / `clsx(…)` / `cx(…)` / `classNames(…)` / `twMerge(…)` / `twJoin(…)` call: every
 *   string-literal argument loses the utilities a change replaces, and the new utilities go
 *   in the last one (later classes win in `twMerge`). Conditional parts (`on && "…"`) are
 *   left as they are;
 * - missing on a plain DOM element (`<div>`): a `className="…"` is added.
 *
 * Anything else (a template with `${…}`, a variable, a component without a className)
 * refuses with `expression` / `no-classname`, and the UI hands the change to the agent.
 * Only the literal's text changes; its quotes and the rest of the file stay byte for byte.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts = require("typescript");
import { appBreakpoints } from "../app-viewports.js";
import { rewriteClassList, type ClassChange } from "../tailwind/classes.js";
import type { TailwindTheme } from "../tailwind/theme.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { forwardedClassName } from "./style-rule.js";
import { inlineStyleEdit, setInline } from "./inline-style.js";
import { findJsxElement } from "./text.js";
import { type ResolvedSource, commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type TailwindEditRefusal = "not-found" | "expression" | "no-classname" | "unsupported" | "unchanged" | "invalid" | "not-tailwind";

export class TailwindEditError extends Error {
  readonly reason: TailwindEditRefusal;
  constructor(reason: TailwindEditRefusal, message: string) {
    super(message);
    this.name = "TailwindEditError";
    this.reason = reason;
  }
}

/** Class-merging helpers whose string arguments are class lists. */
const CLASS_FNS = /^(cn|clsx|cx|classnames|classNames|twMerge|twJoin|cva)$/;

export interface ClassNameRewrite {
  code: string;
  tag: string;
  /** The class list before and after (for a `cn()` call, its string arguments joined). */
  before: string;
  after: string;
  added: string[];
  removed: string[];
  offSystem: string[];
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

type Lit = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;
const isLit = (n: ts.Node): n is Lit => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

/** The literal re-written with the same quote; `"` gets JSON escaping, `'` and `` ` `` the minimal one. */
function quoteLike(code: string, lit: Lit, sf: ts.SourceFile, text: string, inJsxAttr: boolean): string {
  const q = code[lit.getStart(sf)]!;
  if (inJsxAttr) return `${q}${text}${q}`; // JSX attribute strings have no escapes; class lists have no quotes
  if (q === "`") return `\`${text.replace(/[`\\]/g, "\\$&").replace(/\$\{/g, "\\${")}\``;
  if (q === "'") return `'${text.replace(/['\\]/g, "\\$&")}'`;
  return JSON.stringify(text);
}

/** Where an element's class list is written: nowhere yet (a DOM tag takes a new `className`), one literal, the literals of a `cn()` call, or a place in one that has none. */
type ClassTarget =
  | { kind: "missing"; tag: string; at: number }
  | { kind: "literal"; tag: string; lit: Lit; inJsxAttr: boolean }
  | { kind: "call"; tag: string; lits: Lit[] }
  | { kind: "add"; tag: string; before: string; after: string; from: number; to: number };

/**
 * `cn(buttonVariants({ variant, size, className }))` has no string to edit: where one goes, after what the component sets
 * itself and before the `className` each use passes, which still wins. Only in a call that settles two classes of one kind.
 */
function placeInCall(sf: ts.SourceFile, code: string, call: ts.CallExpression): { before: string; after: string; from: number; to: number } | null {
  if (!/^(?:cn|twMerge)$/.test(call.expression.getText(sf)) || !call.arguments.length) return null;
  const own = call.arguments.findIndex((a) => ts.isIdentifier(a) && /^(?:className|class)$/.test(a.text));
  if (own >= 0) {
    const at = call.arguments[own]!.getStart(sf);
    return { before: "", after: ", ", from: at, to: at };
  }
  const last = call.arguments.at(-1)!;
  const options = ts.isCallExpression(last) && last.arguments.length === 1 ? last.arguments[0]! : null;
  if (options && ts.isObjectLiteralExpression(options)) {
    const props = options.properties;
    const pass = props.at(-1);
    if (pass && ts.isShorthandPropertyAssignment(pass) && pass.name.text === "className") {
      const from = props.length > 1 ? props.at(-2)!.end : pass.getStart(sf);
      const rest = code.slice(options.properties.end, last.end);
      return { before: `${rest}, `, after: `, className`, from, to: last.end };
    }
  }
  return !ts.isCallExpression(last) || /\bclassName\b/.test(call.getText(sf)) ? null : { before: ", ", after: "", from: last.end, to: last.end };
}

/**
 * The class list of the JSX element starting at `file:line:column` (1-based), as something this
 * edit can rewrite. Throws `not-found`, `no-classname` or `expression`: the refusals that hold
 * whatever the change is.
 */
function classTarget(sf: ts.SourceFile, code: string, file: string, line: number, column: number, takesClass = false): ClassTarget {
  const el = findJsxElement(sf, line, column);
  if (!el)
    throw new TailwindEditError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = open.tagName.getText(sf);
  let attr: ts.JsxAttribute | undefined;
  for (const p of open.attributes.properties) if (ts.isJsxAttribute(p) && (p.name.getText(sf) === "className" || p.name.getText(sf) === "class")) attr = p;
  if (!attr) {
    if (!/^[a-z]/.test(tag) && !takesClass) {
      throw new TailwindEditError(
        "no-classname",
        `<${tag}> has no className here; whether it takes one is up to the component, so the agent will make this change.`,
      );
    }
    return { kind: "missing", tag, at: open.typeArguments ? code.indexOf(">", open.typeArguments.end) + 1 : open.tagName.end };
  }
  const init = attr.initializer;
  const expr = init && ts.isJsxExpression(init) ? init.expression : init;
  if (expr && isLit(expr)) return { kind: "literal", tag, lit: expr, inJsxAttr: ts.isStringLiteral(expr) && expr.parent === attr };
  if (expr && ts.isCallExpression(expr) && CLASS_FNS.test(expr.expression.getText(sf))) {
    const lits = expr.arguments.filter(isLit);
    if (!lits.length) {
      const add = placeInCall(sf, code, expr);
      if (add) return { kind: "add", tag, ...add };
      throw new TailwindEditError(
        "expression",
        `The className of <${tag}> is built by \`${expr.expression.getText(sf)}(…)\` without a plain string to edit, so the agent will make this change.`,
      );
    }
    return { kind: "call", tag, lits };
  }
  const shown = expr ? expr.getText(sf) : "";
  throw new TailwindEditError(
    "expression",
    `The className of <${tag}> isn't a plain string (\`${shown.length > 60 ? shown.slice(0, 57) + "…" : shown}\`), so the agent will make this change.`,
  );
}

/**
 * Whether a Tailwind class edit could be written for the element at `file:line:column` (#1493).
 * Returns when it could; throws the `TailwindEditError` every edit of this element would
 * (`not-found`, `no-classname`, `expression`). One change can still be refused (`unsupported`).
 */
export function checkTailwindTarget(code: string, file: string, line: number, column: number): void {
  classTarget(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file)), code, file, line, column);
}

/**
 * Rewrite the class list of the JSX element starting at `file:line:column` (1-based).
 * Throws {@link TailwindEditError}.
 */
export function rewriteTailwindClassName(
  code: string,
  file: string,
  line: number,
  column: number,
  changes: readonly ClassChange[],
  theme: TailwindTheme,
  takesClass = false,
  width?: number,
  inside?: string,
): ClassNameRewrite {
  if (!changes.length) throw new TailwindEditError("invalid", "No changes to write.");
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const target = classTarget(sf, code, file, line, column, takesClass);
  const { tag } = target;

  const run = (classes: string) => {
    const r = rewriteClassList(classes, changes, theme, width, inside);
    if (!r.ok) throw new TailwindEditError("unsupported", r.error);
    return r;
  };

  if (target.kind === "missing") {
    const r = run("");
    if (!r.added.length) throw new TailwindEditError("unchanged", "Nothing to change.");
    return {
      code: code.slice(0, target.at) + ` className="${r.classes}"` + code.slice(target.at),
      tag,
      before: "",
      after: r.classes,
      added: r.added,
      removed: r.removed,
      offSystem: r.offSystem,
    };
  }
  if (target.kind === "literal") {
    const expr = target.lit;
    const r = run(expr.text);
    if (r.classes === expr.text) throw new TailwindEditError("unchanged", "The element already has those classes.");
    const next = quoteLike(code, expr, sf, r.classes, target.inJsxAttr);
    return {
      code: code.slice(0, expr.getStart(sf)) + next + code.slice(expr.end),
      tag,
      before: expr.text,
      after: r.classes,
      added: r.added,
      removed: r.removed,
      offSystem: r.offSystem,
    };
  }
  if (target.kind === "add") {
    const r = run("");
    if (!r.added.length) throw new TailwindEditError("unchanged", "Nothing to change.");
    const q = code.includes("className='") ? "'" : '"';
    return {
      code: `${code.slice(0, target.from)}${target.before}${q}${r.classes}${q}${target.after}${code.slice(target.to)}`,
      tag,
      before: "",
      after: r.classes,
      added: r.added,
      removed: r.removed,
      offSystem: r.offSystem,
    };
  }
  const { lits } = target;
  const before = lits.map((l) => l.text).join(" ");
  const r = run(before);
  // Remove replaced utilities from every literal; add the new ones to the last literal.
  const gone = new Set(r.removed);
  const edits = lits.map((l, i) => {
    const kept = l.text.split(/\s+/).filter((c) => c && !gone.has(c));
    if (i === lits.length - 1) kept.push(...r.added.filter((a) => !kept.includes(a)));
    return { lit: l, text: kept.join(" ") };
  });
  let out = code;
  for (const { lit, text } of [...edits].reverse()) {
    if (text === lit.text) continue;
    out = out.slice(0, lit.getStart(sf)) + quoteLike(code, lit, sf, text, false) + out.slice(lit.end);
  }
  if (out === code) throw new TailwindEditError("unchanged", "The element already has those classes.");
  return {
    code: out,
    tag,
    before,
    after: edits
      .map((e) => e.text)
      .filter(Boolean)
      .join(" "),
    added: r.added,
    removed: r.removed,
    offSystem: r.offSystem,
  };
}

export interface TailwindEditItem {
  /** The element to edit, `file:line:col` (its JSX start). */
  src: string;
  /** `src` is a call site (`<Button>`): the element inside the component, which must pass its `className` on. */
  definition?: string;
  /** How wide the page is shown: a change goes to the size's class in effect there (`md:px-6`). */
  width?: number;
  changes: ClassChange[];
}

export interface TailwindEditResult {
  files: string[];
  diffs: FileDiff[];
  items: Array<{ src: string; file: string; tag: string; before: string; after: string; added: string[]; removed: string[]; offSystem: string[] }>;
}

/**
 * Write every item's changes, all or nothing: any refusal throws before a file is written.
 * Several items in one file are applied bottom-up so earlier locations stay valid.
 */
export async function editTailwindClasses(root: string, items: readonly TailwindEditItem[], theme: TailwindTheme): Promise<TailwindEditResult> {
  if (!items.length) throw new TailwindEditError("invalid", "No elements to edit.");
  if (items.some((i) => i.width)) {
    const own = appBreakpoints(root).filter((b) => b.name && /^tailwind-/.test(b.source));
    if (own.length) theme = { ...theme, screens: Object.fromEntries(own.map((b) => [b.name!, b.width])) };
  }
  const byFile = new Map<string, Array<{ item: TailwindEditItem; line: number; column: number }>>();
  /** Per file: the text every edit of it is made on, and the one it is written back over. */
  const sources = new Map<string, ResolvedSource>();
  for (const item of items) {
    let loc;
    try {
      loc = resolveSource(root, item.src);
    } catch (e) {
      throw new TailwindEditError("invalid", (e as Error).message);
    }
    const list = byFile.get(loc.file) ?? [];
    list.push({ item, line: loc.line, column: loc.column ?? 1 });
    byFile.set(loc.file, list);
    if (!sources.has(loc.file)) sources.set(loc.file, loc);
  }
  const writes: Array<{ abs: string; file: string; before: string; after: string; source: ResolvedSource }> = [];
  const out: TailwindEditResult["items"] = [];
  for (const [file, list] of byFile) {
    const source = sources.get(file)!;
    const abs = source.abs;
    const before = await readResolved(source);
    let code = before;
    list.sort((a, b) => b.line - a.line || b.column - a.column);
    for (const { item, line, column } of list) {
      const inside = item.definition ? await passesClassOn(root, item.definition) : undefined;
      if (inside === null) throw new TailwindEditError("no-classname", "This component doesn't pass a className on, so the agent will make this change.");
      // An inline style beats any class: what it sets is changed there. A hover's class can't win over it either way.
      const plain = item.changes.filter((c) => !c.state);
      const own = setInline(
        code,
        file,
        line,
        column,
        plain.map((c) => c.prop),
      );
      const inline = plain.filter((c) => own.includes(c.prop));
      const classes = item.changes.filter((c) => !inline.includes(c));
      const done: TailwindEditResult["items"][number] = { src: item.src, file, tag: "", before: "", after: "", added: [], removed: [], offSystem: [] };
      if (inline.length) {
        const r = inlineStyleEdit(code, file, line, column, inline)!;
        if ("reason" in r && (r.reason !== "unchanged" || !classes.length))
          throw new TailwindEditError(r.reason === "unchanged" ? "unchanged" : "expression", r.message);
        done.tag = r.tag;
        if ("code" in r) {
          code = r.code;
          done.added = inline.map((c) => `${c.prop}: ${c.value}`);
        }
      }
      if (classes.length) {
        const r = rewriteTailwindClassName(code, file, line, column, classes, theme, !!item.definition, item.width, inside);
        code = r.code;
        Object.assign(done, { tag: r.tag, before: r.before, after: r.after, added: [...done.added, ...r.added], removed: r.removed, offSystem: r.offSystem });
      }
      out.unshift(done);
    }
    writes.push({ abs, file, before, after: code, source });
  }
  const diffs: FileDiff[] = [];
  for (const w of writes) commitSource(w.source, w.after, true);
  const dir = await mkdtemp(join(tmpdir(), "inspa-tw-diff-"));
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
  return { files: writes.map((w) => w.file), diffs, items: out };
}

/** The component's file, when the element at `definition` takes a className; else null. */
async function passesClassOn(root: string, definition: string): Promise<string | null> {
  try {
    const at = resolveSource(root, definition);
    const code = await readResolved(at);
    return forwardedClassName(code, at.file, at.line, at.column ?? 1) !== null ? code : null;
  } catch {
    return null; // can't tell: the agent makes the change
  }
}

/** The History / step line: `<div> p-4 → p-6, bg-blue-600 (Tailwind)`. */
export function tailwindEditSummary(result: TailwindEditResult): string {
  const parts = result.items.map((i) => {
    const what = [...(i.removed.length ? [`${i.removed.join(" ")} →`] : []), i.added.join(" ") || "(removed)"].join(" ");
    const off = i.offSystem.length ? ` (off-system: ${i.offSystem.join(" ")})` : "";
    return `<${i.tag}> ${what}${off}`;
  });
  return `${parts.join("; ")} (Tailwind classes)`;
}

/** Parse the API body's `items` (untrusted JSON). Throws `invalid`. */
export function parseTailwindItems(v: unknown): TailwindEditItem[] {
  if (!Array.isArray(v) || !v.length || v.length > 50) throw new TailwindEditError("invalid", "`items` must be a non-empty array.");
  return v.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.src !== "string" || !o.src) throw new TailwindEditError("invalid", "Each item needs a `src`.");
    if (!Array.isArray(o.changes) || !o.changes.length) throw new TailwindEditError("invalid", "Each item needs `changes`.");
    const changes = o.changes.map((c) => {
      const x = (c ?? {}) as Record<string, unknown>;
      if (typeof x.prop !== "string" || typeof x.value !== "string") throw new TailwindEditError("invalid", "Each change needs `prop` and `value` strings.");
      return {
        prop: x.prop,
        value: x.value,
        ...(typeof x.token === "string" ? { token: x.token } : {}),
        ...(typeof x.from === "string" ? { from: x.from } : {}),
        ...(typeof x.state === "string" ? { state: x.state } : {}),
      };
    });
    if (o.definition !== undefined && typeof o.definition !== "string") throw new TailwindEditError("invalid", "`definition` must be a source location.");
    const width = typeof o.width === "number" && o.width > 0 ? { width: o.width } : {};
    return { src: o.src, ...(o.definition ? { definition: o.definition } : {}), ...width, changes };
  });
}
