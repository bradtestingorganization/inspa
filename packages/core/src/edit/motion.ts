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
import {
  commitSource,
  readResolved,
  resolveSource,
  type ResolvedSource,
} from "../source-resolve.js";
import { rewriteClassList } from "../tailwind/classes.js";
import { detectTailwind, themeFrom } from "../tailwind/theme.js";
import { tokenSourceFiles } from "../token-refs.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import {
  appendDeclaration,
  declarationsOf,
  topLevelRules,
  type Declaration,
  type TopRule,
} from "./style-rule.js";
import { findJsxElement } from "./text.js";

export interface MotionTransition {
  /** A CSS property (`background-color`, `all`); for Tailwind also `colors` and `default` (plain `transition`). */
  property: string;
  durationMs: number;
  /** A CSS easing (`ease-out`, `cubic-bezier(…)`, `linear(…)`, `var(--ease-out)`), or a POL-Motion spring (`spring.pick`). */
  easing: string;
  delayMs: number;
  /** `allow-discrete` lets `display` and `overlay` transition (exit animations, MO-3). */
  behavior?: "allow-discrete";
}

export type MotionState = "hover" | "active" | "focusVisible";
export const MOTION_STATES: readonly MotionState[] = [
  "hover",
  "active",
  "focusVisible",
];

export interface StyleDecl {
  prop: string;
  value: string;
}

export type MotionSystem =
  | "css"
  | "css-module"
  | "tailwind"
  | "inline"
  | "library"
  | "none";

export interface MotionRead {
  transition: MotionTransition[];
  states: Partial<Record<MotionState, StyleDecl[]>>;
  /** Where the motion is written, `file:line`. */
  source: string;
  system: MotionSystem;
  writable: boolean;
  /** Why it can't be written, in plain words. */
  why?: string;
  /** The enter animation (MO-3): where the element starts when it appears. */
  enter: MotionEnter;
  /** The exit animation (MO-3): where it ends as it hides. Only for elements CSS hides. */
  exit: MotionExit;
}

/** POL-Motion presets for enter and exit: values, not keyframes. */
export type MotionPreset = "fade" | "rise" | "scale";
export const MOTION_PRESETS: Readonly<Record<MotionPreset, MotionFrom>> = {
  fade: { opacity: 0 },
  rise: { opacity: 0, transform: "translateY(8px)" },
  scale: { opacity: 0, transform: "scale(.97)" },
};

/** The hidden end of an enter or exit: the element's opacity and transform there. */
export interface MotionFrom {
  opacity?: number;
  transform?: string;
}

export interface MotionEnter {
  /** A preset when `from` is one exactly, `custom` when it is something else, `none` when there is no animation. */
  preset: MotionPreset | "custom" | "none";
  from: MotionFrom;
  duration: number;
  easing: string;
  delay: number;
  writable: boolean;
  reason?: string;
}

export interface MotionExit extends MotionEnter {
  /** False when nothing CSS can see hides the element (React unmounts it, say): `reason` says why. */
  supported: boolean;
}

/** An enter or exit to write: a preset or explicit `from` values, with MO-2's timing fields. */
export interface MotionAnimPatch {
  preset?: MotionPreset | "custom";
  from?: MotionFrom;
  duration: number;
  easing: string;
  delay?: number;
}

