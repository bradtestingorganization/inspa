/**
 * An element's motion in a Tailwind class list (./motion.ts):
 *
 *   transition duration-200 ease-out
 *   motion-safe:animate-[appear-slide-up_400ms_ease-out_backwards]        its keyframes sit in the app's stylesheet
 *   motion-safe:animate-[enter_400ms_ease-out_backwards] motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-4
 *                                                                         with tw-animate-css, which has its own
 *   motion-safe:hover:-translate-y-0.5
 *   motion-safe:not-open:transition-all motion-safe:not-open:opacity-0 …  how a <dialog> or popover leaves
 *
 * `motion-safe:` keeps whatever moves away from people who asked for less motion. Where a component already has its own
 * condition (`data-[state=open]:animate-in`), that one is kept.
 */
import {
  type HoverPreset,
  type MotionAnimPatch,
  type MotionEnter,
  type MotionExit,
  type MotionFrom,
  type MotionHover,
  type MotionPreset,
  type MotionState,
  type MotionTransition,
  type StyleDecl,
  formatAnimation,
  keyframesName,
  MOTION_EXIT_PRESETS,
  MOTION_PRESETS,
  MotionError,
  NO_ANIM,
  parseAnimation,
  presetOf,
  sameTransitions,
  springEasing,
  timeMs,
} from "./motion-values.js";

export const TW_PROPERTY: Record<string, string> = {
  transition: "default",
  "transition-all": "all",
  "transition-colors": "colors",
  "transition-opacity": "opacity",
  "transition-shadow": "box-shadow",
  "transition-transform": "transform",
  "transition-none": "none",
};
const TW_EASE: Record<string, string> = { "ease-linear": "linear", "ease-in": "ease-in", "ease-out": "ease-out", "ease-in-out": "ease-in-out" };
/** What Tailwind's `ease-in`, `ease-out` and `ease-in-out` draw, so a value read elsewhere finds its class. */
const TW_DEFAULT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";
const TW_STATE: Record<string, MotionState> = { "hover:": "hover", "active:": "active", "focus-visible:": "focusVisible" };

const SAFE = "motion-safe:";
const words = (classes: string) => classes.split(/\s+/).filter(Boolean);
const unbracket = (v: string) => v.replace(/_/g, " ");
const bracket = (v: string) => v.replace(/,\s+/g, ",").replace(/\s+/g, "_");

function isMotionUtility(cls: string): boolean {
  return cls in TW_PROPERTY || /^(?:duration|delay)-(?:\d+|\[[^\]]+\])$/.test(cls) || /^ease-(?:linear|in|out|in-out|\[[^\]]+\])$/.test(cls);
}

/** The transition a class list says; undefined when it says nothing about one. */
export function readTailwindTransition(classes: string): MotionTransition[] | undefined {
  let property: string | null = null;
  let durationMs = 150;
  let easing = TW_DEFAULT_EASE;
  let delayMs = 0;
  for (const cls of words(classes)) {
    if (cls.replace(/\[[^\]]*\]/g, "").includes(":")) continue;
    if (cls in TW_PROPERTY) property = TW_PROPERTY[cls]!;
    let m: RegExpExecArray | null;
    if ((m = /^duration-(\d+)$/.exec(cls))) durationMs = Number(m[1]);
    else if ((m = /^duration-\[([^\]]+)\]$/.exec(cls))) durationMs = timeMs(m[1]!) || durationMs;
    else if ((m = /^delay-(\d+)$/.exec(cls))) delayMs = Number(m[1]);
    else if ((m = /^delay-\[([^\]]+)\]$/.exec(cls))) delayMs = timeMs(m[1]!) || delayMs;
    else if (cls in TW_EASE) easing = TW_EASE[cls]!;
    else if ((m = /^ease-\[([^\]]+)\]$/.exec(cls))) easing = unbracket(m[1]!);
  }
  if (!property) return undefined;
  return property === "none" ? [] : [{ property, durationMs, easing, delayMs }];
}

export function readTailwindStates(classes: string): Partial<Record<MotionState, StyleDecl[]>> {
  const states: Partial<Record<MotionState, StyleDecl[]>> = {};
  for (const cls of words(classes)) {
    const variant = Object.keys(TW_STATE).find((v) => cls.startsWith(v) && !cls.slice(v.length).includes(":"));
    if (variant) (states[TW_STATE[variant]!] ??= []).push({ prop: "class", value: cls.slice(variant.length) });
  }
  return states;
}

