/**
 * Motion in source (MO-2, #1533), no agent: read and write a JSX element's transition and its
 * interaction states (hover, press, keyboard focus) in the styling system it already uses.
 *
 *   readMotion(root, "src/Sidebar.tsx:53:9")
 *     → { transition: [{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }],
 *         states: { hover: [{ prop: "background", value: "var(--color-surface-muted)" }] },
 *         source: "src/layout/Sidebar.css:58", system: "css", writable: true }
 *   editMotion(root, { src, patch: { transition: [...], states: { hover: [...] } } })
 *
 * Systems, tried in this order:
 * - a JS animation library (`<motion.div>`, `whileHover`, `animate`, a file that imports gsap):
 *   read what can be read, never written (`library`, with a plain why);
 * - an inline `style={{ transition: "…" }}`: the transition is read and written there; states
 *   can't live in an inline style, so a state change is refused;
 * - plain CSS or a CSS module: the element's own `.class { transition }` rule and its
 *   `.class:hover`, `.class:active`, `.class:focus-visible` rules (a missing state rule is added
 *   right after the element's rule);
 * - Tailwind: `transition-*`, `duration-*`, `ease-*`, `delay-*` and `hover:` / `active:` /
 *   `focus-visible:` utilities in a string-literal `className`.
 *
 * A write that doesn't change what the source says (the same transition, written differently)
 * leaves the file byte for byte, so a round trip never churns.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts from "typescript";
import { writeFileAtomic } from "../atomic-write.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource, type ResolvedSource } from "../source-resolve.js";
import { rewriteClassList } from "../tailwind/classes.js";
import { detectTailwind, themeFrom } from "../tailwind/theme.js";
import { tokenSourceFiles } from "../token-refs.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { appendDeclaration, declarationsOf, topLevelRules, type TopRule } from "./style-rule.js";
import { findJsxElement } from "./text.js";

export interface MotionTransition {
  /** A CSS property (`background-color`, `all`); for Tailwind also `colors` and `default` (plain `transition`). */
  property: string;
  durationMs: number;
  /** A CSS easing (`ease-out`, `cubic-bezier(…)`, `linear(…)`, `var(--ease-out)`), or a POL-Motion spring (`spring.pick`). */
  easing: string;
  delayMs: number;
}

export type MotionState = "hover" | "active" | "focusVisible";
export const MOTION_STATES: readonly MotionState[] = ["hover", "active", "focusVisible"];

export interface StyleDecl {
  prop: string;
  value: string;
}

export type MotionSystem = "css" | "css-module" | "tailwind" | "inline" | "library" | "none";

export interface MotionRead {
  transition: MotionTransition[];
  states: Partial<Record<MotionState, StyleDecl[]>>;
  /** Where the motion is written, `file:line`. */
  source: string;
  system: MotionSystem;
  writable: boolean;
  /** Why it can't be written, in plain words. */
  why?: string;
}

export interface MotionPatch {
  /** The whole transition list; `[]` removes it. Left out: unchanged. */
  transition?: MotionTransition[];
  /** Declarations to set in each state (a value of `""` removes that declaration). */
  states?: Partial<Record<MotionState, StyleDecl[]>>;
}

export interface MotionEditRequest {
  src: string;
  patch: MotionPatch;
}

export interface MotionEditResult {
  files: string[];
  diffs: FileDiff[];
  system: MotionSystem;
  tag: string;
  /** What the element's motion reads as after the write. */
  after: MotionRead;
}

export type MotionRefusal = "invalid" | "not-found" | "library" | "no-rule" | "ambiguous" | "unsupported" | "unchanged";

