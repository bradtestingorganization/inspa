// Types for @inspa/kit/motion (motion.js): the motion tokens and Motion springs (#139).

/**
 * Durations in ms, the same values as tokens.css's --dur-instant, --dur-1 ... --dur-4, --dur-settle, and the V3 springs'
 * settle times --dur-snap, --dur-glide, --dur-soft, --dur-camera plus the 120 ms --dur-fade (V3-01 Motion).
 */
export declare const dur: {
  readonly instant: 0;
  readonly 1: 80;
  readonly 2: 140;
  readonly 3: 220;
  readonly 4: 320;
  readonly settle: 600;
  readonly snap: 160;
  readonly glide: 220;
  readonly soft: 260;
  readonly camera: 280;
  readonly fade: 120;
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
  /** "--dur-instant", "--dur-1" ... "--dur-settle" */
  readonly token: string;
  readonly ms: number;
}
/** One easing option: a CSS curve (`value`, token "--ease-out" ...) or a Motion spring (`spring`, token "spring.pick" ...). */
export type MotionEasingToken =
  | { readonly token: string; readonly value: string; readonly spring?: undefined }
  | { readonly token: string; readonly spring: Spring; readonly value?: undefined };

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

/** The V3 springs (V3-01 Motion, mass 1): snap, glide, soft and camera (the same as `spring.camera`). */
export declare const springs: {
  readonly snap: { readonly stiffness: 520; readonly damping: 36 };
  readonly glide: { readonly stiffness: 300; readonly damping: 26 };
  readonly soft: { readonly stiffness: 180; readonly damping: 20 };
  readonly camera: { readonly stiffness: 260; readonly damping: 32 };
};
/** A V3 spring's name, as data-motion spells it. */
export type SpringName = keyof typeof springs;

/** The ms a spring released from rest takes to settle (envelope under 0.3%): snap 323, glide 447, soft 581, camera 363. */
export declare function settleMs(spring: SpringOptions): number;
/** The spring's position at `ms`, from rest at 0 towards 1, overshoot included. */
export declare function springAt(spring: SpringOptions, ms: number): number;
/** The spring as a CSS `linear()` over `settleMs`: 21 points, 3 decimals, ending at 1 (tokens.css's --spring-*). */
export declare function springLinear(spring: SpringOptions): string;

/**
 * What every liquid recipe takes: a rAF to drive it (tests pass a fake), reduced motion (read from the window when left
 * out) and the spring, by name or value.
 */
export interface LiquidOptions {
  readonly raf?: (cb: (time: number) => void) => unknown;
  readonly reduce?: boolean;
  readonly spring?: SpringName | SpringOptions;
}

/** The middle of `from` (the button that opened `el`) in the surface's own px: an `enter` origin. */
export declare function originAt(el: HTMLElement, from: RectLike): { x: number; y: number };

/**
 * The V3 recipes (V3-01 › Five recipes). Each sets the DOM contract: data-state (opening | open | closing | closed)
 * and data-motion (snap | glide | soft | camera | fade). Each promise resolves when the motion ends or is interrupted.
 */
export declare const liquid: {
  /**
   * A surface appears from its origin: scale .96, y 6 px (or `y`, e.g. -12 from a top edge), opacity 0 to rest;
   * `[data-stagger]` rows fade up after it. `y` applies to a fresh enter only: one that interrupts an exit reverses
   * from where it is.
   */
  enter(el: HTMLElement, options?: LiquidOptions & { origin?: { x: number; y: number } | string; y?: number }): Promise<void>;
  /** A surface leaves: a 120 ms fade to scale .98 on --ease-exit, then removed (or left closed with `remove: false`). */
  exit(el: HTMLElement, options?: LiquidOptions & { remove?: boolean }): Promise<void>;
  /** FLIP from `before` into its place now; `[data-counter]` counter-scales; `radius` keeps corners with clip-path. */
  morph(el: HTMLElement, before: RectLike, options?: LiquidOptions & { radius?: number; to?: "open" | "closed" }): Promise<void>;
  /**
   * One persistent marker travels to `toRect` with transform only (snap unless named). With `offset`, `toRect.left` and
   * `toRect.top` are the translation itself and the size never scales (a marker whose own width changes).
   */
  glide(marker: HTMLElement, toRect: RectLike, options?: LiquidOptions & { offset?: boolean }): Promise<void>;
};
