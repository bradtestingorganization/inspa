/**
 * MO-1 (#1507, master doc › Product plan › PM-Specs-MO): the Motion section's pure parts. Easing presets (POL-Motion's
 * tokens and springs, which the daemon writes as their `linear()` approximation), the curve the section draws, the
 * transition and state patches it sends to `POST /api/motion`, and the state names the overlay forces.
 */
import type {
  MotionAnim,
  MotionAnimPatch,
  MotionAnimPreset,
  MotionDecl,
  MotionInfo,
  MotionPatch,
  MotionState,
  MotionTransition,
} from "./commands.js";

export interface EasingPreset {
  id: string;
  label: string;
  /** What is written: a CSS easing, or a POL-Motion spring name the daemon turns into `linear()`. */
  value: string;
}

/** The presets, in the menu's order. POL-Motion's own curves first, then CSS's keywords, then the springs. */
export const EASING_PRESETS: readonly EasingPreset[] = [
  { id: "ease-out", label: "Ease out", value: "ease-out" },
  { id: "ease-in-out", label: "Ease in out", value: "ease-in-out" },
  { id: "ease-in", label: "Ease in", value: "ease-in" },
  { id: "ease", label: "Ease", value: "ease" },
  { id: "linear", label: "Linear", value: "linear" },
  { id: "snappy", label: "Snappy", value: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
  { id: "exit", label: "Exit", value: "cubic-bezier(0.4, 0, 1, 1)" },
  { id: "spring.pick", label: "Spring", value: "spring.pick" },
  { id: "spring.cursor", label: "Spring, quick", value: "spring.cursor" },
  { id: "spring.camera", label: "Spring, soft", value: "spring.camera" },
];

/** The properties a transition can name. Tailwind's own groups only where the project uses it. */
export function transitionProperties(system: MotionInfo["system"]): readonly string[] {
  const css = ["all", "background-color", "color", "opacity", "transform", "box-shadow", "border-color"];
  return system === "tailwind" ? ["colors", "default", ...css] : css;
}

/** A new transition when there is none: POL-Motion's 140 ms ease-out on everything. */
export const DEFAULT_TRANSITION: MotionTransition = {
  property: "all",
  durationMs: 140,
  easing: "ease-out",
  delayMs: 0,
};

/** The states, in the pins' order, with the words the section uses (Terms: "press", not "active"). */
export const MOTION_STATES: ReadonlyArray<{
  id: MotionState;
  label: string;
  forced: "hover" | "active" | "focus-visible";
}> = [
  { id: "hover", label: "Hover", forced: "hover" },
  { id: "active", label: "Press", forced: "active" },
  { id: "focusVisible", label: "Focus", forced: "focus-visible" },
];

/** The style rows each state offers: the CSS property, its label and a placeholder. */
export const STATE_PROPS: ReadonlyArray<{
  prop: string;
  label: string;
  name: string;
  placeholder: string;
}> = [
  {
    prop: "background-color",
    label: "Fill",
    name: "Fill",
    placeholder: "var(--color-accent)",
  },
  {
    prop: "color",
    label: "Text",
    name: "Text colour",
    placeholder: "var(--color-text)",
  },
  { prop: "scale", label: "Scale", name: "Scale", placeholder: "0.97" },
  { prop: "opacity", label: "Op", name: "Opacity", placeholder: "0.8" },
];

/** A preset's label for an easing as the source says it, else the easing itself ("cubic-bezier(…)"). */
export function easingLabel(easing: string): string {
  const norm = (s: string) => s.replace(/\s+/g, "").replace(/(^|[,(])0\./g, "$1.");
  const hit = EASING_PRESETS.find((p) => norm(p.value) === norm(easing));
  if (hit) return hit.label;
  if (/^linear\(/.test(easing)) return "Spring";
  return easing;
}

/** CSS's named curves as cubic-bezier control points. */
const NAMED: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
  linear: [0, 0, 1, 1],
};

const SPRINGS: Record<string, { stiffness: number; damping: number }> = {
  "spring.camera": { stiffness: 260, damping: 32 },
  "spring.cursor": { stiffness: 500, damping: 40 },
  "spring.pick": { stiffness: 320, damping: 30 },
};

/** The curve's control points, or null when it isn't a bezier (a spring, `linear(…)`, a variable). */
export function bezierOf(easing: string): [number, number, number, number] | null {
  const named = NAMED[easing.trim()];
  if (named) return named;
  const m = /^cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)$/.exec(easing.trim());
  if (!m) return null;
  const n = m.slice(1).map(Number) as [number, number, number, number];
  return n.every(Number.isFinite) ? n : null;
}

/** A spring's progress over its settle time, sampled (mass 1, from 0 to 1). */
export function springSamples(name: string, n = 24): number[] | null {
  const s = SPRINGS[name];
  if (!s) return null;
  const dt = 1 / 240;
  let x = 0;
  let v = 0;
  const raw: number[] = [0];
  for (let t = 0; t < 3; t += dt) {
    const a = -s.stiffness * (x - 1) - s.damping * v;
    v += a * dt;
    x += v * dt;
    raw.push(x);
  }
  // Settled: the last time it is more than 0.1% away from the end.
  let end = raw.length - 1;
  while (end > 1 && Math.abs(raw[end]! - 1) < 0.001) end--;
  return Array.from({ length: n + 1 }, (_, i) => raw[Math.round((i / n) * end)]!);
}

/**
 * The curve as an SVG path in a `w`×`h` box (y up), for the section's curve preview. Unknown easings (a variable,
 * `linear(…)` written by hand) draw a straight line: the preview never guesses.
 */
export function curvePath(easing: string, w = 120, h = 64): string {
  const px = (x: number) => (x * w).toFixed(1);
  const py = (y: number) => (h - y * h).toFixed(1);
  const b = bezierOf(easing);
  if (b) return `M0 ${py(0)} C${px(b[0])} ${py(b[1])} ${px(b[2])} ${py(b[3])} ${px(1)} ${py(1)}`;
  const samples = springSamples(easing.trim());
  if (samples) return samples.map((y, i) => `${i ? "L" : "M"}${px(i / (samples.length - 1))} ${py(y)}`).join(" ");
  return `M0 ${py(0)} L${px(1)} ${py(1)}`;
}

/** The first transition's fields after an edit; the rest of the list stays as the source has it. */
export function transitionPatch(current: readonly MotionTransition[], edit: Partial<MotionTransition>): MotionPatch {
  const first = { ...(current[0] ?? DEFAULT_TRANSITION), ...edit };
  return { transition: [first, ...current.slice(1)] };
}

/** One state's declaration set (or removed, with `""`). Nothing else in the state changes. */
export function statePatch(state: MotionState, prop: string, value: string): MotionPatch {
  return { states: { [state]: [{ prop, value: value.trim() }] } };
}

/** A state's value for `prop` as the source has it ("" when it doesn't set it). A Tailwind read has no CSS rows. */
export function stateValue(info: MotionInfo, state: MotionState, prop: string): string {
  return (info.states[state] ?? []).find((d) => d.prop === prop)?.value ?? "";
}

/** A Tailwind state's utilities as read (`hover:bg-blue-500`), to list under the pin. */
export function stateClasses(info: MotionInfo, state: MotionState): string[] {
  return (info.states[state] ?? []).filter((d: MotionDecl) => d.prop === "class").map((d) => d.value);
}

/** Milliseconds from what was typed ("200", "200ms", "0.2s"); null when it isn't a time. */
export function parseMs(text: string): number | null {
  const m = /^\s*(\d*\.?\d+)\s*(ms|s)?\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "s" ? 1000 : 1);
  return Number.isFinite(n) && n <= 60_000 ? Math.round(n) : null;
}