export interface MotionPatch {
  /** The whole transition list; `[]` removes it. Left out: unchanged. */
  transition?: MotionTransition[];
  /** Declarations to set in each state (a value of `""` removes that declaration). */
  states?: Partial<Record<MotionState, StyleDecl[]>>;
  /** The enter animation to write (`@starting-style`, MO-3). */
  enter?: MotionAnimPatch;
  /** The exit animation to write (allow-discrete on a CSS-hidden element, MO-3). */
  exit?: MotionAnimPatch;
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

export type MotionRefusal =
  | "invalid"
  | "not-found"
  | "library"
  | "no-rule"
  | "ambiguous"
  | "unsupported"
  | "unchanged";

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
export const MOTION_SPRINGS: Readonly<
  Record<string, { stiffness: number; damping: number }>
> = {
  "spring.camera": { stiffness: 260, damping: 32 },
  "spring.cursor": { stiffness: 500, damping: 40 },
  "spring.pick": { stiffness: 320, damping: 30 },
};

/** A spring's settle time and its `linear()` approximation (17 samples, so CSS can play it). */
export function springEasing(
  name: string,
): { easing: string; durationMs: number } | null {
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

const NAMED_EASING =
  /^(?:ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/;
/** An easing function whose arguments are numbers, percentages, keywords or a custom property: nothing that can close a string or a class. */
const EASING_FN = /^(?:cubic-bezier|linear|steps|var)\([\w\s.,%-]*\)$/;

function isEasing(part: string): boolean {
  return NAMED_EASING.test(part) || EASING_FN.test(part);
}

/** `200ms` / `0.2s` → milliseconds; NaN when not a time. */
function timeMs(part: string): number {
  const m = /^(-?\d*\.?\d+)(ms|s)$/i.exec(part);
  if (!m) return NaN;
  return m[2]!.toLowerCase() === "s"
    ? Math.round(Number(m[1]) * 1000)
    : Number(m[1]);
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
    let behavior: MotionTransition["behavior"];
    for (const part of splitTop(item, /\s/)) {
      const t = timeMs(part);
      if (part === "allow-discrete") behavior = "allow-discrete";
      else if (part === "normal") continue;
      else if (!Number.isNaN(t)) {
        if (times++ === 0) durationMs = t;
        else delayMs = t;
      } else if (isEasing(part)) easing = part;
      else property = part;
    }
    return behavior
      ? { property, durationMs, easing, delayMs, behavior }
      : { property, durationMs, easing, delayMs };
  });
}

/** The list as a `transition` value: `background-color 200ms ease-out`, delays only when set. */
export function formatTransition(list: readonly MotionTransition[]): string {
  if (!list.length) return "none";
  return list
    .map((t) => {
      const easing = springEasing(t.easing)?.easing ?? t.easing;
      return `${t.property} ${t.durationMs}ms ${easing}${t.delayMs ? ` ${t.delayMs}ms` : ""}${t.behavior ? ` ${t.behavior}` : ""}`;
    })
    .join(", ");
}

function sameTransitions(
  a: readonly MotionTransition[],
  b: readonly MotionTransition[],
): boolean {
  const norm = (t: MotionTransition) =>
    [
      t.property,
      t.durationMs,
      (springEasing(t.easing)?.easing ?? t.easing).replace(/\s+/g, ""),
      t.delayMs,
      t.behavior ?? "",
    ].join("|");
  return a.length === b.length && a.every((t, i) => norm(t) === norm(b[i]!));
}

// ---------------------------------------------------------------------------------------------
// Validation

const PROP = /^-{0,2}[a-z][a-z0-9-]{0,60}$/;
const BAD_VALUE = /[;{}<>\n\r\\"'`[\]]|\/\*|!important/i;

export function validateMotionPatch(patch: MotionPatch): void {
  if (!patch.transition && !patch.states && !patch.enter && !patch.exit) {
    throw new MotionError(
      "invalid",
      "Nothing to change: send `transition`, `states`, `enter` or `exit`.",
    );
  }
  for (const [which, a] of [
    ["enter", patch.enter],
    ["exit", patch.exit],
  ] as const) {
    if (!a) continue;
    if (
      a.preset !== undefined &&
      a.preset !== "custom" &&
      !(a.preset in MOTION_PRESETS)
    )
      throw new MotionError("invalid", `Not a ${which} preset: ${a.preset}`);
    if (!a.from && (a.preset === undefined || a.preset === "custom"))
      throw new MotionError(
        "invalid",
        `\`${which}\` needs a preset or \`from\` values.`,
      );
    const from = a.from ?? MOTION_PRESETS[a.preset as MotionPreset] ?? {};
    if (
      from.opacity !== undefined &&
      (!Number.isFinite(from.opacity) || from.opacity < 0 || from.opacity > 1)
    ) {
      throw new MotionError("invalid", `Not an opacity: ${from.opacity}`);
    }
    if (
      from.transform !== undefined &&
      (from.transform.length > 200 ||
        BAD_VALUE.test(from.transform) ||
        !/^[\w\s().,%+-]+$/.test(from.transform))
    ) {
      throw new MotionError(
        "invalid",
        `Not a transform this edit writes: ${from.transform}`,
      );
    }
    if (from.opacity === undefined && from.transform === undefined)
      throw new MotionError("invalid", `\`${which}.from\` sets nothing.`);
    for (const n of [a.duration, a.delay ?? 0]) {
      if (!Number.isFinite(n) || n < 0 || n > 60_000)
        throw new MotionError("invalid", `Not a time this edit writes: ${n}`);
    }
    if (
      !MOTION_SPRINGS[a.easing] &&
      (!isEasing(a.easing.trim()) ||
        BAD_VALUE.test(a.easing) ||
        a.easing.length > 300)
    ) {
      throw new MotionError(
        "invalid",
        `Not an easing this edit writes: ${a.easing}`,
      );
    }
  }
  for (const t of patch.transition ?? []) {
    if (t.property !== "all" && !PROP.test(t.property))
      throw new MotionError(
        "invalid",
        `Not a property to transition: ${t.property}`,
      );
    for (const n of [t.durationMs, t.delayMs]) {
      if (!Number.isFinite(n) || n < 0 || n > 60_000)
        throw new MotionError("invalid", `Not a time this edit writes: ${n}`);
    }
    if (
      !MOTION_SPRINGS[t.easing] &&
      (!isEasing(t.easing.trim()) ||
        BAD_VALUE.test(t.easing) ||
        t.easing.length > 300)
    ) {
      throw new MotionError(
        "invalid",
        `Not an easing this edit writes: ${t.easing}`,
      );
    }
  }
  for (const [state, decls] of Object.entries(patch.states ?? {})) {
    if (!MOTION_STATES.includes(state as MotionState))
      throw new MotionError(
        "invalid",
        `Not a state this edit writes: ${state}`,
      );
    for (const d of decls ?? []) {
      if (!PROP.test(d.prop))
        throw new MotionError(
          "invalid",
          `Not a property this edit writes: ${d.prop}`,
        );
      if (d.value.length > 300 || BAD_VALUE.test(d.value))
        throw new MotionError(
          "invalid",
          `Not a value this edit writes: ${d.value}`,
        );
    }
  }
}

/** The POST body's `patch`; throws `invalid`. */
export function parseMotionPatch(raw: unknown): MotionPatch {
  if (!raw || typeof raw !== "object")
    throw new MotionError("invalid", "`patch` must be an object.");
  const r = raw as Record<string, unknown>;
  const patch: MotionPatch = {};
  if (r.transition !== undefined) {
    if (!Array.isArray(r.transition) || r.transition.length > 12)
      throw new MotionError("invalid", "`transition` must be a list.");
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
    if (!r.states || typeof r.states !== "object")
      throw new MotionError("invalid", "`states` must be an object.");
    patch.states = {};
    for (const [k, v] of Object.entries(r.states as Record<string, unknown>)) {
      if (!Array.isArray(v) || v.length > 40)
        throw new MotionError("invalid", `\`states.${k}\` must be a list.`);
      patch.states[k as MotionState] = v.map((d) => {
        const o = (d ?? {}) as Record<string, unknown>;
        return {
          prop: String(o.prop ?? "").trim(),
          value: String(o.value ?? "").trim(),
        };
      });
    }
  }
  for (const which of ["enter", "exit"] as const) {
    const v = r[which];
    if (v === undefined) continue;
    if (!v || typeof v !== "object")
      throw new MotionError("invalid", `\`${which}\` must be an object.`);
    const o = v as Record<string, unknown>;
    const f =
      o.from && typeof o.from === "object"
        ? (o.from as Record<string, unknown>)
        : null;
    patch[which] = {
      ...(typeof o.preset === "string"
        ? { preset: o.preset as MotionPreset }
        : {}),
      ...(f
        ? {
            from: {
              ...(f.opacity !== undefined
                ? { opacity: Number(f.opacity) }
                : {}),
              ...(typeof f.transform === "string"
                ? { transform: f.transform.trim() }
                : {}),
            },
          }
        : {}),
      duration: Number(o.duration ?? 0),
      easing: typeof o.easing === "string" ? o.easing.trim() : "ease",
      delay: Number(o.delay ?? 0),
    };
  }
  validateMotionPatch(patch);
  return patch;
}

// ---------------------------------------------------------------------------------------------
// Plain CSS and CSS modules

const STATE_PSEUDO: Record<MotionState, string> = {
  hover: ":hover",
  active: ":active",
  focusVisible: ":focus-visible",
};

function lineOf(text: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset && i < text.length; i++)
    if (text.charCodeAt(i) === 10) n++;
  return n;
}

function ruleFor(rules: TopRule[], selector: string): TopRule | undefined {
  return rules.find((r) => r.selector === selector);
}

/** The motion of `.cls` in one stylesheet. */
export function readCssMotion(
  css: string,
  cls: string,
): {
  transition: MotionTransition[];
  states: MotionRead["states"];
  line: number;
} | null {
  const rules = topLevelRules(css);
  const base = ruleFor(rules, `.${cls}`);
  if (!base) return null;
  const decls = declarationsOf(css.slice(base.bodyStart, base.close));
  const tr = [...decls].reverse().find((d) => d.prop === "transition");
  const states: MotionRead["states"] = {};
  for (const s of MOTION_STATES) {
    const r = ruleFor(rules, `.${cls}${STATE_PSEUDO[s]}`);
    if (r)
      states[s] = declarationsOf(css.slice(r.bodyStart, r.close)).map((d) => ({
        prop: d.prop,
        value: d.value,
      }));
  }
  return {
    transition: tr ? parseTransition(tr.value) : [],
    states,
    line: lineOf(css, base.bodyStart),
  };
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
    if (
      !body.slice(lineStart, declStart).trim() &&
      !body.slice(end, lineEnd).trim()
    ) {
      return (
        body.slice(0, lineStart) + body.slice(nl < 0 ? lineEnd : lineEnd + 1)
      );
    }
    return body.slice(0, declStart) + body.slice(end).replace(/^ /, "");
  }
  if (last)
    return last.value === value
      ? body
      : body.slice(0, last.start) + value + body.slice(last.end);
  return appendDeclaration(body, prop, value);
}

