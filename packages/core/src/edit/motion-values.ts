/**
 * What the motion edits share (./motion.ts): the types, the presets and their values, and the `transition` and
 * `animation` shorthands. The two writers are ./motion-css.ts and ./motion-tailwind.ts.
 */
export interface MotionTransition {
  /** A CSS property (`background-color`, `all`); for Tailwind also `colors` and `default` (plain `transition`). */
  property: string;
  durationMs: number;
  /** A CSS easing (`ease-out`, `cubic-bezier(…)`, `linear(…)`, `var(--ease-out)`), or a spring (`spring.pick`). */
  easing: string;
  delayMs: number;
  /** `allow-discrete` lets `display` and `overlay` transition, so a closing element stays shown to the end. */
  behavior?: "allow-discrete";
}

export type MotionState = "hover" | "active" | "focusVisible";
export const MOTION_STATES: readonly MotionState[] = ["hover", "active", "focusVisible"];

export interface StyleDecl {
  prop: string;
  value: string;
}

export type MotionPreset = "fade" | "slide-up" | "slide-down" | "scale" | "pop";

/** The hidden end of an entrance or exit: the element's opacity and transform there. */
export interface MotionFrom {
  opacity?: number;
  transform?: string;
}

/** Where an entrance starts. "Slide up" moves up into place, so it starts below. */
export const MOTION_PRESETS: Readonly<Record<MotionPreset, MotionFrom>> = {
  fade: { opacity: 0 },
  "slide-up": { opacity: 0, transform: "translateY(16px)" },
  "slide-down": { opacity: 0, transform: "translateY(-16px)" },
  scale: { opacity: 0, transform: "scale(0.95)" },
  pop: { opacity: 0, transform: "scale(0.8)" },
};

/** Where an exit ends: "Slide up" leaves upwards. */
export const MOTION_EXIT_PRESETS: Readonly<Record<MotionPreset, MotionFrom>> = {
  ...MOTION_PRESETS,
  "slide-up": MOTION_PRESETS["slide-down"],
  "slide-down": MOTION_PRESETS["slide-up"],
};

export interface MotionEnter {
  /** `custom`: it moves, but not as one of the presets. */
  preset: MotionPreset | "custom" | "none";
  from: MotionFrom;
  duration: number;
  easing: string;
  delay: number;
  writable: boolean;
  /** Why it can't be written, in plain words. */
  reason?: string;
}

export interface MotionExit extends MotionEnter {
  /** False when nothing in the element's own code hides it (React removes it, or it never leaves): `reason` says why. */
  supported: boolean;
  /** The class that hides it, when one does: Replay puts it on for a moment. */
  hiddenClass?: string;
}

export type HoverPreset = "lift" | "grow" | "shrink" | "dim";
export const HOVER_PRESETS: readonly HoverPreset[] = ["lift", "grow", "shrink", "dim"];

export interface MotionHover {
  preset: HoverPreset | "custom" | "none";
  /** Something else changes on hover too (a colour, a shadow). */
  others: boolean;
}