function easeClass(easing: string): string {
  const named = Object.entries(TW_EASE).find(([, v]) => v === easing)?.[0];
  return named ?? `ease-[${bracket(springEasing(easing)?.easing ?? easing)}]`;
}

/** The Tailwind utilities for one transition. */
export function tailwindTransitionClasses(t: MotionTransition): string[] {
  const prop = Object.entries(TW_PROPERTY).find(([, v]) => v === t.property)?.[0];
  if (!prop) throw new MotionError("unsupported", `Tailwind has no transition utility for ${t.property}.`);
  return [prop, `duration-${t.durationMs}`, ...(t.easing === TW_DEFAULT_EASE ? [] : [easeClass(t.easing)]), ...(t.delayMs ? [`delay-${t.delayMs}`] : [])];
}

/** `classes` with the transition written as utilities, where the old ones were. `keepNone`: "none" has to be said. */
export function writeTailwindTransition(classes: string, list: readonly MotionTransition[], keepNone = false): string {
  if (list.length > 1) throw new MotionError("unsupported", "Tailwind writes one transition per element; this one would need several.");
  const cur = readTailwindTransition(classes);
  if (cur ? sameTransitions(cur, list) : !list.length && !keepNone) return classes;
  const next = list.length ? tailwindTransitionClasses(list[0]!) : keepNone ? ["transition-none"] : [];
  const old = words(classes);
  const at = old.findIndex(isMotionUtility);
  const kept = old.filter((c) => !isMotionUtility(c));
  kept.splice(at < 0 ? kept.length : at, 0, ...next);
  return kept.join(" ");
}

// ---------------------------------------------------------------------------------------------
// Entrances and exits

export interface TailwindSetup {
  version: 3 | 4;
  /** The app has tw-animate-css: its `enter` and `exit` keyframes take their values from classes. */
  library: boolean;
}

/** How an exit plays: a state the component marks (`data-[state=closed]:`), or a hidden state CSS can see. */
export type TailwindExitVia = { kind: "state"; prefix: string } | { kind: "hidden"; prefix: string };

const animates = (kind: "enter" | "exit") =>
  kind === "enter" ? /^animate-(?:in|\[(?:enter|appear-[\w-]+)_[^\]]*\])$/ : /^animate-(?:out|\[(?:exit|leave-[\w-]+)_[^\]]*\])$/;

/** `data-[state=open]:animate-in` → [`data-[state=open]:`, `animate-in`]. */
function split(cls: string): [string, string] {
  let depth = 0;
  let at = 0;
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] === "[") depth++;
    else if (cls[i] === "]") depth--;
    else if (cls[i] === ":" && !depth) at = i + 1;
  }
  return [cls.slice(0, at), cls.slice(at)];
}