/** `css` with the patch written into `.cls` and its state rules. Unchanged parts stay byte for byte. */
export function writeCssMotion(
  css: string,
  cls: string,
  patch: MotionPatch,
): string {
  let out = css;
  const base = () => {
    const r = ruleFor(topLevelRules(out), `.${cls}`);
    if (!r)
      throw new MotionError(
        "no-rule",
        `No .${cls} rule to write the transition into.`,
      );
    return r;
  };
  if (patch.transition) {
    const r = base();
    const body = out.slice(r.bodyStart, r.close);
    const cur = [...declarationsOf(body)]
      .reverse()
      .find((d) => d.prop === "transition");
    const same = cur
      ? sameTransitions(parseTransition(cur.value), patch.transition)
      : !patch.transition.length;
    if (!same) {
      const next = setDecl(
        body,
        "transition",
        patch.transition.length ? formatTransition(patch.transition) : null,
      );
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
      const indent =
        /\n([ \t]+)\S/.exec(out.slice(b.bodyStart, b.close))?.[1] ?? "  ";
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
// Enter and exit (MO-3): `@starting-style` and allow-discrete, in plain CSS and CSS modules

/** A top-level `@starting-style { … }` block and the rules directly inside it. */
export interface StartingStyleBlock {
  bodyStart: number;
  close: number;
  rules: TopRule[];
}

/** The `@starting-style` blocks at the top level of a stylesheet (not the ones nested in a rule). */
export function startingStyleBlocks(css: string): StartingStyleBlock[] {
  const top = topLevelRules(css);
  const out: StartingStyleBlock[] = [];
  const re = /@starting-style\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const at = m.index;
    if (top.some((r) => at > r.bodyStart && at < r.close)) continue;
    const open = at + m[0].length - 1;
    let depth = 0;
    let i = open;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) break;
    }
    if (i >= css.length) break;
    const start = open + 1;
    const rules = topLevelRules(css.slice(start, i)).map((r) => ({
      ...r,
      bodyStart: r.bodyStart + start,
      close: r.close + start,
    }));
    out.push({ bodyStart: start, close: i, rules });
    re.lastIndex = i;
  }
  return out;
}

function normTransform(v: string): string {
  return v
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/(^|[^\d])0\./g, "$1.");
}

/** The preset `from` is exactly, else `custom`. */
export function presetOf(from: MotionFrom): MotionPreset | "custom" {
  for (const [name, p] of Object.entries(MOTION_PRESETS) as Array<
    [MotionPreset, MotionFrom]
  >) {
    if (
      p.opacity === from.opacity &&
      (p.transform === undefined
        ? from.transform === undefined
        : from.transform !== undefined &&
          normTransform(p.transform) === normTransform(from.transform))
    )
      return name;
  }
  return "custom";
}

function fromDecls(decls: Declaration[]): MotionFrom {
  const from: MotionFrom = {};
  const o = [...decls].reverse().find((d) => d.prop === "opacity");
  const t = [...decls].reverse().find((d) => d.prop === "transform");
  if (o && Number.isFinite(Number(o.value))) from.opacity = Number(o.value);
  if (t) from.transform = t.value;
  return from;
}

/** The `from` a patch writes: its own values, else its preset's. */
export function patchFrom(a: MotionAnimPatch): MotionFrom {
  return a.from ?? MOTION_PRESETS[a.preset as MotionPreset] ?? {};
}

const NO_ANIM = {
  preset: "none" as const,
  from: {},
  duration: 0,
  easing: "ease",
  delay: 0,
};

/** An enter or exit that isn't there and can't be written, with why. */
export function unwritableEnter(reason: string): MotionEnter {
  return { ...NO_ANIM, writable: false, reason };
}
export function unsupportedExit(reason: string): MotionExit {
  return { ...NO_ANIM, writable: false, supported: false, reason };
}

function timingOf(
  list: readonly MotionTransition[],
  from: MotionFrom,
): { duration: number; easing: string; delay: number } {
  const props = [
    from.opacity !== undefined ? "opacity" : null,
    from.transform !== undefined ? "transform" : null,
  ].filter(Boolean);
  const t =
    list.find((x) => props.includes(x.property)) ??
    list.find((x) => x.property === "all");
  return t
    ? { duration: t.durationMs, easing: t.easing, delay: t.delayMs }
    : { duration: 0, easing: "ease", delay: 0 };
}

/** How CSS hides the element, so an exit can play: the selector of its hidden state, and whether it sits in the top layer. */
export interface HiddenState {
  selector: string;
  /** `<dialog>` and popovers leave the top layer as they close: `overlay` transitions too. */
  overlay: boolean;
}

/** The element's enter as `.cls`'s stylesheet says. */
export function readCssEnter(css: string, cls: string): MotionEnter {
  const base = ruleFor(topLevelRules(css), `.${cls}`);
  const transition = base
    ? parseTransition(
        [...declarationsOf(css.slice(base.bodyStart, base.close))]
          .reverse()
          .find((d) => d.prop === "transition")?.value ?? "",
      )
    : [];
  for (const b of startingStyleBlocks(css)) {
    const r = ruleFor(b.rules, `.${cls}`);
    if (!r) continue;
    const from = fromDecls(declarationsOf(css.slice(r.bodyStart, r.close)));
    if (from.opacity === undefined && from.transform === undefined) continue;
    return {
      preset: presetOf(from),
      from,
      ...timingOf(transition, from),
      writable: true,
    };
  }
  return { ...NO_ANIM, writable: true };
}

/** The transition a rule declares, or null when it declares none. */
function declaredTransition(
  css: string,
  r: TopRule | undefined | null,
): MotionTransition[] | null {
  if (!r) return null;
  const d = [...declarationsOf(css.slice(r.bodyStart, r.close))]
    .reverse()
    .find((x) => x.prop === "transition");
  return d ? parseTransition(d.value) : null;
}

/**
 * The element's exit as `.cls`'s stylesheet says, given how CSS hides it. A closing transition runs on the
 * hidden state's transition (the after-change style): the hidden rule's own list, else the one it inherits
 * from `.cls` by the cascade. So the exit keeps its own timing, apart from the enter's on `.cls`.
 */
export function readCssExit(
  css: string,
  cls: string,
  hidden: HiddenState,
): MotionExit {
  const rules = topLevelRules(css);
  const r = ruleFor(rules, hidden.selector);
  const transition =
    declaredTransition(css, r) ??
    declaredTransition(css, ruleFor(rules, `.${cls}`)) ??
    [];
  const discrete = transition.some(
    (t) => t.property === "display" && t.behavior === "allow-discrete",
  );
  const from = r
    ? fromDecls(declarationsOf(css.slice(r.bodyStart, r.close)))
    : {};
  if (!discrete || (from.opacity === undefined && from.transform === undefined))
    return { ...NO_ANIM, writable: true, supported: true };
  return {
    preset: presetOf(from),
    from,
    ...timingOf(transition, from),
    writable: true,
    supported: true,
  };
}

function upsertTransition(
  list: MotionTransition[],
  t: MotionTransition,
): MotionTransition[] {
  const i = list.findIndex((x) => x.property === t.property);
  if (i < 0) return [...list, t];
  const next = [...list];
  next[i] = t;
  return next;
}

/** `body` with each of `from`'s declarations set. */
function setFrom(body: string, from: MotionFrom): string {
  let out = body;
  if (from.opacity !== undefined)
    out = setDecl(out, "opacity", String(from.opacity));
  if (from.transform !== undefined)
    out = setDecl(out, "transform", from.transform);
  return out;
}

function fromBlock(
  selector: string,
  from: MotionFrom,
  indent: string,
  outer = "",
  transition?: string,
): string {
  const lines = [
    from.opacity !== undefined
      ? `${outer}${indent}opacity: ${from.opacity};`
      : null,
    from.transform !== undefined
      ? `${outer}${indent}transform: ${from.transform};`
      : null,
    transition !== undefined
      ? `${outer}${indent}transition: ${transition};`
      : null,
  ].filter(Boolean);
  return `${outer}${selector} {\n${lines.join("\n")}\n${outer}}`;
}

/**
 * `css` with the enter written as `@starting-style { .cls { … } }` right after `.cls`'s rule (top level, so the
 * rule itself stays un-nested for every other style edit) and its timing merged into `.cls`'s transition list;
 * the exit as the hidden state's values and its own transition there (opacity/transform at the exit's timing,
 * `display` and `overlay` `allow-discrete`), so a dialog can open in 220 ms and close in 140 ms. Unchanged parts stay byte for byte; a write of what is already there changes nothing.
 */