/** The section's folded summary: "200 ms · Ease out", "No motion". */
export function motionSummary(info: MotionInfo | null): string {
  const t = info?.transition[0];
  if (!t) return info && Object.keys(info.states).length ? "States" : "No motion";
  return `${t.durationMs} ms · ${easingLabel(t.easing)}`;
}

/**
 * Reduced motion (PM-Specs-MO, POL-Motion "Reduced motion keeps the meaning and drops the movement"): what a visitor who
 * asks for less motion sees. Transform and scale changes are movement; colour and opacity keep the meaning.
 */
export function reducedNote(info: MotionInfo): string | null {
  const moves = [info.transition.some((t) => /transform|scale/.test(t.property))]
    .concat(Object.values(info.states).flatMap((ds) => (ds ?? []).map((d) => d.prop === "scale" || d.prop === "transform")))
    .some(Boolean);
  return moves ? "Moves on screen: offer people who reduce motion a fade instead." : null;
}

/** MO-3 (#1754): the Enter and Exit rows' presets, in the menu's order (POL-Motion's own). */
export const ANIM_PRESETS: ReadonlyArray<{ id: MotionAnimPreset; label: string }> = [
  { id: "none", label: "None" },
  { id: "fade", label: "Fade" },
  { id: "rise", label: "Rise" },
  { id: "scale", label: "Scale" },
  { id: "custom", label: "Custom" },
];