/** The class that plays the entrance (or exit), with its condition. */
function player(classes: string, kind: "enter" | "exit"): [string, string] | null {
  const own = words(classes)
    .map(split)
    .find(([, u]) => animates(kind).test(u));
  if (own || kind === "exit") return own ?? null;
  // An animation of the app's own (`animate-fade-up`, `animate-spin`).
  return (
    words(classes)
      .map(split)
      .find(([p, u]) => /^animate-(?!none$|out$|\[(?:exit|leave-))/.test(u) && (!p || p === SAFE)) ?? null
  );
}

/** The condition a component closes under, when its classes name one. */
export function stateExitPrefix(classes: string): string | null {
  const out = player(classes, "exit");
  if (out) return out[0];
  const open = player(classes, "enter")?.[0] ?? "";
  if (/data-\[state=open\]:|data-open:/.test(open)) return open.replace("data-[state=open]:", "data-[state=closed]:").replace("data-open:", "data-closed:");
  return null;
}

/** What `prefix`ed utilities of the library say (`fade-in-0`, `slide-in-from-bottom-4`, `zoom-in-95`). */
function libraryFrom(classes: string, prefix: string, kind: "enter" | "exit"): MotionFrom {
  const dir = kind === "enter" ? "in" : "out";
  const from: MotionFrom = {};
  const move: string[] = [];
  for (const cls of words(classes)) {
    if (!cls.startsWith(prefix)) continue;
    const u = cls.slice(prefix.length);
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^fade-${dir}(?:-(\\d+))?$`).exec(u))) from.opacity = Number(m[1] ?? 0) / 100;
    else if ((m = new RegExp(`^zoom-${dir}-(\\d+)$`).exec(u))) move.push(`scale(${Number(m[1]) / 100})`);
    else if ((m = new RegExp(`^slide-${dir}-(?:from|to)-(top|bottom|left|right)-(.+)$`).exec(u))) {
      const n = /^[\d.]+$/.test(m[2]!) ? `${Number(m[2]) * 4}px` : unbracket(m[2]!.replace(/^\[|\]$/g, ""));
      const minus = m[1] === "top" || m[1] === "left" ? "-" : "";
      move.push(`translate${m[1] === "top" || m[1] === "bottom" ? "Y" : "X"}(${minus}${n})`);
    }
  }
  if (move.length) from.transform = move.join(" ");
  return from;
}

/** `from` in the library's utilities. */
function libraryClasses(from: MotionFrom, kind: "enter" | "exit"): string[] {
  const dir = kind === "enter" ? "in" : "out";
  const out = [`fade-${dir}-${Math.round((from.opacity ?? 1) * 100)}`];
  const y = /^translateY\((-?)([\d.]+)px\)$/.exec(from.transform ?? "");
  const k = /^scale\(([\d.]+)\)$/.exec(from.transform ?? "");
  if (y) out.push(`slide-${dir}-${kind === "enter" ? "from" : "to"}-${y[1] ? "top" : "bottom"}-${Number(y[2]) / 4}`);
  if (k) out.push(`zoom-${dir}-${Math.round(Number(k[1]) * 100)}`);
  return out;
}

const isLibraryFrom = (u: string, kind: "enter" | "exit") => new RegExp(`^(?:fade|zoom|slide|spin|blur)-${kind === "enter" ? "in" : "out"}(?:-|$)`).test(u);
const isAnimationTiming = (u: string) => /^(?:animation-duration|animation-delay|fill-mode|duration|delay|ease)-/.test(u);

function readAnimation(
  classes: string,
  kind: "enter" | "exit",
  keyframes: (name: string) => MotionFrom | null,
): (Omit<MotionEnter, "writable" | "reason"> & { loops?: boolean }) | null {
  const p = player(classes, kind);
  if (!p) return null;
  const [prefix, u] = p;
  if (/^animate-(?:spin|ping|pulse|bounce)$/.test(u)) return { ...NO_ANIM, preset: "custom", loops: true };
  const arbitrary = /^animate-\[(.+)\]$/.exec(u);
  const a = arbitrary ? parseAnimation(unbracket(arbitrary[1]!)) : null;
  if (a?.loops) return { ...NO_ANIM, preset: "custom", loops: true };
  if (a && a.name !== "enter" && a.name !== "exit") {
    const from = keyframes(a.name) ?? {};
    return { preset: Object.keys(from).length ? presetOf(from, kind) : "custom", from, duration: a.durationMs, easing: a.easing, delay: a.delayMs };
  }
  if (!a && u !== "animate-in" && u !== "animate-out") return { ...NO_ANIM, preset: "custom" };
  const from = libraryFrom(classes, prefix, kind);
  const last = (re: RegExp) =>
    words(classes)
      .map((c) => (c.startsWith(prefix) ? re.exec(c.slice(prefix.length)) : null))
      .filter(Boolean)
      .at(-1)?.[1];
  const base = readTailwindTransition(`transition ${classes}`)![0]!;
  return {
    preset: presetOf(from, kind),
    from,
    duration: a?.durationMs ?? Number(last(/^(?:animation-)?duration-(\d+)$/) ?? base.durationMs),
    easing: a?.easing ?? (words(classes).some((c) => c.startsWith("ease-")) ? base.easing : "ease"),
    delay: a?.delayMs ?? base.delayMs,
  };
}

export function readTailwindEnter(
  classes: string,
  keyframes: (name: string) => MotionFrom | null,
): (Omit<MotionEnter, "writable" | "reason"> & { loops?: boolean }) | undefined {
  const a = readAnimation(classes, "enter", keyframes);
  if (a) return a;
  if (words(classes).includes("animate-none")) return { ...NO_ANIM };
  const from = utilitiesFrom(classes, "starting:");
  if (!Object.keys(from).length) return undefined;
  const t = readTailwindTransition(classes)?.[0];
  return { preset: presetOf(from), from, duration: t?.durationMs ?? 0, easing: t?.easing ?? "ease", delay: t?.delayMs ?? 0 };
}

export interface ClassWrite {
  classes: string;
  /** Keyframes the class names, to be in the app's stylesheet. */
  keyframes?: { name: string; from: MotionFrom };
}

/** The timing alone was sent: the look stays as it is. */
const custom = (a: MotionAnimPatch) => a.preset === undefined || a.preset === "custom";

function writeAnimation(classes: string, kind: "enter" | "exit", prefix: string, a: MotionAnimPatch | null, setup: TailwindSetup): ClassWrite {
  const p = player(classes, kind);
  const old = p?.[0] ?? prefix;
  const kept = words(classes).filter((c) => {
    if (p && c === p.join("")) return false;
    if (kind === "enter" && (c.startsWith("starting:") || c === "animate-none")) return false;
    if (!c.startsWith(old)) return true;
    const u = c.slice(old.length);
    return !(isLibraryFrom(u, kind) || (old && isAnimationTiming(u)));
  });
  if (!a) return { classes: kept.join(" ") };
  let name = setup.library ? (kind === "enter" ? "enter" : "exit") : "";
  let look: string[] = [];
  let keyframes: ClassWrite["keyframes"];
  if (custom(a)) {
    const arbitrary = p && /^animate-\[([a-zA-Z0-9-]+)_/.exec(p[1])?.[1];
    if (!arbitrary && p?.[1] !== "animate-in" && p?.[1] !== "animate-out")
      throw new MotionError("unsupported", "This motion is written in its own way, so its timing can't be changed by hand.");
    name = arbitrary || (kind === "enter" ? "enter" : "exit");
    look = words(classes).filter((c) => c.startsWith(old) && isLibraryFrom(c.slice(old.length), kind));
  } else {
    const preset = a.preset as MotionPreset;
    const from = (kind === "enter" ? MOTION_PRESETS : MOTION_EXIT_PRESETS)[preset];
    if (setup.library) look = libraryClasses(from, kind).map((u) => old + u);
    else {
      name = keyframesName(kind, preset);
      keyframes = { name, from };
    }
  }
  const play = `${old}animate-[${bracket(formatAnimation(name, a, kind))}]`;
  return { classes: [...kept, play, ...look].join(" "), ...(keyframes ? { keyframes } : {}) };
}

export function writeTailwindEnter(classes: string, a: MotionAnimPatch | null, setup: TailwindSetup, keepNone = false): ClassWrite {
  const w = writeAnimation(classes, "enter", SAFE, a, setup);
  return a || !keepNone ? w : { classes: `${w.classes} animate-none`.trim() };
}

/** The opacity and movement plain utilities say under `prefix`. */
function utilitiesFrom(classes: string, prefix: string): MotionFrom {
  const from: MotionFrom = {};
  const move: string[] = [];
  for (const cls of words(classes)) {
    if (!cls.startsWith(prefix)) continue;
    const u = cls.slice(prefix.length);
    let m: RegExpExecArray | null;
    if ((m = /^opacity-(\d+)$/.exec(u))) from.opacity = Number(m[1]) / 100;
    else if ((m = /^(-?)translate-y-([\d.]+)$/.exec(u))) move.push(`translateY(${m[1]}${Number(m[2]) * 4}px)`);
    else if ((m = /^(-?)translate-x-([\d.]+)$/.exec(u))) move.push(`translateX(${m[1]}${Number(m[2]) * 4}px)`);
    else if ((m = /^scale-(\d+)$/.exec(u))) move.push(`scale(${Number(m[1]) / 100})`);
  }
  if (move.length) from.transform = move.join(" ");
  return from;
}

/** `from` in plain utilities. Tailwind 3 has no `scale-80`. */
function utilities(from: MotionFrom): string[] {
  const out = [`opacity-${Math.round((from.opacity ?? 1) * 100)}`];
  const y = /^translateY\((-?)([\d.]+)px\)$/.exec(from.transform ?? "");
  const k = /^scale\(([\d.]+)\)$/.exec(from.transform ?? "");
  if (y) out.push(`${y[1]}translate-y-${Number(y[2]) / 4}`);
  if (k) out.push(`scale-${[0, 50, 75, 90, 95].includes(Number(k[1]) * 100) ? Number(k[1]) * 100 : `[${k[1]}]`}`);
  return out;
}

const DISCRETE = /^(?:transition-discrete|\[transition-behavior:allow-discrete\])$/;

export function readTailwindExit(
  classes: string,
  via: TailwindExitVia,
  keyframes: (name: string) => MotionFrom | null,
): Omit<MotionExit, "writable" | "supported" | "reason"> | undefined {
  if (via.kind === "state") return readAnimation(classes, "exit", keyframes) ?? undefined;
  const prefix = [SAFE + via.prefix, via.prefix].find((p) => words(classes).some((c) => c.startsWith(p) && DISCRETE.test(c.slice(p.length))));
  if (!prefix) return undefined;
  const from = utilitiesFrom(classes, prefix);
  const scaled = words(classes)
    .map((c) => (c.startsWith(prefix) ? /^scale-\[([\d.]+)\]$/.exec(c.slice(prefix.length)) : null))
    .find(Boolean);
  if (scaled) from.transform = `scale(${scaled[1]})`;
  if (!Object.keys(from).length) return undefined;
  const own = words(classes)
    .filter((c) => c.startsWith(prefix))
    .map((c) => c.slice(prefix.length));
  const t = readTailwindTransition(own.join(" "))?.[0];
  return { preset: presetOf(from, "exit"), from, duration: t?.durationMs ?? 0, easing: t?.easing ?? "ease", delay: t?.delayMs ?? 0 };
}

export function writeTailwindExit(classes: string, a: MotionAnimPatch | null, via: TailwindExitVia, setup: TailwindSetup): ClassWrite {
  if (via.kind === "state") return writeAnimation(classes, "exit", via.prefix, a, setup);
  const prefix = SAFE + via.prefix;
  const mine = (u: string) => isMotionUtility(u) || DISCRETE.test(u) || /^(?:opacity-|-?translate-[xy]-|scale-)/.test(u);
  const strip = (c: string) => (c.startsWith(prefix) ? c.slice(prefix.length) : c.startsWith(via.prefix) ? c.slice(via.prefix.length) : null);
  const kept: string[] = [];
  const look: string[] = [];
  for (const c of words(classes)) {
    const u = strip(c);
    if (u === null || !mine(u)) kept.push(c);
    else if (/^(?:opacity-|-?translate-[xy]-|scale-)/.test(u)) look.push(u);
  }
  if (!a) return { classes: kept.join(" ") };
  const from = custom(a) ? look : utilities(MOTION_EXIT_PRESETS[a.preset as MotionPreset]);
  if (!from.length) throw new MotionError("unsupported", "This exit is written in its own way, so its timing can't be changed by hand.");
  const own = [
    "transition-all",
    setup.version === 4 ? "transition-discrete" : "[transition-behavior:allow-discrete]",
    `duration-${a.duration}`,
    easeClass(a.easing),
    ...(a.delay ? [`delay-${a.delay}`] : []),
    ...from,
  ];
  return { classes: [...kept, ...own.map((u) => prefix + u)].join(" ") };
}

// ---------------------------------------------------------------------------------------------
// Hover

const HOVER: Record<HoverPreset, string> = {
  lift: `${SAFE}hover:-translate-y-0.5`,
  grow: `${SAFE}hover:scale-105`,
  shrink: `${SAFE}hover:scale-95`,
  dim: "hover:opacity-80",
};
const HOVER_EFFECT = /^(?:motion-safe:)?hover:(?:-?translate-[xy]-|scale-|opacity-)/;

export function readTailwindHover(classes: string): MotionHover | undefined {
  const all = words(classes).filter((c) => /^(?:motion-safe:)?hover:/.test(c));
  if (!all.length) return undefined;
  const effect = all.filter((c) => HOVER_EFFECT.test(c));
  const plain = (c: string) => c.replace(SAFE, "");
  const hit = effect.length === 1 && (Object.keys(HOVER) as HoverPreset[]).find((k) => plain(HOVER[k]) === plain(effect[0]!));
  return { preset: !effect.length ? "none" : hit || "custom", others: all.length > effect.length };
}

export function writeTailwindHover(classes: string, preset: HoverPreset | null): string {
  return [...words(classes).filter((c) => !HOVER_EFFECT.test(c)), ...(preset ? [HOVER[preset]] : [])].join(" ");
}

/** Whether a Tailwind transition covers a hover's movement. */
export const coversHover = (property: string, preset: HoverPreset): boolean =>
  property === "all" || property === "default" || property === (preset === "dim" ? "opacity" : "transform");