export function writeCssEnterExit(
  css: string,
  cls: string,
  patch: Pick<MotionPatch, "enter" | "exit">,
  hidden: HiddenState | null,
): string {
  let out = css;
  const base = () => {
    const r = ruleFor(topLevelRules(out), `.${cls}`);
    if (!r)
      throw new MotionError(
        "no-rule",
        `No .${cls} rule to write the animation into.`,
      );
    return r;
  };
  if (patch.exit && !hidden)
    throw new MotionError(
      "unsupported",
      "Nothing in CSS hides this element, so an exit can't play.",
    );
  const b0 = base();
  const indent =
    /\n([ \t]+)\S/.exec(out.slice(b0.bodyStart, b0.close))?.[1] ?? "  ";

  // The enter's timing goes on `.cls` (the open state is the after-change style as it opens).
  if (patch.enter) {
    const body0 = out.slice(b0.bodyStart, b0.close);
    const cur = declaredTransition(out, b0) ?? [];
    const from = patchFrom(patch.enter);
    const t = {
      durationMs: patch.enter.duration,
      easing: patch.enter.easing,
      delayMs: patch.enter.delay ?? 0,
    };
    let list = cur;
    if (from.opacity !== undefined)
      list = upsertTransition(list, { property: "opacity", ...t });
    if (from.transform !== undefined)
      list = upsertTransition(list, { property: "transform", ...t });
    if (!sameTransitions(cur, list))
      out =
        out.slice(0, b0.bodyStart) +
        setDecl(body0, "transition", formatTransition(list)) +
        out.slice(b0.close);
  }

  // The exit's values and its own transition go on the hidden state (the after-change style as it closes):
  // opacity and transform at the exit's timing, display (and overlay) allow-discrete so it stays shown till the end.
  if (patch.exit && hidden) {
    const from = patchFrom(patch.exit);
    const t = {
      durationMs: patch.exit.duration,
      easing: patch.exit.easing,
      delayMs: patch.exit.delay ?? 0,
    };
    const r = ruleFor(topLevelRules(out), hidden.selector);
    const own = declaredTransition(out, r);
    const cur = own ?? declaredTransition(out, base()) ?? [];
    let list = cur;
    if (from.opacity !== undefined)
      list = upsertTransition(list, { property: "opacity", ...t });
    if (from.transform !== undefined)
      list = upsertTransition(list, { property: "transform", ...t });
    list = upsertTransition(list, {
      property: "display",
      ...t,
      behavior: "allow-discrete",
    });
    if (hidden.overlay)
      list = upsertTransition(list, {
        property: "overlay",
        ...t,
        behavior: "allow-discrete",
      });
    if (r) {
      let body = setFrom(out.slice(r.bodyStart, r.close), from);
      if (!own || !sameTransitions(own, list))
        body = setDecl(body, "transition", formatTransition(list));
      out = out.slice(0, r.bodyStart) + body + out.slice(r.close);
    } else {
      const b = base();
      out = `${out.slice(0, b.close + 1)}\n\n${fromBlock(hidden.selector, from, indent, "", formatTransition(list))}${out.slice(b.close + 1)}`;
    }
  }

  if (patch.enter) {
    const from = patchFrom(patch.enter);
    const held = startingStyleBlocks(out)
      .map((blk) => ruleFor(blk.rules, `.${cls}`))
      .find(Boolean);
    if (held)
      out =
        out.slice(0, held.bodyStart) +
        setFrom(out.slice(held.bodyStart, held.close), from) +
        out.slice(held.close);
    else {
      const b = base();
      out = `${out.slice(0, b.close + 1)}\n\n@starting-style {\n${fromBlock(`.${cls}`, from, indent, indent)}\n}${out.slice(b.close + 1)}`;
    }
  }
  return out;
}

/** The element is rendered only under a JSX `&&` or a ternary: React removes it, so CSS never sees it hide. */
function reactUnmounts(el: Located): boolean {
  const node: ts.Node = ts.isJsxSelfClosingElement(el.open)
    ? el.open
    : el.open.parent;
  let n: ts.Node | undefined = node.parent;
  while (n && ts.isParenthesizedExpression(n)) n = n.parent;
  if (!n) return false;
  if (
    ts.isBinaryExpression(n) &&
    (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      n.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  )
    return true;
  return ts.isConditionalExpression(n);
}

function unmountReason(el: Located): string {
  return `<${el.tag}> is removed by React when it closes (it renders under a condition), so CSS never sees it leave. An exit needs it hidden instead (hidden, a popover or a <dialog>), or a library like Framer Motion: ask the agent.`;
}

/** How CSS hides `.cls` on this element, or why an exit can't play. */
function hiddenStateOf(
  el: Located,
  css: string,
  cls: string,
): HiddenState | { reason: string } {
  if (reactUnmounts(el)) return { reason: unmountReason(el) };
  if (el.tag === "dialog")
    return { selector: `.${cls}:not([open])`, overlay: true };
  if (el.attrs.has("popover"))
    return { selector: `.${cls}:not(:popover-open)`, overlay: true };
  if (el.attrs.has("hidden"))
    return { selector: `.${cls}[hidden]`, overlay: false };
  const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const compound = new RegExp(`^\\.${esc}(?:[.:\\[][^\\s,>+~]*)$`);
  for (const r of topLevelRules(css)) {
    if (!compound.test(r.selector)) continue;
    if (
      declarationsOf(css.slice(r.bodyStart, r.close)).some(
        (d) => d.prop === "display" && d.value === "none",
      )
    )
      return { selector: r.selector, overlay: false };
  }
  return {
    reason: `Nothing in CSS hides <${el.tag}> (no display: none, hidden, popover or <dialog>), so there is no exit to play. Ask the agent.`,
  };
}

/** Framer Motion's `initial` / `exit` object as a `from` (opacity, x, y, scale). */
function framerFrom(el: Located, attr: string): MotionFrom | null {
  const e = exprOf(el.attrs.get(attr));
  if (!e || !ts.isObjectLiteralExpression(e)) return null;
  const from: MotionFrom = {};
  const tf: string[] = [];
  for (const p of e.properties) {
    const name = propName(p, el.sf);
    if (!name || !ts.isPropertyAssignment(p)) continue;
    const v = p.initializer;
    const num = ts.isNumericLiteral(v)
      ? Number(v.text)
      : ts.isPrefixUnaryExpression(v) &&
          v.operator === ts.SyntaxKind.MinusToken &&
          ts.isNumericLiteral(v.operand)
        ? -Number(v.operand.text)
        : null;
    if (num === null) continue;
    if (name === "opacity") from.opacity = num;
    else if (name === "x") tf.push(`translateX(${num}px)`);
    else if (name === "y") tf.push(`translateY(${num}px)`);
    else if (name === "scale") tf.push(`scale(${num})`);
  }
  if (tf.length) from.transform = tf.join(" ");
  return from.opacity === undefined && from.transform === undefined
    ? null
    : from;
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
const TW_EASE: Record<string, string> = {
  "ease-linear": "linear",
  "ease-in": "ease-in",
  "ease-out": "ease-out",
  "ease-in-out": "ease-in-out",
};
const TW_STATE: Record<string, MotionState> = {
  "hover:": "hover",
  "active:": "active",
  "focus-visible:": "focusVisible",
};

function isMotionUtility(cls: string): boolean {
  return (
    cls in TW_PROPERTY ||
    /^(?:duration|delay)-(?:\d+|\[[^\]]+\])$/.test(cls) ||
    /^ease-(?:linear|in|out|in-out|\[[^\]]+\])$/.test(cls)
  );
}