export class MotionError extends Error {
  readonly reason: MotionRefusal;
  constructor(reason: MotionRefusal, message: string) {
    super(message);
    this.name = "MotionError";
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------------------------
// Easing and the `transition` shorthand

/** POL-Motion's springs (motion tokens card): stiffness and damping, mass 1. */
export const MOTION_SPRINGS: Readonly<Record<string, { stiffness: number; damping: number }>> = {
  "spring.camera": { stiffness: 260, damping: 32 },
  "spring.cursor": { stiffness: 500, damping: 40 },
  "spring.pick": { stiffness: 320, damping: 30 },
};

/** A spring's settle time and its `linear()` approximation (17 samples, so CSS can play it). */
export function springEasing(name: string): { easing: string; durationMs: number } | null {
  const s = MOTION_SPRINGS[name];
  if (!s) return null;
  const dt = 1 / 1000;
  let x = 0;
  let v = 0;
  const xs: number[] = [0];
  for (let i = 1; i <= 4000; i++) {
    const a = -s.stiffness * (x - 1) - s.damping * v;
    v += a * dt;
    x += v * dt;
    xs.push(x);
    if (i > 50 && Math.abs(x - 1) < 0.001 && Math.abs(v) < 0.01) break;
  }
  const end = xs.length - 1;
  const n = 16;
  const pts: string[] = [];
  for (let k = 0; k <= n; k++) {
    const val = k === n ? 1 : xs[Math.round((k / n) * end)]!;
    pts.push(String(Math.round(val * 1000) / 1000));
  }
  return { easing: `linear(${pts.join(", ")})`, durationMs: end };
}

const NAMED_EASING = /^(?:ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/;
/** An easing function whose arguments are numbers, percentages, keywords or a custom property: nothing that can close a string or a class. */
const EASING_FN = /^(?:cubic-bezier|linear|steps|var)\([\w\s.,%-]*\)$/;

function isEasing(part: string): boolean {
  return NAMED_EASING.test(part) || EASING_FN.test(part);
}

/** `200ms` / `0.2s` → milliseconds; NaN when not a time. */
function timeMs(part: string): number {
  const m = /^(-?\d*\.?\d+)(ms|s)$/i.exec(part);
  if (!m) return NaN;
  return m[2]!.toLowerCase() === "s" ? Math.round(Number(m[1]) * 1000) : Number(m[1]);
}

/** Split on `sep` outside parentheses. */
function splitTop(value: string, sep: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && sep.test(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** The CSS `transition` shorthand as a list. `none` (or nothing) is `[]`. */
export function parseTransition(value: string): MotionTransition[] {
  const v = value.trim();
  if (!v || v === "none") return [];
  return splitTop(v, /,/).map((item) => {
    let property = "all";
    let durationMs = 0;
    let delayMs = 0;
    let easing = "ease";
    let times = 0;
    for (const part of splitTop(item, /\s/)) {
      const t = timeMs(part);
      if (!Number.isNaN(t)) {
        if (times++ === 0) durationMs = t;
        else delayMs = t;
      } else if (isEasing(part)) easing = part;
      else property = part;
    }
    return { property, durationMs, easing, delayMs };
  });
}

/** The list as a `transition` value: `background-color 200ms ease-out`, delays only when set. */
export function formatTransition(list: readonly MotionTransition[]): string {
  if (!list.length) return "none";
  return list
    .map((t) => {
      const easing = springEasing(t.easing)?.easing ?? t.easing;
      return `${t.property} ${t.durationMs}ms ${easing}${t.delayMs ? ` ${t.delayMs}ms` : ""}`;
    })
    .join(", ");
}

function sameTransitions(a: readonly MotionTransition[], b: readonly MotionTransition[]): boolean {
  const norm = (t: MotionTransition) => [t.property, t.durationMs, (springEasing(t.easing)?.easing ?? t.easing).replace(/\s+/g, ""), t.delayMs].join("|");
  return a.length === b.length && a.every((t, i) => norm(t) === norm(b[i]!));
}

// ---------------------------------------------------------------------------------------------
// Validation

const PROP = /^-{0,2}[a-z][a-z0-9-]{0,60}$/;
const BAD_VALUE = /[;{}<>\n\r\\"'`[\]]|\/\*|!important/i;

export function validateMotionPatch(patch: MotionPatch): void {
  if (!patch.transition && !patch.states) throw new MotionError("invalid", "Nothing to change: send `transition` or `states`.");
  for (const t of patch.transition ?? []) {
    if (t.property !== "all" && !PROP.test(t.property)) throw new MotionError("invalid", `Not a property to transition: ${t.property}`);
    for (const n of [t.durationMs, t.delayMs]) {
      if (!Number.isFinite(n) || n < 0 || n > 60_000) throw new MotionError("invalid", `Not a time this edit writes: ${n}`);
    }
    if (!MOTION_SPRINGS[t.easing] && (!isEasing(t.easing.trim()) || BAD_VALUE.test(t.easing) || t.easing.length > 300)) {
      throw new MotionError("invalid", `Not an easing this edit writes: ${t.easing}`);
    }
  }
  for (const [state, decls] of Object.entries(patch.states ?? {})) {
    if (!MOTION_STATES.includes(state as MotionState)) throw new MotionError("invalid", `Not a state this edit writes: ${state}`);
    for (const d of decls ?? []) {
      if (!PROP.test(d.prop)) throw new MotionError("invalid", `Not a property this edit writes: ${d.prop}`);
      if (d.value.length > 300 || BAD_VALUE.test(d.value)) throw new MotionError("invalid", `Not a value this edit writes: ${d.value}`);
    }
  }
}

/** The POST body's `patch`; throws `invalid`. */
export function parseMotionPatch(raw: unknown): MotionPatch {
  if (!raw || typeof raw !== "object") throw new MotionError("invalid", "`patch` must be an object.");
  const r = raw as Record<string, unknown>;
  const patch: MotionPatch = {};
  if (r.transition !== undefined) {
    if (!Array.isArray(r.transition) || r.transition.length > 12) throw new MotionError("invalid", "`transition` must be a list.");
    patch.transition = r.transition.map((t) => {
      const o = (t ?? {}) as Record<string, unknown>;
      return {
        property: typeof o.property === "string" ? o.property.trim() : "all",
        durationMs: Number(o.durationMs ?? 0),
        easing: typeof o.easing === "string" ? o.easing.trim() : "ease",
        delayMs: Number(o.delayMs ?? 0),
      };
    });
  }
  if (r.states !== undefined) {
    if (!r.states || typeof r.states !== "object") throw new MotionError("invalid", "`states` must be an object.");
    patch.states = {};
    for (const [k, v] of Object.entries(r.states as Record<string, unknown>)) {
      if (!Array.isArray(v) || v.length > 40) throw new MotionError("invalid", `\`states.${k}\` must be a list.`);
      patch.states[k as MotionState] = v.map((d) => {
        const o = (d ?? {}) as Record<string, unknown>;
        return { prop: String(o.prop ?? "").trim(), value: String(o.value ?? "").trim() };
      });
    }
  }
  validateMotionPatch(patch);
  return patch;
}

// ---------------------------------------------------------------------------------------------
// Plain CSS and CSS modules

const STATE_PSEUDO: Record<MotionState, string> = { hover: ":hover", active: ":active", focusVisible: ":focus-visible" };

function lineOf(text: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function ruleFor(rules: TopRule[], selector: string): TopRule | undefined {
  return rules.find((r) => r.selector === selector);
}

/** The motion of `.cls` in one stylesheet. */
export function readCssMotion(css: string, cls: string): { transition: MotionTransition[]; states: MotionRead["states"]; line: number } | null {
  const rules = topLevelRules(css);
  const base = ruleFor(rules, `.${cls}`);
  if (!base) return null;
  const decls = declarationsOf(css.slice(base.bodyStart, base.close));
  const tr = [...decls].reverse().find((d) => d.prop === "transition");
  const states: MotionRead["states"] = {};
  for (const s of MOTION_STATES) {
    const r = ruleFor(rules, `.${cls}${STATE_PSEUDO[s]}`);
    if (r) states[s] = declarationsOf(css.slice(r.bodyStart, r.close)).map((d) => ({ prop: d.prop, value: d.value }));
  }
  return { transition: tr ? parseTransition(tr.value) : [], states, line: lineOf(css, base.bodyStart) };
}

/** `body` with `prop` set to `value` (replaced in place, added when missing, removed for `null`). */
function setDecl(body: string, prop: string, value: string | null): string {
  const decls = declarationsOf(body).filter((d) => d.prop === prop);
  const last = decls[decls.length - 1];
  if (value === null) {
    if (!last) return body;
    let end = last.end;
    if (body[end] === ";") end++;
    const lineStart = body.lastIndexOf("\n", last.start) + 1;
    const nl = body.indexOf("\n", end);
    const lineEnd = nl < 0 ? body.length : nl;
    const declStart = body.lastIndexOf(prop, last.start);
    // The declaration alone on its line: drop the line. Else just `prop: value;`.
    if (!body.slice(lineStart, declStart).trim() && !body.slice(end, lineEnd).trim()) {
      return body.slice(0, lineStart) + body.slice(nl < 0 ? lineEnd : lineEnd + 1);
    }
    return body.slice(0, declStart) + body.slice(end).replace(/^ /, "");
  }
  if (last) return last.value === value ? body : body.slice(0, last.start) + value + body.slice(last.end);
  return appendDeclaration(body, prop, value);
}

/** `css` with the patch written into `.cls` and its state rules. Unchanged parts stay byte for byte. */
export function writeCssMotion(css: string, cls: string, patch: MotionPatch): string {
  let out = css;
  const base = () => {
    const r = ruleFor(topLevelRules(out), `.${cls}`);
    if (!r) throw new MotionError("no-rule", `No .${cls} rule to write the transition into.`);
    return r;
  };
  if (patch.transition) {
    const r = base();
    const body = out.slice(r.bodyStart, r.close);
    const cur = [...declarationsOf(body)].reverse().find((d) => d.prop === "transition");
    const same = cur ? sameTransitions(parseTransition(cur.value), patch.transition) : !patch.transition.length;
    if (!same) {
      const next = setDecl(body, "transition", patch.transition.length ? formatTransition(patch.transition) : null);
      out = out.slice(0, r.bodyStart) + next + out.slice(r.close);
    }
  }
  for (const s of MOTION_STATES) {
    const decls = patch.states?.[s];
    if (!decls?.length) continue;
    const selector = `.${cls}${STATE_PSEUDO[s]}`;
    let r = ruleFor(topLevelRules(out), selector);
    if (!r) {
      const set = decls.filter((d) => d.value);
      if (!set.length) continue;
      const b = base();
      const indent = /\n([ \t]+)\S/.exec(out.slice(b.bodyStart, b.close))?.[1] ?? "  ";
      const block = `\n\n${selector} {\n${set.map((d) => `${indent}${d.prop}: ${d.value};`).join("\n")}\n}`;
      out = out.slice(0, b.close + 1) + block + out.slice(b.close + 1);
      continue;
    }
    let body = out.slice(r.bodyStart, r.close);
    for (const d of decls) body = setDecl(body, d.prop, d.value || null);
    r = ruleFor(topLevelRules(out), selector)!;
    out = out.slice(0, r.bodyStart) + body + out.slice(r.close);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tailwind

const TW_PROPERTY: Record<string, string> = {
  transition: "default",
  "transition-all": "all",
  "transition-colors": "colors",
  "transition-opacity": "opacity",
  "transition-shadow": "box-shadow",
  "transition-transform": "transform",
  "transition-none": "none",
};
const TW_EASE: Record<string, string> = { "ease-linear": "linear", "ease-in": "ease-in", "ease-out": "ease-out", "ease-in-out": "ease-in-out" };
const TW_STATE: Record<string, MotionState> = { "hover:": "hover", "active:": "active", "focus-visible:": "focusVisible" };

function isMotionUtility(cls: string): boolean {
  return cls in TW_PROPERTY || /^(?:duration|delay)-(?:\d+|\[[^\]]+\])$/.test(cls) || /^ease-(?:linear|in|out|in-out|\[[^\]]+\])$/.test(cls);
}

function bracket(v: string): string {
  return v.replace(/_/g, " ");
}

/** The motion a Tailwind class list says. */
export function readTailwindMotion(classes: string): { transition: MotionTransition[]; states: MotionRead["states"] } {
  let property: string | null = null;
  let durationMs = 150;
  let easing = "cubic-bezier(0.4, 0, 0.2, 1)";
  let delayMs = 0;
  const states: MotionRead["states"] = {};
  for (const cls of classes.split(/\s+/).filter(Boolean)) {
    const variant = Object.keys(TW_STATE).find((v) => cls.startsWith(v) && !cls.slice(v.length).includes(":"));
    if (variant) {
      const s = TW_STATE[variant]!;
      (states[s] ??= []).push({ prop: "class", value: cls.slice(variant.length) });
      continue;
    }
    if (cls.includes(":")) continue;
    if (cls in TW_PROPERTY) property = TW_PROPERTY[cls]!;
    let m: RegExpExecArray | null;
    if ((m = /^duration-(\d+)$/.exec(cls))) durationMs = Number(m[1]);
    else if ((m = /^duration-\[([^\]]+)\]$/.exec(cls))) durationMs = timeMs(m[1]!) || durationMs;
    else if ((m = /^delay-(\d+)$/.exec(cls))) delayMs = Number(m[1]);
    else if ((m = /^delay-\[([^\]]+)\]$/.exec(cls))) delayMs = timeMs(m[1]!) || delayMs;
    else if (cls in TW_EASE) easing = TW_EASE[cls]!;
    else if ((m = /^ease-\[([^\]]+)\]$/.exec(cls))) easing = bracket(m[1]!);
  }
  const transition = property && property !== "none" ? [{ property, durationMs, easing, delayMs }] : [];
  return { transition, states };
}

/** The Tailwind utilities for one transition. */
export function tailwindTransitionClasses(t: MotionTransition): string[] {
  const prop = Object.entries(TW_PROPERTY).find(([, v]) => v === t.property)?.[0];
  if (!prop) throw new MotionError("unsupported", `Tailwind has no transition utility for ${t.property}; use all, colors, opacity, box-shadow or transform.`);
  const out = [prop, `duration-${t.durationMs}`];
  const named = Object.entries(TW_EASE).find(([, v]) => v === t.easing)?.[0];
  const easing = springEasing(t.easing)?.easing ?? t.easing;
  if (named) out.push(named);
  else if (easing !== "cubic-bezier(0.4, 0, 0.2, 1)") out.push(`ease-[${easing.replace(/\s+/g, "")}]`);
  if (t.delayMs) out.push(`delay-${t.delayMs}`);
  return out;
}

/** `classes` with the patch's transition written as utilities (in place of the old ones). */
export function writeTailwindTransition(classes: string, list: readonly MotionTransition[]): string {
  if (list.length > 1) throw new MotionError("unsupported", "Tailwind writes one transition per element; this one would need several.");
  const cur = readTailwindMotion(classes).transition;
  if (sameTransitions(cur, list)) return classes;
  const parts = classes.split(/(\s+)/);
  const next = list.length ? tailwindTransitionClasses(list[0]!) : [];
  let inserted = false;
  const out: string[] = [];
  for (const p of parts) {
    if (p.trim() && isMotionUtility(p)) {
      if (!inserted) {
        out.push(next.join(" "));
        inserted = true;
      } else if (out.length && !out[out.length - 1]!.trim()) out.pop();
      continue;
    }
    out.push(p);
  }
  let text = out.join("").replace(/\s{2,}/g, " ");
  if (!inserted && next.length) text = `${text.trimEnd()} ${next.join(" ")}`.trim();
  return text.trim() === text ? text : text.trim();
}

// ---------------------------------------------------------------------------------------------
// The element

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const LIBRARY_PROPS = new Set(["whileHover", "whileTap", "whileFocus", "whileInView", "animate", "initial", "exit", "variants", "layout"]);
const CLASS_FNS = /^(cn|clsx|cx|classnames|classNames|twMerge|twJoin)$/;

type Located = {
  loc: ResolvedSource;
  code: string;
  sf: ts.SourceFile;
  tag: string;
  open: ts.JsxOpeningElement | ts.JsxSelfClosingElement;
  attrs: Map<string, ts.JsxAttribute>;
};

async function locate(root: string, src: string): Promise<Located> {
  let loc: ResolvedSource;
  try {
    loc = resolveSource(root, src);
  } catch (e) {
    throw new MotionError("invalid", (e as Error).message);
  }
  const code = await readResolved(loc);
  const sf = ts.createSourceFile(loc.file, code, ts.ScriptTarget.Latest, true, scriptKind(loc.file));
  const el = findJsxElement(sf, loc.line, loc.column ?? 1);
  if (!el) throw new MotionError("not-found", `No JSX element starts at ${src}; the file may have changed. Reload the app and try again.`);
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const attrs = new Map<string, ts.JsxAttribute>();
  for (const p of open.attributes.properties) if (ts.isJsxAttribute(p)) attrs.set(p.name.getText(sf), p);
  return { loc, code, sf, tag: open.tagName.getText(sf), open, attrs };
}

function exprOf(attr: ts.JsxAttribute | undefined): ts.Expression | undefined {
  const init = attr?.initializer;
  if (!init) return undefined;
  return ts.isJsxExpression(init) ? init.expression : init;
}

const isLit = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function propName(p: ts.ObjectLiteralElementLike, sf: ts.SourceFile): string | null {
  if (!ts.isPropertyAssignment(p)) return null;
  const n = p.name;
  return ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : n.getText(sf);
}

/** A JS animation library drives the element: which one, and what of its motion can be read. */
function libraryMotion(el: Located): { name: string; transition: MotionTransition[] } | null {
  const fromFramer = /^(?:motion|m)\.[a-z]/.test(el.tag) || [...el.attrs.keys()].some((k) => LIBRARY_PROPS.has(k));
  const imports = el.sf.statements.filter(ts.isImportDeclaration).map((d) => (ts.isStringLiteral(d.moduleSpecifier) ? d.moduleSpecifier.text : ""));
  const framer = imports.some((m) => m === "framer-motion" || m === "motion/react" || m.startsWith("motion/"));
  if (fromFramer && (framer || /^(?:motion|m)\./.test(el.tag))) {
    const transition: MotionTransition[] = [];
    const t = exprOf(el.attrs.get("transition"));
    if (t && ts.isObjectLiteralExpression(t)) {
      let durationMs = 0;
      let delayMs = 0;
      let easing = "ease";
      for (const p of t.properties) {
        const name = propName(p, el.sf);
        if (!name || !ts.isPropertyAssignment(p)) continue;
        const v = p.initializer;
        if (name === "duration" && ts.isNumericLiteral(v)) durationMs = Math.round(Number(v.text) * 1000);
        if (name === "delay" && ts.isNumericLiteral(v)) delayMs = Math.round(Number(v.text) * 1000);
        if (name === "ease" && isLit(v)) easing = v.text.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
        if (name === "type" && isLit(v) && v.text === "spring") easing = "spring";
      }
      transition.push({ property: "all", durationMs, easing, delayMs });
    }
    return { name: "Framer Motion", transition };
  }
  if (imports.some((m) => m === "gsap" || m.startsWith("gsap/") || m === "@gsap/react")) return { name: "GSAP", transition: [] };
  return null;
}

function inlineStyle(el: Located): ts.ObjectLiteralExpression | null {
  const e = exprOf(el.attrs.get("style"));
  return e && ts.isObjectLiteralExpression(e) ? e : null;
}

function inlineTransition(el: Located, obj: ts.ObjectLiteralExpression): { node: ts.Expression | null; value: string } {
  for (const p of obj.properties) {
    if (propName(p, el.sf) === "transition" && ts.isPropertyAssignment(p)) {
      return { node: p.initializer, value: isLit(p.initializer) ? p.initializer.text : "" };
    }
  }
  return { node: null, value: "" };
}

interface ClassInfo {
  /** The string literal holding the class list (the last one of a `cn()` call). */
  literal: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | null;
  text: string;
  /** `styles.button` → the module's import path and the key. */
  module?: { from: string; key: string };
}

function classInfo(el: Located): ClassInfo | null {
  const e = exprOf(el.attrs.get("className") ?? el.attrs.get("class"));
  if (!e) return null;
  if (isLit(e)) return { literal: e, text: e.text };
  if (ts.isCallExpression(e) && CLASS_FNS.test(e.expression.getText(el.sf))) {
    const lits = e.arguments.filter(isLit);
    if (!lits.length) return null;
    return { literal: lits[lits.length - 1]!, text: lits.map((l) => l.text).join(" ") };
  }
  const access =
    ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)
      ? { obj: e.expression.text, key: e.name.text }
      : ts.isElementAccessExpression(e) && ts.isIdentifier(e.expression) && isLit(e.argumentExpression)
        ? { obj: e.expression.text, key: e.argumentExpression.text }
        : null;
  if (access) {
    for (const d of el.sf.statements) {
      if (!ts.isImportDeclaration(d) || !ts.isStringLiteral(d.moduleSpecifier)) continue;
      if (d.importClause?.name?.text === access.obj && /\.module\.css$/i.test(d.moduleSpecifier.text)) {
        return { literal: null, text: access.key, module: { from: d.moduleSpecifier.text, key: access.key } };
      }
    }
  }
  return null;
}

interface CssTarget {
  file: string;
  abs: string;
  css: string;
  cls: string;
  module: boolean;
}

async function cssTarget(root: string, el: Located, info: ClassInfo): Promise<CssTarget | null> {
  if (info.module) {
    const abs = path.resolve(path.dirname(el.loc.abs), info.module.from);
    const css = await readFile(abs, "utf8").catch(() => null);
    if (css === null) return null;
    const file = path.relative(path.resolve(root), abs).split(path.sep).join("/");
    return ruleFor(topLevelRules(css), `.${info.module.key}`) ? { file, abs, css, cls: info.module.key, module: true } : null;
  }
  const classes = [...new Set(info.text.split(/\s+/).filter(Boolean))];
  const found: CssTarget[] = [];
  for (const f of tokenSourceFiles(root)) {
    if (!/\.css$/i.test(f.rel) || /\.module\.css$/i.test(f.rel)) continue;
    if (!classes.some((c) => f.text.includes(`.${c}`))) continue;
    const rules = topLevelRules(f.text);
    for (const c of classes) if (ruleFor(rules, `.${c}`)) found.push({ file: f.rel, abs: f.abs, css: f.text, cls: c, module: false });
  }
  if (!found.length) return null;
  // The class whose rule already holds motion wins; else the most specific (last) class: `btn btn--primary` → `.btn--primary`.
  const withMotion = found.filter((t) => {
    const m = readCssMotion(t.css, t.cls);
    return m && (m.transition.length || Object.keys(m.states).length);
  });
  const pick = withMotion.length ? withMotion : found;
  const byClass = new Set(pick.map((t) => t.cls));
  if ([...byClass].some((c) => pick.filter((t) => t.cls === c).length > 1)) {
    throw new MotionError("ambiguous", `A class of <${el.tag}> has rules in more than one stylesheet, so which one to change isn't certain.`);
  }
  return pick.sort((a, b) => classes.indexOf(b.cls) - classes.indexOf(a.cls))[0]!;
}

type Plan =
  | { system: "library"; read: MotionRead }
  | { system: "inline"; read: MotionRead; el: Located; obj: ts.ObjectLiteralExpression }
  | { system: "css" | "css-module"; read: MotionRead; el: Located; target: CssTarget }
  | { system: "tailwind"; read: MotionRead; el: Located; info: ClassInfo }
  | { system: "none"; read: MotionRead };

async function plan(root: string, src: string): Promise<Plan> {
  const el = await locate(root, src);
  const at = `${el.loc.file}:${el.loc.line}`;
  const lib = libraryMotion(el);
  if (lib) {
    return {
      system: "library",
      read: {
        transition: lib.transition,
        states: {},
        source: at,
        system: "library",
        writable: false,
        why: `This motion is written with ${lib.name}, which inspa reads but doesn't change yet. Edit it in code, or ask the agent.`,
      },
    };
  }
  const obj = inlineStyle(el);
  if (obj) {
    const tr = inlineTransition(el, obj);
    return {
      system: "inline",
      el,
      obj,
      read: { transition: parseTransition(tr.value), states: {}, source: at, system: "inline", writable: true },
    };
  }
  const info = classInfo(el);
  if (info) {
    const target = await cssTarget(root, el, info);
    if (target) {
      const m = readCssMotion(target.css, target.cls)!;
      const system = target.module ? "css-module" : "css";
      return { system, el, target, read: { transition: m.transition, states: m.states, source: `${target.file}:${m.line}`, system, writable: true } };
    }
    if (info.literal && detectTailwind(root)) {
      const m = readTailwindMotion(info.text);
      return { system: "tailwind", el, info, read: { ...m, source: at, system: "tailwind", writable: true } };
    }
  }
  return {
    system: "none",
    read: {
      transition: [],
      states: {},
      source: at,
      system: "none",
      writable: false,
      why: info
        ? `No stylesheet rule styles <${el.tag}> by one of its classes, so there's nowhere certain to write its motion. Ask the agent.`
        : `<${el.tag}> has no className or inline style to write its motion into. Ask the agent.`,
    },
  };
}

/** The element's transition and states as its source says (GET /api/motion). */
export async function readMotion(root: string, src: string): Promise<MotionRead> {
  return (await plan(root, src)).read;
}

async function diffsOf(writes: Array<{ file: string; before: string; after: string }>): Promise<FileDiff[]> {
  const diffs: FileDiff[] = [];
  const dir = await mkdtemp(join(tmpdir(), "inspa-motion-diff-"));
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

/** Write the patch into the element's motion source (POST /api/motion). Throws {@link MotionError}; nothing is written on a refusal. */
export async function editMotion(root: string, req: MotionEditRequest): Promise<MotionEditResult> {
  validateMotionPatch(req.patch);
  const p = await plan(root, req.src);
  if (p.system === "library") throw new MotionError("library", p.read.why!);
  if (p.system === "none") throw new MotionError("no-rule", p.read.why!);
  const states = Object.entries(req.patch.states ?? {}).filter(([, d]) => d?.length);

  if (p.system === "inline") {
    if (states.length) {
      throw new MotionError(
        "unsupported",
        `<${p.el.tag}> is styled inline, and an inline style can't hold hover, press or focus states. Move its styles to a class first, or ask the agent.`,
      );
    }
    const list = req.patch.transition ?? [];
    const cur = inlineTransition(p.el, p.obj);
    if (sameTransitions(parseTransition(cur.value), list)) throw new MotionError("unchanged", "The transition is already that.");
    const code = p.el.code;
    let next: string;
    if (cur.node) {
      if (!isLit(cur.node)) throw new MotionError("unsupported", "The inline transition is computed, so it can't be changed for certain.");
      const q = code[cur.node.getStart(p.el.sf)]!;
      const prop = cur.node.parent as ts.PropertyAssignment;
      next = list.length
        ? code.slice(0, cur.node.getStart(p.el.sf)) + q + formatTransition(list) + q + code.slice(cur.node.getEnd())
        : (() => {
            // Remove `transition: "…"` and the comma that joins it.
            let s = prop.getStart(p.el.sf);
            let e = prop.getEnd();
            const after = /^\s*,/.exec(code.slice(e));
            if (after) e += after[0].length;
            else {
              const before = /,\s*$/.exec(code.slice(0, s));
              if (before) s -= before[0].length;
            }
            return code.slice(0, s) + code.slice(e);
          })();
    } else {
      if (!list.length) throw new MotionError("unchanged", "There's no transition to remove.");
      const close = p.obj.getEnd() - 1;
      const props = p.obj.properties;
      const sep = props.length ? (props.hasTrailingComma ? " " : ", ") : " ";
      const head = code.slice(0, close).replace(/\s*$/, "");
      next = `${head}${sep}transition: "${formatTransition(list)}" ${code.slice(close)}`;
    }
    commitSource(p.el.loc, next, true);
    const diffs = await diffsOf([{ file: p.el.loc.file, before: code, after: next }]);
    return { files: [p.el.loc.file], diffs, system: "inline", tag: p.el.tag, after: await readMotion(root, req.src) };
  }

  if (p.system === "tailwind") {
    const lit = p.info.literal!;
    let classes = lit.text;
    if (req.patch.transition) classes = writeTailwindTransition(classes, req.patch.transition);
    if (states.length) {
      const theme = detectTailwind(root)?.theme ?? themeFrom([], 4);
      const variant: Record<MotionState, string> = { hover: "hover", active: "active", focusVisible: "focus-visible" };
      const changes = states.flatMap(([s, decls]) => decls!.map((d) => ({ prop: d.prop, value: d.value, state: variant[s as MotionState] })));
      const r = rewriteClassList(classes, changes, theme);
      if (!r.ok) throw new MotionError("unsupported", r.error);
      classes = r.classes;
    }
    if (classes === lit.text) throw new MotionError("unchanged", "The motion is already that.");
    const code = p.el.code;
    const start = lit.getStart(p.el.sf) + 1;
    const next = code.slice(0, start) + classes + code.slice(lit.getEnd() - 1);
    commitSource(p.el.loc, next, true);
    const diffs = await diffsOf([{ file: p.el.loc.file, before: code, after: next }]);
    return { files: [p.el.loc.file], diffs, system: "tailwind", tag: p.el.tag, after: await readMotion(root, req.src) };
  }

  const t = p.target;
  const after = writeCssMotion(t.css, t.cls, req.patch);
  if (after === t.css) throw new MotionError("unchanged", "The motion is already that.");
  assertInDesignerScope(root, [t.abs]);
  await writeFileAtomic(t.abs, after, "utf8");
  const diffs = await diffsOf([{ file: t.file, before: t.css, after }]);
  return { files: [t.file], diffs, system: p.system, tag: p.el.tag, after: await readMotion(root, req.src) };
}

/** The History / step line: `<button> transition 200ms ease-out, hover background (CSS)`. */
export function motionEditSummary(result: MotionEditResult, patch: MotionPatch): string {
  const parts: string[] = [];
  if (patch.transition)
    parts.push(patch.transition.length ? `transition ${formatTransition(patch.transition).replace(/linear\([^)]*\)/g, "spring")}` : "no transition");
  for (const s of MOTION_STATES) {
    const d = patch.states?.[s];
    if (d?.length) parts.push(`${s === "focusVisible" ? "focus" : s === "active" ? "press" : "hover"} ${d.map((x) => x.prop).join(", ")}`);
  }
  const label = { css: "CSS", "css-module": "CSS module", tailwind: "Tailwind", inline: "inline style", library: "", none: "" }[result.system];
  return `<${result.tag}> ${parts.join(", ")} (${label})`;
}
