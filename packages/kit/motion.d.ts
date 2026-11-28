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