function bracket(v: string): string {
  return v.replace(/_/g, " ");
}

/** The motion a Tailwind class list says. */
export function readTailwindMotion(classes: string): {
  transition: MotionTransition[];
  states: MotionRead["states"];
} {
  let property: string | null = null;
  let durationMs = 150;
  let easing = "cubic-bezier(0.4, 0, 0.2, 1)";
  let delayMs = 0;
  const states: MotionRead["states"] = {};
  for (const cls of classes.split(/\s+/).filter(Boolean)) {
    const variant = Object.keys(TW_STATE).find(
      (v) => cls.startsWith(v) && !cls.slice(v.length).includes(":"),
    );
    if (variant) {
      const s = TW_STATE[variant]!;
      (states[s] ??= []).push({
        prop: "class",
        value: cls.slice(variant.length),
      });
      continue;
    }
    if (cls.includes(":")) continue;
    if (cls in TW_PROPERTY) property = TW_PROPERTY[cls]!;
    let m: RegExpExecArray | null;
    if ((m = /^duration-(\d+)$/.exec(cls))) durationMs = Number(m[1]);
    else if ((m = /^duration-\[([^\]]+)\]$/.exec(cls)))
      durationMs = timeMs(m[1]!) || durationMs;
    else if ((m = /^delay-(\d+)$/.exec(cls))) delayMs = Number(m[1]);
    else if ((m = /^delay-\[([^\]]+)\]$/.exec(cls)))
      delayMs = timeMs(m[1]!) || delayMs;
    else if (cls in TW_EASE) easing = TW_EASE[cls]!;
    else if ((m = /^ease-\[([^\]]+)\]$/.exec(cls))) easing = bracket(m[1]!);
  }
  const transition =
    property && property !== "none"
      ? [{ property, durationMs, easing, delayMs }]
      : [];
  return { transition, states };
}

/** The Tailwind utilities for one transition. */
export function tailwindTransitionClasses(t: MotionTransition): string[] {
  const prop = Object.entries(TW_PROPERTY).find(
    ([, v]) => v === t.property,
  )?.[0];
  if (!prop)
    throw new MotionError(
      "unsupported",
      `Tailwind has no transition utility for ${t.property}; use all, colors, opacity, box-shadow or transform.`,
    );
  const out = [prop, `duration-${t.durationMs}`];
  const named = Object.entries(TW_EASE).find(([, v]) => v === t.easing)?.[0];
  const easing = springEasing(t.easing)?.easing ?? t.easing;
  if (named) out.push(named);
  else if (easing !== "cubic-bezier(0.4, 0, 0.2, 1)")
    out.push(`ease-[${easing.replace(/\s+/g, "")}]`);
  if (t.delayMs) out.push(`delay-${t.delayMs}`);
  return out;
}

/** `classes` with the patch's transition written as utilities (in place of the old ones). */
export function writeTailwindTransition(
  classes: string,
  list: readonly MotionTransition[],
): string {
  if (list.length > 1)
    throw new MotionError(
      "unsupported",
      "Tailwind writes one transition per element; this one would need several.",
    );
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
  if (!inserted && next.length)
    text = `${text.trimEnd()} ${next.join(" ")}`.trim();
  return text.trim() === text ? text : text.trim();
}

// ---------------------------------------------------------------------------------------------
// Tailwind v4 `starting:` (MO-3 enter)

const STARTING = "starting:";

/** The `from` that `prefix`ed opacity, translate and scale utilities say (`starting:`, `not-open:`). */
function tailwindFromClasses(classes: string, prefix: string): MotionFrom {
  const from: MotionFrom = {};
  const tf: string[] = [];
  for (const cls of classes.split(/\s+/).filter((c) => c.startsWith(prefix))) {
    const u = cls.slice(prefix.length);
    let m: RegExpExecArray | null;
    if ((m = /^opacity-(\d+)$/.exec(u))) from.opacity = Number(m[1]) / 100;
    else if ((m = /^opacity-\[([\d.]+)\]$/.exec(u)))
      from.opacity = Number(m[1]);
    else if ((m = /^(-?)translate-([xy])-(\d+(?:\.\d+)?)$/.exec(u)))
      tf.push(`translate${m[2]!.toUpperCase()}(${m[1]}${Number(m[3]) * 4}px)`);
    else if ((m = /^(-?)translate-([xy])-\[([^\]]+)\]$/.exec(u)))
      tf.push(`translate${m[2]!.toUpperCase()}(${m[1]}${bracket(m[3]!)})`);
    else if ((m = /^scale-(\d+)$/.exec(u)))
      tf.push(`scale(${String(Number(m[1]) / 100).replace(/^0\./, ".")})`);
    else if ((m = /^scale-\[([\d.]+)\]$/.exec(u))) tf.push(`scale(${m[1]})`);
  }
  if (tf.length) from.transform = tf.join(" ");
  return from;
}

/** The enter a Tailwind class list says through `starting:` utilities. */
export function readTailwindEnter(classes: string): MotionEnter {
  const from = tailwindFromClasses(classes, STARTING);
  if (from.opacity === undefined && from.transform === undefined)
    return { ...NO_ANIM, writable: true };
  const t = readTailwindMotion(classes).transition[0];
  return {
    preset: presetOf(from),
    from,
    duration: t?.durationMs ?? 0,
    easing: t?.easing ?? "ease",
    delay: t?.delayMs ?? 0,
    writable: true,
  };
}

/** One transform function as a Tailwind v4 utility (no `starting:`), or null. */
function tailwindTransform(fn: string): string | null {
  let m: RegExpExecArray | null;
  if ((m = /^translate([XY])\((-?)([\d.]+)px\)$/.exec(fn))) {
    const steps = Number(m[3]) / 4;
    const axis = m[1]!.toLowerCase();
    return Number.isInteger(steps * 2)
      ? `${m[2]}translate-${axis}-${steps}`
      : `${m[2]}translate-${axis}-[${m[3]}px]`;
  }
  if ((m = /^scale\(([\d.]+)\)$/.exec(fn))) {
    const pct = Number(m[1]) * 100;
    return Number.isInteger(pct) ? `scale-${pct}` : `scale-[${m[1]}]`;
  }
  return null;
}

/** The `starting:` utilities for `from`. Throws `unsupported` for a transform Tailwind's utilities can't say. */
export function tailwindStartingClasses(from: MotionFrom): string[] {
  const out: string[] = [];
  if (from.opacity !== undefined) {
    const pct = Math.round(from.opacity * 100);
    out.push(
      pct === from.opacity * 100
        ? `${STARTING}opacity-${pct}`
        : `${STARTING}opacity-[${from.opacity}]`,
    );
  }
  if (from.transform !== undefined) {
    for (const fn of splitTop(from.transform, /\s/)) {
      const u = tailwindTransform(fn.replace(/\s+/g, ""));
      if (!u)
        throw new MotionError(
          "unsupported",
          `Tailwind has no utility for ${fn}; use translateX, translateY or scale.`,
        );
      out.push(`${STARTING}${u}`);
    }
  }
  return out;
}

/** The `from` utilities for `from` under `prefix` (`starting:`, `not-open:`). Throws `unsupported` for a transform Tailwind's utilities can't say. */
function tailwindPrefixed(from: MotionFrom, prefix: string): string[] {
  return tailwindStartingClasses(from).map(
    (c) => prefix + c.slice(STARTING.length),
  );
}

// Tailwind v4 exit (MO-3): the hidden state's utilities and timing under a variant, plus `transition-discrete`.
// Tailwind v4's plain `transition` already lists display and overlay, so allow-discrete is all an exit adds.
// The exit's duration, easing and delay sit under the variant (the after-change style as it closes), so they
// don't touch the base `duration-*` the enter uses.

