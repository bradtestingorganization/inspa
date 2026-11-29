// Types for @inspa/kit/motion (motion.js): the motion tokens and Motion springs (#139).

/** Durations in ms, the same values as tokens.css's --dur-instant, --dur-1 ... --dur-4, --dur-settle. */
export declare const dur: {
  readonly instant: 0;
  readonly 1: 80;
  readonly 2: 140;
  readonly 3: 220;
  readonly 4: 320;
  readonly settle: 600;
};

/** The agent at work in ms, the same values as tokens.css's --agent-aura, --agent-aura-out, --agent-breathe, --agent-wind. */
export declare const agent: {
  readonly aura: 3200;
  readonly auraOut: 320;
  readonly breathe: 1800;
  readonly wind: 2400;
};

/** The easing family, the same curves as tokens.css's --ease-out, --ease-in-out, --ease-exit. */
export declare const ease: {
  readonly out: "cubic-bezier(.2, .8, .2, 1)";
  readonly inOut: "cubic-bezier(.65, 0, .35, 1)";
  readonly exit: "cubic-bezier(.4, 0, 1, 1)";
};

/** A Motion spring's options. */
export interface Spring {
  readonly stiffness: number;
  readonly damping: number;
}

/** Motion springs: camera, teammate cursors, option picks. */
export declare const spring: {
  readonly camera: { readonly stiffness: 260; readonly damping: 32 };
  readonly cursor: { readonly stiffness: 500; readonly damping: 40 };
  readonly pick: { readonly stiffness: 320; readonly damping: 30 };
};

/** Whether the viewer asked for reduced motion; read once per window, false without a window or `matchMedia`. */
export declare function prefersReducedMotion(win?: { matchMedia?: (query: string) => { matches: boolean } }): boolean;

/** Options arrive this many ms apart: tokens.css's --stagger (0 under reduced motion). */
export declare const stagger: 40;

/** A spring for `sampleSpring` and `flipTo`: a Motion spring, mass 1 unless given. */
export interface SpringOptions extends Spring {
  readonly mass?: number;
}

/** A rectangle as getBoundingClientRect gives it. */
export interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The spring's progress from 0 to 1, one value per 60 Hz frame, ending at 1. Never passes 1 and never goes back: an
 * underdamped spring stops where it first reaches the target (no overshoot).
 */
export declare function sampleSpring(spring: SpringOptions): number[];

/**
 * FLIP `el` from `fromRect` (measured before the DOM changed) into its place now, on spring.pick (or
 * `options.spring`), with the Web Animations API on `transform` only. Interrupts an earlier flip of the same element.
 * Returns null, doing nothing, under reduced motion or when there is nothing to move.
 */
export declare function flipTo(el: Element, fromRect: RectLike, options?: { spring?: SpringOptions }): Animation | null;

/** One duration option of the Motion section's token picker. */
export interface MotionDurationToken {
  readonly token: "--dur-instant" | "--dur-1" | "--dur-2" | "--dur-3" | "--dur-4" | "--dur-settle";
  readonly ms: number;
}
/** One easing option: a CSS curve (`value`) or a Motion spring (`spring`). */
export type MotionEasingToken =
  | { readonly token: "--ease-out" | "--ease-in-out" | "--ease-exit"; readonly value: string; readonly spring?: undefined }
  | { readonly token: "spring.camera" | "spring.cursor" | "spring.pick"; readonly spring: Spring; readonly value?: undefined };

/** The IN-14 token picker's options for the Motion section, built from `dur`, `ease` and `spring` (#726). */
export declare const motionTokens: {
  readonly duration: readonly MotionDurationToken[];
  readonly easing: readonly MotionEasingToken[];
};

/** The numbers of a `cubic-bezier(x1, y1, x2, y2)`, or null. */
export declare function parseBezier(value: string): [number, number, number, number] | null;

/**
 * The curve preview's SVG path, from (0, h) to (w, 0) (default 120 x 48): a cubic-bezier for a CSS easing, a polyline
 * through `sampleSpring` for a spring (never above y 0), a line for `linear`; null for anything it cannot draw.
 */
export declare function motionCurvePath(curve: string | SpringOptions, w?: number, h?: number): string | null;

/** A CSS easing and duration for a curve: a CSS curve as it is (with `fallbackMs`), a spring as `linear(...)`. */
export declare function motionTiming(curve: string | SpringOptions, fallbackMs?: number): { easing: string; ms: number };