/** MO-3: a new enter or exit's timing: POL-Motion's 220 ms ease-out for an enter, its exit curve, shorter, for an exit. */
export function defaultAnim(kind: "enter" | "exit"): Pick<MotionAnimPatch, "duration" | "easing" | "delay"> {
  return kind === "enter"
    ? { duration: 220, easing: "ease-out", delay: 0 }
    : { duration: 160, easing: "cubic-bezier(0.4, 0, 1, 1)", delay: 0 };
}

/** MO-3: the row folds to its preset menu when there is no animation (None). */
export function animFolded(anim: MotionAnim | undefined): boolean {
  return !anim || anim.preset === "none";
}

/** MO-3: why the Exit row can't be set, in one line, or null when it can. */
export function exitBlockedReason(exit: MotionInfo["exit"]): string | null {
  if (!exit) return null;
  if (!exit.supported) return exit.reason || "This element is removed by React; exit needs a CSS-hidden state";
  return null;
}

/** MO-3: why an Enter or Exit row is read-only (Framer Motion, GSAP, inline style), or null when it writes. */
export function animReadOnlyReason(info: MotionInfo, anim: MotionAnim | undefined): string | null {
  if (!info.writable) return info.why || anim?.reason || "This motion can't be written here";
  if (anim && !anim.writable) return anim.reason || "This animation can't be written here";
  return null;
}

/**
 * MO-3: the patch an Enter or Exit edit sends. A preset pick keeps the row's timing (or POL-Motion's default for a new
 * one); a timing edit keeps the preset (custom keeps its `from`). Null for None: the contract has no removal yet.
 */
export function animPatch(
  kind: "enter" | "exit",
  current: MotionAnim | undefined,
  edit: { preset?: MotionAnimPreset; duration?: number; easing?: string; delay?: number; from?: MotionAnim["from"] },
): MotionPatch | null {
  const base = animFolded(current) ? defaultAnim(kind) : { duration: current!.duration, easing: current!.easing, delay: current!.delay };
  const preset = edit.preset ?? current?.preset ?? "none";
  if (preset === "none") return null;
  const anim: MotionAnimPatch = {
    duration: edit.duration ?? base.duration,
    easing: edit.easing ?? base.easing,
    delay: edit.delay ?? base.delay ?? 0,
  };
  if (preset === "custom") anim.from = edit.from ?? current?.from ?? { opacity: 0 };
  else anim.preset = preset;
  return { [kind]: anim };
}

/** MO-3: what Replay says under reduced motion (it shows the end state at once). */
export const REDUCED_REPLAY_NOTE = "Reduced motion is on";