const TW_DISCRETE = "transition-discrete";

function isTimingUtility(u: string): boolean {
  return isMotionUtility(u) && !(u in TW_PROPERTY);
}

/** The transition on the hidden state: the base utilities with `variant`'s timing utilities over them. */
function tailwindHiddenTransition(
  classes: string,
  variant: string,
): MotionTransition | undefined {
  const list = classes.split(/\s+/).filter(Boolean);
  const over = list
    .filter(
      (c) => c.startsWith(variant) && isTimingUtility(c.slice(variant.length)),
    )
    .map((c) => c.slice(variant.length));
  return readTailwindMotion(
    [...list.filter((c) => !c.includes(":")), ...over].join(" "),
  ).transition[0];
}

/** The exit a Tailwind class list says: `variant` utilities on the hidden state and `transition-discrete`. */
export function readTailwindExit(classes: string, variant: string): MotionExit {
  const list = classes.split(/\s+/);
  const from = tailwindFromClasses(classes, variant);
  if (
    !list.includes(TW_DISCRETE) ||
    (from.opacity === undefined && from.transform === undefined)
  )
    return { ...NO_ANIM, writable: true, supported: true };
  const t = tailwindHiddenTransition(classes, variant);
  return {
    preset: presetOf(from),
    from,
    duration: t?.durationMs ?? 0,
    easing: t?.easing ?? "ease",
    delay: t?.delayMs ?? 0,
    writable: true,
    supported: true,
  };
}

/** The Tailwind utility for an easing (`ease-out`, `ease-[…]`). */
function tailwindEaseClass(easing: string): string {
  const named = Object.entries(TW_EASE).find(([, v]) => v === easing)?.[0];
  return (
    named ??
    `ease-[${(springEasing(easing)?.easing ?? easing).replace(/\s+/g, "")}]`
  );
}

/**
 * `classes` with the exit written as `variant` utilities (the hidden state's values and its own duration,
 * easing and delay), `transition-discrete`, and a base transition that covers opacity, transform and display.
 * The base timing (the enter's) is left alone. A write of what is already there changes nothing.
 */
export function writeTailwindExit(
  classes: string,
  a: MotionAnimPatch,
  variant: string,
): string {
  const kept = classes.split(/\s+/).filter((c) => {
    if (!c) return false;
    if (!c.startsWith(variant)) return true;
    const u = c.slice(variant.length);
    return !isFromUtility(u) && !isTimingUtility(u);
  });
  // The base transition must cover display: `transition` (or `transition-all`) in place of a narrower one.
  const cur = readTailwindMotion(kept.join(" ")).transition[0];
  if (!cur || (cur.property !== "all" && cur.property !== "default")) {
    for (let i = kept.length - 1; i >= 0; i--)
      if (kept[i]! in TW_PROPERTY) kept.splice(i, 1);
    kept.push("transition");
  }
  if (!kept.includes(TW_DISCRETE)) kept.push(TW_DISCRETE);
  const base = readTailwindMotion(kept.join(" ")).transition[0]!;
  const timing = [`duration-${a.duration}`];
  if (a.easing !== base.easing) timing.push(tailwindEaseClass(a.easing));
  if ((a.delay ?? 0) !== base.delayMs) timing.push(`delay-${a.delay ?? 0}`);
  const next = [
    ...kept,
    ...timing.map((u) => variant + u),
    ...tailwindPrefixed(patchFrom(a), variant),
  ].join(" ");
  const before = readTailwindExit(classes, variant);
  const after = readTailwindExit(next, variant);
  const same =
    before.preset !== "none" &&
    JSON.stringify(before.from) === JSON.stringify(after.from) &&
    before.duration === after.duration &&
    before.easing === after.easing &&
    before.delay === after.delay &&
    sameTransitions(
      readTailwindMotion(classes).transition,
      readTailwindMotion(next).transition,
    );
  return same ? classes : next;
}

function isFromUtility(u: string): boolean {
  return /^(?:opacity-(?:\d+|\[[\d.]+\])|-?translate-[xy]-(?:\d+(?:\.\d+)?|\[[^\]]+\])|scale-(?:\d+|\[[\d.]+\]))$/.test(
    u,
  );
}

/** The Tailwind variant for the state CSS hides the element in, or why an exit can't play. */
function tailwindHiddenVariant(el: Located): string | { reason: string } {
  if (reactUnmounts(el)) return { reason: unmountReason(el) };
  // v4's `open` variant is `&:is([open], :popover-open, :open)`, so `not-open:` is a closed dialog or popover.
  if (el.tag === "dialog" || el.attrs.has("popover")) return "not-open:";
  if (el.attrs.has("hidden")) return "[&[hidden]]:";
  return {
    reason: `Nothing hides <${el.tag}> that Tailwind can target (no hidden, popover or <dialog>), so there is no exit to play. Ask the agent.`,
  };
}

/** `classes` with the enter written as `starting:` utilities and a transition that covers opacity and transform. */
export function writeTailwindEnter(
  classes: string,
  a: MotionAnimPatch,
): string {
  const kept = classes.split(/\s+/).filter((c) => c && !c.startsWith(STARTING));
  const cur = readTailwindMotion(classes).transition[0];
  const property =
    cur && (cur.property === "all" || cur.property === "default")
      ? cur.property
      : "default";
  let next = writeTailwindTransition(kept.join(" "), [
    {
      property,
      durationMs: a.duration,
      easing: a.easing,
      delayMs: a.delay ?? 0,
    },
  ]);
  next = `${next} ${tailwindStartingClasses(patchFrom(a)).join(" ")}`.trim();
  // A write of what is already there leaves the class list as it was.
  const before = readTailwindEnter(classes);
  const after = readTailwindEnter(next);
  const same =
    before.preset !== "none" &&
    JSON.stringify(before.from) === JSON.stringify(after.from) &&
    before.duration === after.duration &&
    before.easing === after.easing &&
    before.delay === after.delay &&
    sameTransitions(
      readTailwindMotion(classes).transition,
      readTailwindMotion(next).transition,
    );
  return same ? classes : next;
}

// ---------------------------------------------------------------------------------------------
// The element

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const LIBRARY_PROPS = new Set([
  "whileHover",
  "whileTap",
  "whileFocus",
  "whileInView",
  "animate",
  "initial",
  "exit",
  "variants",
  "layout",
]);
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
  const sf = ts.createSourceFile(
    loc.file,
    code,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(loc.file),
  );
  const el = findJsxElement(sf, loc.line, loc.column ?? 1);
  if (!el)
    throw new MotionError(
      "not-found",
      `No JSX element starts at ${src}; the file may have changed. Reload the app and try again.`,
    );
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const attrs = new Map<string, ts.JsxAttribute>();
  for (const p of open.attributes.properties)
    if (ts.isJsxAttribute(p)) attrs.set(p.name.getText(sf), p);
  return { loc, code, sf, tag: open.tagName.getText(sf), open, attrs };
}

function exprOf(attr: ts.JsxAttribute | undefined): ts.Expression | undefined {
  const init = attr?.initializer;
  if (!init) return undefined;
  return ts.isJsxExpression(init) ? init.expression : init;
}

const isLit = (
  n: ts.Node,
): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function propName(
  p: ts.ObjectLiteralElementLike,
  sf: ts.SourceFile,
): string | null {
  if (!ts.isPropertyAssignment(p)) return null;
  const n = p.name;
  return ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : n.getText(sf);
}

