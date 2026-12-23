/**
 * The Motion section's pure parts: its choices in the words a designer reads, the patch each one sends to
 * `POST /api/motion`, and how Your edits names it.
 */
import type { HoverPreset, MotionAnim, MotionAnimPatch, MotionInfo, MotionPatch, MotionPreset, MotionTransition } from "./commands.js";

export interface Choice<T extends string = string> {
  id: T;
  label: string;
}

/** What the code has when it isn't one of the choices: shown, never picked. */
export const OWN = "custom";

export const LOOKS: ReadonlyArray<Choice<MotionPreset | "none">> = [
  { id: "none", label: "None" },
  { id: "fade", label: "Fade" },
  { id: "slide-up", label: "Slide up" },
  { id: "slide-down", label: "Slide down" },
  { id: "scale", label: "Scale" },
  { id: "pop", label: "Pop" },
];

export const HOVERS: ReadonlyArray<Choice<HoverPreset | "none">> = [
  { id: "none", label: "None" },
  { id: "lift", label: "Lift" },
  { id: "grow", label: "Grow" },
  { id: "shrink", label: "Shrink" },
  { id: "dim", label: "Fade" },
];

/** A colour that already changes under the pointer isn't "None". */
export const hoverChoices = (info: MotionInfo): typeof HOVERS =>
  info.hover.others ? HOVERS.map((h) => (h.id === "none" ? { ...h, label: "Color only" } : h)) : HOVERS;

export const SMOOTH: ReadonlyArray<Choice<"none" | "all" | "colors">> = [
  { id: "none", label: "None" },
  { id: "all", label: "Everything" },
  { id: "colors", label: "Colors only" },
];

/** How a motion speeds up and slows down. The id is the easing that is written. */
export const FEELS: readonly Choice[] = [
  { id: "ease-out", label: "Soft" },
  { id: "ease-in-out", label: "Gentle" },
  { id: "cubic-bezier(0.2, 0.8, 0.2, 1)", label: "Snappy" },
  { id: "cubic-bezier(0.34, 1.56, 0.64, 1)", label: "Bouncy" },
  { id: "ease-in", label: "Slow start" },
  { id: "ease", label: "Natural" },
  { id: "linear", label: "Even" },
];

const norm = (s: string) => s.replace(/\s+/g, "").replace(/(^|[,(])0\./g, "$1.");
/** Tailwind's own curve, when a class list names none. */
const TAILWIND_EASE = "cubic-bezier(0.4,0,0.2,1)";

export function feelOf(easing: string): string {
  if (norm(easing) === norm(TAILWIND_EASE)) return "ease";
  return FEELS.find((f) => norm(f.id) === norm(easing))?.id ?? OWN;
}

export const labelOf = (choices: readonly Choice[], id: string): string => choices.find((c) => c.id === id)?.label ?? "Its own";

const COLOURS = ["background-color", "color", "border-color"];

/** Which of the "Changes smoothly" choices the code has. */
export function smoothOf(list: readonly MotionTransition[]): "none" | "all" | "colors" | "custom" {
  if (!list.length) return "none";
  if (list.some((t) => t.property === "all" || t.property === "default")) return "all";
  return list.every((t) => t.property === "colors" || t.property === "background" || t.property === "fill" || COLOURS.includes(t.property))
    ? "colors"
    : "custom";
}

/** An entrance is unhurried, an exit gets out of the way, and a pop overshoots. */
export function newTiming(kind: "enter" | "exit", look: MotionPreset): Pick<MotionAnimPatch, "duration" | "easing"> {
  if (kind === "exit") return { duration: 200, easing: "ease-in" };
  return { duration: 400, easing: look === "pop" ? "cubic-bezier(0.34, 1.56, 0.64, 1)" : "ease-out" };
}

/** A new look keeps the timing that is there. */
export function lookPatch(kind: "enter" | "exit", now: MotionAnim, look: MotionPreset | "none"): MotionPatch {
  if (look === "none") return { [kind]: null };
  const timed = now.preset !== "none" && now.duration > 0;
  return { [kind]: { preset: look, ...(timed ? { duration: now.duration, easing: now.easing, delay: now.delay } : newTiming(kind, look)) } };
}

export function timingPatch(kind: "enter" | "exit", now: MotionAnim, edit: Partial<Pick<MotionAnim, "duration" | "easing" | "delay">>): MotionPatch {
  return { [kind]: { duration: now.duration, easing: now.easing, delay: now.delay, ...edit } };
}

export function smoothPatch(info: MotionInfo, what: "none" | "all" | "colors"): MotionPatch {
  if (what === "none") return { transition: [] };
  const { durationMs, easing, delayMs } = info.transition[0] ?? { durationMs: 200, easing: "ease-out", delayMs: 0 };
  const properties = what === "all" ? ["all"] : info.system === "tailwind" ? ["colors"] : COLOURS;
  return { transition: properties.map((property) => ({ property, durationMs, easing, delayMs })) };
}

/** Everything that changes smoothly keeps one timing. */
export const smoothTiming = (list: readonly MotionTransition[], edit: Partial<MotionTransition>): MotionPatch => ({
  transition: list.map((t) => ({ ...t, ...edit })),
});

/** Something moves, or could: the section shows its rows without being asked. */
export const hasMotion = (info: MotionInfo): boolean =>
  info.system === "library" || info.enter.preset !== "none" || info.exit.preset !== "none" || info.hover.preset !== "none" || info.transition.length > 0;

/** What the section's own remove sends; only the parts that are there and can go. */
export function clearPatch(info: MotionInfo): MotionPatch {
  return {
    ...(info.enter.preset !== "none" && info.enter.writable ? { enter: null } : {}),
    ...(info.exit.preset !== "none" && info.exit.writable ? { exit: null } : {}),
    ...(info.hover.preset !== "none" ? { hover: null } : {}),
    ...(info.transition.length ? { transition: [] } : {}),
  };
}

/** Milliseconds from what was typed ("200", "200ms", "0.2s"); null when it isn't a time. */
export function parseMs(text: string): number | null {
  const m = /^\s*(\d*\.?\d+)\s*(ms|s)?\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "s" ? 1000 : 1);
  return Number.isFinite(n) && n <= 60_000 ? Math.round(n) : null;
}
