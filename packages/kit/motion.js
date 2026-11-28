// @inspa/kit/motion: the motion tokens as one JS export (#139, master doc › Polish › POL-Motion "Motion tokens, in
// @inspa/kit"). The same durations and easings as the --dur-* and --ease-* custom properties in
// tokens.css, this package's (test/motion.test.ts fails if the two drift), plus the Motion springs, which have no CSS
// spelling. Plain ESM so the package needs no build step. Use it for anything CSS cannot animate: Web Animations
// one-offs, Motion springs, the camera and cursors on requestAnimationFrame.

/** Durations in ms. Under reduced motion every one but `instant` drops to 0 (see `prefersReducedMotion`). */
export const dur = Object.freeze({ instant: 0, 1: 80, 2: 140, 3: 220, 4: 320, settle: 600 });

/** The one easing family, as CSS timing functions (also valid for the Web Animations API's `easing`). */
export const ease = Object.freeze({
  out: "cubic-bezier(.2, .8, .2, 1)",
  inOut: "cubic-bezier(.65, 0, .35, 1)",
  exit: "cubic-bezier(.4, 0, 1, 1)",
});

/** Motion springs: the camera (focus a screen, follow mode), teammate cursors, and picking an option. */
export const spring = Object.freeze({
  camera: Object.freeze({ stiffness: 260, damping: 32 }),
  cursor: Object.freeze({ stiffness: 500, damping: 40 }),
  pick: Object.freeze({ stiffness: 320, damping: 30 }),
});

const QUERY = "(prefers-reduced-motion: reduce)";
/** @type {WeakMap<object, boolean>} */
const read = new WeakMap();

/**
 * Whether the viewer asked for reduced motion. Reads the media query once per window and remembers the answer (the
 * one switch POL-Motion reads into the view store). Without a window, or without `matchMedia`, it is false.
 * @param {{ matchMedia?: (query: string) => { matches: boolean } } | undefined} [win]
 * @returns {boolean}
 */
export function prefersReducedMotion(win = typeof window === "undefined" ? undefined : window) {
  if (!win || typeof win.matchMedia !== "function") return false;
  let reduced = read.get(win);
  if (reduced === undefined) {
    try {
      reduced = win.matchMedia(QUERY).matches === true;
    } catch {
      reduced = false;
    }
    read.set(win, reduced);
  }
  return reduced;
}