/** A JS animation library drives the element: which one, and what of its motion can be read. */
function libraryMotion(
  el: Located,
): {
  name: string;
  transition: MotionTransition[];
  enter?: MotionEnter;
  exit?: MotionExit;
} | null {
  const fromFramer =
    /^(?:motion|m)\.[a-z]/.test(el.tag) ||
    [...el.attrs.keys()].some((k) => LIBRARY_PROPS.has(k));
  const imports = el.sf.statements
    .filter(ts.isImportDeclaration)
    .map((d) =>
      ts.isStringLiteral(d.moduleSpecifier) ? d.moduleSpecifier.text : "",
    );
  const framer = imports.some(
    (m) =>
      m === "framer-motion" || m === "motion/react" || m.startsWith("motion/"),
  );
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
        if (name === "duration" && ts.isNumericLiteral(v))
          durationMs = Math.round(Number(v.text) * 1000);
        if (name === "delay" && ts.isNumericLiteral(v))
          delayMs = Math.round(Number(v.text) * 1000);
        if (name === "ease" && isLit(v))
          easing = v.text.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
        if (name === "type" && isLit(v) && v.text === "spring")
          easing = "spring";
      }
      transition.push({ property: "all", durationMs, easing, delayMs });
    }
    const why =
      "This animation is written with Framer Motion, which inspa reads but doesn't change yet. Edit it in code, or ask the agent.";
    const t0 = transition[0];
    const timing = t0
      ? { duration: t0.durationMs, easing: t0.easing, delay: t0.delayMs }
      : { duration: 0, easing: "ease", delay: 0 };
    const initial = framerFrom(el, "initial");
    const exit = framerFrom(el, "exit");
    return {
      name: "Framer Motion",
      transition,
      enter: initial
        ? {
            preset: presetOf(initial),
            from: initial,
            ...timing,
            writable: false,
            reason: why,
          }
        : unwritableEnter(why),
      exit: exit
        ? {
            preset: presetOf(exit),
            from: exit,
            ...timing,
            writable: false,
            supported: true,
            reason: why,
          }
        : { ...unsupportedExit(why), supported: true },
    };
  }
  if (
    imports.some(
      (m) => m === "gsap" || m.startsWith("gsap/") || m === "@gsap/react",
    )
  )
    return { name: "GSAP", transition: [] };
  return null;
}

function inlineStyle(el: Located): ts.ObjectLiteralExpression | null {
  const e = exprOf(el.attrs.get("style"));
  return e && ts.isObjectLiteralExpression(e) ? e : null;
}