/** An entrance or exit to write. Without a preset, the one that is there keeps its look and takes the timing. */
export interface MotionAnimPatch {
  preset?: MotionPreset | "custom";
  duration: number;
  easing: string;
  delay?: number;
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

export const NO_ANIM = { preset: "none" as const, from: {}, duration: 0, easing: "ease", delay: 0 };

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

export function isEasing(part: string): boolean {
  return NAMED_EASING.test(part) || EASING_FN.test(part);
}

/** `200ms` / `0.2s` → milliseconds; NaN when not a time. */
export function timeMs(part: string): number {
  const m = /^(-?\d*\.?\d+)(ms|s)$/i.exec(part);
  if (!m) return NaN;
  return m[2]!.toLowerCase() === "s" ? Math.round(Number(m[1]) * 1000) : Number(m[1]);
}

/** Split on `sep` outside parentheses. */
export function splitTop(value: string, sep: RegExp): string[] {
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
    return behavior ? { property, durationMs, easing, delayMs, behavior } : { property, durationMs, easing, delayMs };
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

export function sameTransitions(a: readonly MotionTransition[], b: readonly MotionTransition[]): boolean {
  const norm = (t: MotionTransition) =>
    [t.property, t.durationMs, (springEasing(t.easing)?.easing ?? t.easing).replace(/\s+/g, ""), t.delayMs, t.behavior ?? ""].join("|");
  return a.length === b.length && a.every((t, i) => norm(t) === norm(b[i]!));
}

export interface Animation {
  name: string;
  durationMs: number;
  easing: string;
  delayMs: number;
  /** It never ends (a spinner). */
  loops: boolean;
}

/** The first animation of an `animation` value; null for `none`. */
export function parseAnimation(value: string): Animation | null {
  const first = splitTop(value, /,/)[0];
  if (!first || first === "none") return null;
  const a: Animation = { name: "", durationMs: 0, easing: "ease", delayMs: 0, loops: false };
  let times = 0;
  for (const part of splitTop(first, /\s/)) {
    const t = timeMs(part);
    if (!Number.isNaN(t)) {
      if (times++ === 0) a.durationMs = t;
      else a.delayMs = t;
    } else if (isEasing(part)) a.easing = part;
    else if (part === "infinite") a.loops = true;
    else if (!/^(?:\d+|normal|reverse|alternate|alternate-reverse|none|forwards|backwards|both|running|paused)$/.test(part)) a.name = part;
  }
  return a;
}

/** `appear-fade 220ms ease-out 100ms backwards`: an entrance holds its start through the delay, an exit its end. */
export function formatAnimation(name: string, a: MotionAnimPatch, kind: "enter" | "exit"): string {
  const easing = springEasing(a.easing)?.easing ?? a.easing;
  return [name, `${a.duration}ms`, easing, a.delay ? `${a.delay}ms` : "", kind === "enter" ? "backwards" : "forwards"].filter(Boolean).join(" ");
}

function normTransform(v: string): string {
  return v
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/(^|[^\d])0\./g, "$1.");
}

/** The preset `from` is exactly, else `custom`. */
export function presetOf(from: MotionFrom, kind: "enter" | "exit" = "enter"): MotionPreset | "custom" {
  for (const [name, p] of Object.entries(kind === "enter" ? MOTION_PRESETS : MOTION_EXIT_PRESETS) as Array<[MotionPreset, MotionFrom]>)
    if (p.opacity === from.opacity && normTransform(p.transform ?? "") === normTransform(from.transform ?? "")) return name;
  return "custom";
}

/** A keyframe's or a hidden state's opacity and movement, whichever property says it. */
export function fromDecls(decls: readonly StyleDecl[]): MotionFrom {
  const last = (prop: string) => [...decls].reverse().find((d) => d.prop === prop)?.value;
  const from: MotionFrom = {};
  const opacity = last("opacity");
  if (opacity !== undefined && Number.isFinite(Number(opacity))) from.opacity = Number(opacity);
  const move: string[] = [];
  const transform = last("transform");
  if (transform && transform !== "none") move.push(transform);
  const translate = last("translate");
  if (translate && translate !== "none") {
    const [x = "0", y = "0"] = splitTop(translate, /\s/);
    if (parseFloat(x) !== 0) move.push(`translateX(${x})`);
    if (parseFloat(y) !== 0) move.push(`translateY(${y})`);
  }
  const scale = last("scale");
  if (scale && scale !== "none") move.push(`scale(${scale})`);
  if (move.length) from.transform = move.join(" ");
  return from;
}

/**
 * `from` as declarations. `translate` and `scale` add to whatever the element's own `transform` does (centring, say);
 * with `transform`, to its own `translate` (Tailwind 4 centres with that one).
 */
export function declsOf(from: MotionFrom, via: "translate" | "transform" = "translate"): StyleDecl[] {
  const out: StyleDecl[] = [];
  if (from.opacity !== undefined) out.push({ prop: "opacity", value: String(from.opacity) });
  if (!from.transform) return out;
  const y = /^translateY\(([^)]+)\)$/.exec(from.transform)?.[1];
  const k = /^scale\(([^)]+)\)$/.exec(from.transform)?.[1];
  if (via === "translate" && y) out.push({ prop: "translate", value: `0 ${y}` });
  else if (via === "translate" && k) out.push({ prop: "scale", value: k });
  else out.push({ prop: "transform", value: from.transform });
  return out;
}

/** The names Inspa gives its keyframes. */
export const keyframesName = (kind: "enter" | "exit", preset: MotionPreset): string => `${kind === "enter" ? "appear" : "leave"}-${preset}`;

export function keyframesBlock(name: string, kind: "enter" | "exit", from: MotionFrom, via?: "translate" | "transform"): string {
  const lines = declsOf(from, via).map((d) => `    ${d.prop}: ${d.value};`);
  return `@keyframes ${name} {\n  ${kind === "enter" ? "from" : "to"} {\n${lines.join("\n")}\n  }\n}`;
}

/** The start (or end) of `@keyframes name` in `css`; null when it isn't there. */
export function readKeyframes(css: string, name: string): MotionFrom | null {
  const m = new RegExp(`@keyframes\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{\\s*(?:from|to|0%|100%)\\s*\\{([^{}]*)\\}`).exec(css);
  return m
    ? fromDecls(
        m[1]!.split(";").flatMap((d) => (d.includes(":") ? [{ prop: d.slice(0, d.indexOf(":")).trim(), value: d.slice(d.indexOf(":") + 1).trim() }] : [])),
      )
    : null;
}

/** `css` with Inspa's own keyframes that nothing in it plays taken out (`only` that one). */
export function dropUnusedKeyframes(css: string, only?: string): string {
  let out = css;
  for (const [, name] of css.matchAll(/@keyframes\s+((?:appear|leave)-[\w-]+)/g)) {
    if (only && name !== only) continue;
    if ((out.match(new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "g"))?.length ?? 0) > 1) continue;
    out = out.replace(new RegExp(`\\n*@keyframes\\s+${name}\\s*\\{(?:[^{}]*\\{[^{}]*\\})*[^{}]*\\}`), "");
  }
  return out;
}