function inlineTransition(
  el: Located,
  obj: ts.ObjectLiteralExpression,
): { node: ts.Expression | null; value: string } {
  for (const p of obj.properties) {
    if (propName(p, el.sf) === "transition" && ts.isPropertyAssignment(p)) {
      return {
        node: p.initializer,
        value: isLit(p.initializer) ? p.initializer.text : "",
      };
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
    return {
      literal: lits[lits.length - 1]!,
      text: lits.map((l) => l.text).join(" "),
    };
  }
  const access =
    ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)
      ? { obj: e.expression.text, key: e.name.text }
      : ts.isElementAccessExpression(e) &&
          ts.isIdentifier(e.expression) &&
          isLit(e.argumentExpression)
        ? { obj: e.expression.text, key: e.argumentExpression.text }
        : null;
  if (access) {
    for (const d of el.sf.statements) {
      if (!ts.isImportDeclaration(d) || !ts.isStringLiteral(d.moduleSpecifier))
        continue;
      if (
        d.importClause?.name?.text === access.obj &&
        /\.module\.css$/i.test(d.moduleSpecifier.text)
      ) {
        return {
          literal: null,
          text: access.key,
          module: { from: d.moduleSpecifier.text, key: access.key },
        };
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

async function cssTarget(
  root: string,
  el: Located,
  info: ClassInfo,
): Promise<CssTarget | null> {
  if (info.module) {
    const abs = path.resolve(path.dirname(el.loc.abs), info.module.from);
    const css = await readFile(abs, "utf8").catch(() => null);
    if (css === null) return null;
    const file = path
      .relative(path.resolve(root), abs)
      .split(path.sep)
      .join("/");
    return ruleFor(topLevelRules(css), `.${info.module.key}`)
      ? { file, abs, css, cls: info.module.key, module: true }
      : null;
  }
  const classes = [...new Set(info.text.split(/\s+/).filter(Boolean))];
  const found: CssTarget[] = [];
  for (const f of tokenSourceFiles(root)) {
    if (!/\.css$/i.test(f.rel) || /\.module\.css$/i.test(f.rel)) continue;
    if (!classes.some((c) => f.text.includes(`.${c}`))) continue;
    const rules = topLevelRules(f.text);
    for (const c of classes)
      if (ruleFor(rules, `.${c}`))
        found.push({
          file: f.rel,
          abs: f.abs,
          css: f.text,
          cls: c,
          module: false,
        });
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
    throw new MotionError(
      "ambiguous",
      `A class of <${el.tag}> has rules in more than one stylesheet, so which one to change isn't certain.`,
    );
  }
  return pick.sort(
    (a, b) => classes.indexOf(b.cls) - classes.indexOf(a.cls),
  )[0]!;
}

type Plan =
  | { system: "library"; read: MotionRead }
  | {
      system: "inline";
      read: MotionRead;
      el: Located;
      obj: ts.ObjectLiteralExpression;
    }
  | {
      system: "css" | "css-module";
      read: MotionRead;
      el: Located;
      target: CssTarget;
      hidden: HiddenState | null;
    }
  | {
      system: "tailwind";
      read: MotionRead;
      el: Located;
      info: ClassInfo;
      variant: string | null;
    }
  | { system: "none"; read: MotionRead };

async function plan(root: string, src: string): Promise<Plan> {
  const el = await locate(root, src);
  const at = `${el.loc.file}:${el.loc.line}`;
  const lib = libraryMotion(el);
  if (lib) {
    const why = `This motion is written with ${lib.name}, which inspa reads but doesn't change yet. Edit it in code, or ask the agent.`;
    return {
      system: "library",
      read: {
        transition: lib.transition,
        states: {},
        source: at,
        system: "library",
        writable: false,
        why,
        enter: lib.enter ?? unwritableEnter(why),
        exit: lib.exit ?? unsupportedExit(why),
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
      read: {
        transition: parseTransition(tr.value),
        states: {},
        source: at,
        system: "inline",
        writable: true,
        enter: unwritableEnter(
          `<${el.tag}> is styled inline, and an inline style can't hold @starting-style. Move its styles to a class first, or ask the agent.`,
        ),
        exit: unsupportedExit(
          `<${el.tag}> is styled inline, and an inline style can't hold its hidden state. Move its styles to a class first, or ask the agent.`,
        ),
      },
    };
  }
  const info = classInfo(el);
  if (info) {
    const target = await cssTarget(root, el, info);
    if (target) {
      const m = readCssMotion(target.css, target.cls)!;
      const system = target.module ? "css-module" : "css";
      const hidden = hiddenStateOf(el, target.css, target.cls);
      const exit =
        "reason" in hidden
          ? unsupportedExit(hidden.reason)
          : readCssExit(target.css, target.cls, hidden);
      return {
        system,
        el,
        target,
        hidden: "reason" in hidden ? null : hidden,
        read: {
          transition: m.transition,
          states: m.states,
          source: `${target.file}:${m.line}`,
          system,
          writable: true,
          enter: readCssEnter(target.css, target.cls),
          exit,
        },
      };
    }
    if (info.literal && detectTailwind(root)) {
      const m = readTailwindMotion(info.text);
      const variant = tailwindHiddenVariant(el);
      const exit =
        typeof variant === "string"
          ? readTailwindExit(info.text, variant)
          : unsupportedExit(variant.reason);
      return {
        system: "tailwind",
        el,
        info,
        variant: typeof variant === "string" ? variant : null,
        read: {
          ...m,
          source: at,
          system: "tailwind",
          writable: true,
          enter: readTailwindEnter(info.text),
          exit,
        },
      };
    }
  }
  const why = info
    ? `No stylesheet rule styles <${el.tag}> by one of its classes, so there's nowhere certain to write its motion. Ask the agent.`
    : `<${el.tag}> has no className or inline style to write its motion into. Ask the agent.`;
  return {
    system: "none",
    read: {
      transition: [],
      states: {},
      source: at,
      system: "none",
      writable: false,
      why,
      enter: unwritableEnter(why),
      exit: unsupportedExit(why),
    },
  };
}

/** The element's transition and states as its source says (GET /api/motion). */
export async function readMotion(
  root: string,
  src: string,
): Promise<MotionRead> {
  return (await plan(root, src)).read;
}

async function diffsOf(
  writes: Array<{ file: string; before: string; after: string }>,
): Promise<FileDiff[]> {
  const diffs: FileDiff[] = [];
  const dir = await mkdtemp(join(tmpdir(), "inspa-motion-diff-"));
  try {
    for (const w of writes) {
      try {
        diffs.push(
          await buildFileDiff(
            dir,
            w.file,
            Buffer.from(w.before),
            Buffer.from(w.after),
          ),
        );
      } catch {
        diffs.push({
          file: w.file,
          status: "modified",
          diff: "",
          added: 0,
          removed: 0,
        });
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return diffs;
}

/** Write the patch into the element's motion source (POST /api/motion). Throws {@link MotionError}; nothing is written on a refusal. */
export async function editMotion(
  root: string,
  req: MotionEditRequest,
): Promise<MotionEditResult> {
  validateMotionPatch(req.patch);
  const p = await plan(root, req.src);
  if (p.system === "library") throw new MotionError("library", p.read.why!);
  if (p.system === "none") throw new MotionError("no-rule", p.read.why!);
  const states = Object.entries(req.patch.states ?? {}).filter(
    ([, d]) => d?.length,
  );
  if (req.patch.enter && !p.read.enter.writable)
    throw new MotionError(
      "unsupported",
      p.read.enter.reason ?? "This element's enter can't be written.",
    );
  if (req.patch.exit && (!p.read.exit.supported || !p.read.exit.writable)) {
    throw new MotionError(
      "unsupported",
      p.read.exit.reason ?? "This element's exit can't be written.",
    );
  }

  if (p.system === "inline") {
    if (states.length) {
      throw new MotionError(
        "unsupported",
        `<${p.el.tag}> is styled inline, and an inline style can't hold hover, press or focus states. Move its styles to a class first, or ask the agent.`,
      );
    }
    const list = req.patch.transition ?? [];
    const cur = inlineTransition(p.el, p.obj);
    if (sameTransitions(parseTransition(cur.value), list))
      throw new MotionError("unchanged", "The transition is already that.");
    const code = p.el.code;
    let next: string;
    if (cur.node) {
      if (!isLit(cur.node))
        throw new MotionError(
          "unsupported",
          "The inline transition is computed, so it can't be changed for certain.",
        );
      const q = code[cur.node.getStart(p.el.sf)]!;
      const prop = cur.node.parent as ts.PropertyAssignment;
      next = list.length
        ? code.slice(0, cur.node.getStart(p.el.sf)) +
          q +
          formatTransition(list) +
          q +
          code.slice(cur.node.getEnd())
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
      if (!list.length)
        throw new MotionError("unchanged", "There's no transition to remove.");
      const close = p.obj.getEnd() - 1;
      const props = p.obj.properties;
      const sep = props.length ? (props.hasTrailingComma ? " " : ", ") : " ";
      const head = code.slice(0, close).replace(/\s*$/, "");
      next = `${head}${sep}transition: "${formatTransition(list)}" ${code.slice(close)}`;
    }
    commitSource(p.el.loc, next, true);
    const diffs = await diffsOf([
      { file: p.el.loc.file, before: code, after: next },
    ]);
    return {
      files: [p.el.loc.file],
      diffs,
      system: "inline",
      tag: p.el.tag,
      after: await readMotion(root, req.src),
    };
  }

  if (p.system === "tailwind") {
    const lit = p.info.literal!;
    let classes = lit.text;
    if (req.patch.transition)
      classes = writeTailwindTransition(classes, req.patch.transition);
    if (req.patch.enter) classes = writeTailwindEnter(classes, req.patch.enter);
    if (req.patch.exit && p.variant)
      classes = writeTailwindExit(classes, req.patch.exit, p.variant);
    if (states.length) {
      const theme = detectTailwind(root)?.theme ?? themeFrom([], 4);
      const variant: Record<MotionState, string> = {
        hover: "hover",
        active: "active",
        focusVisible: "focus-visible",
      };
      const changes = states.flatMap(([s, decls]) =>
        decls!.map((d) => ({
          prop: d.prop,
          value: d.value,
          state: variant[s as MotionState],
        })),
      );
      const r = rewriteClassList(classes, changes, theme);
      if (!r.ok) throw new MotionError("unsupported", r.error);
      classes = r.classes;
    }
    if (classes === lit.text)
      throw new MotionError("unchanged", "The motion is already that.");
    const code = p.el.code;
    const start = lit.getStart(p.el.sf) + 1;
    const next = code.slice(0, start) + classes + code.slice(lit.getEnd() - 1);
    commitSource(p.el.loc, next, true);
    const diffs = await diffsOf([
      { file: p.el.loc.file, before: code, after: next },
    ]);
    return {
      files: [p.el.loc.file],
      diffs,
      system: "tailwind",
      tag: p.el.tag,
      after: await readMotion(root, req.src),
    };
  }

  const t = p.target;
  let after =
    req.patch.transition || req.patch.states
      ? writeCssMotion(t.css, t.cls, req.patch)
      : t.css;
  if (req.patch.enter || req.patch.exit)
    after = writeCssEnterExit(after, t.cls, req.patch, p.hidden);
  if (after === t.css)
    throw new MotionError("unchanged", "The motion is already that.");
  assertInDesignerScope(root, [t.abs]);
  await writeFileAtomic(t.abs, after, "utf8");
  const diffs = await diffsOf([{ file: t.file, before: t.css, after }]);
  return {
    files: [t.file],
    diffs,
    system: p.system,
    tag: p.el.tag,
    after: await readMotion(root, req.src),
  };
}

/** The History / step line: `<button> transition 200ms ease-out, hover background (CSS)`. */
export function motionEditSummary(
  result: MotionEditResult,
  patch: MotionPatch,
): string {
  if ((patch.enter || patch.exit) && !patch.transition && !patch.states) {
    const which =
      patch.enter && patch.exit
        ? "enter and exit animations"
        : patch.enter
          ? "enter animation"
          : "exit animation";
    return `Changed ${which} on <${result.tag}>`;
  }
  const parts: string[] = [];
  if (patch.transition)
    parts.push(
      patch.transition.length
        ? `transition ${formatTransition(patch.transition).replace(/linear\([^)]*\)/g, "spring")}`
        : "no transition",
    );
  for (const s of MOTION_STATES) {
    const d = patch.states?.[s];
    if (d?.length)
      parts.push(
        `${s === "focusVisible" ? "focus" : s === "active" ? "press" : "hover"} ${d.map((x) => x.prop).join(", ")}`,
      );
  }
  const label = {
    css: "CSS",
    "css-module": "CSS module",
    tailwind: "Tailwind",
    inline: "inline style",
    library: "",
    none: "",
  }[result.system];
  return `<${result.tag}> ${parts.join(", ")} (${label})`;
}
