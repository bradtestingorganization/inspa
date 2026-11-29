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

/**
 * The agent at work, in ms (DS-Canvas, 29 Nov): the aura's drift through the spark colours (alternate), its fade when
 * the edit lands (dur[4]), the skeleton's breath (alternate) and the top-bar mark's wind, all ease-in-out. The same
 * values as tokens.css's --agent-*. They loop, so reduced motion stops them outright instead of shortening them.
 */
export const agent = Object.freeze({ aura: 3200, auraOut: 320, breathe: 1800, wind: 2400 });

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

/** Options arrive this many ms apart (tokens.css's --stagger; 0 under reduced motion, like the durations). */
export const stagger = 40;

/** One frame at 60 Hz: the spacing of the spring samples `flipTo` hands the Web Animations API. */
const FRAME = 1000 / 60;
/** Close enough to the target to call the spring settled (a thousandth of the move). */
const REST = 0.001;
/** A spring that has not settled by then is cut off there. */
const MAX_MS = 2000;

/**
 * Samples a Motion spring (mass 1 unless given) released from rest at 0 towards 1, one value per 60 Hz frame from
 * t = 0 to the moment it reaches 1. The progress never passes 1 and never goes back (POL-Feel: no bounce or
 * overshoot): an underdamped spring stops where it first reaches the target. spring.pick (stiffness 320, damping 30)
 * is underdamped at mass 1 (damping ratio about 0.84), so unclamped it would pass the target by about 0.8%; clamped,
 * it lands in about 270 ms, close to POL-Motion's 320 ms for the pick.
 * @param {{ stiffness: number, damping: number, mass?: number }} s
 * @returns {number[]}
 */
export function sampleSpring(s) {
  const m = s.mass ?? 1;
  const w = Math.sqrt(s.stiffness / m);
  const zeta = s.damping / (2 * Math.sqrt(s.stiffness * m));
  /** @param {number} ms the distance left to the target at `ms`, starting at 1 with no velocity */
  const left = (ms) => {
    const t = ms / 1000;
    if (zeta < 1) {
      const wd = w * Math.sqrt(1 - zeta * zeta);
      return Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t));
    }
    if (zeta === 1) return Math.exp(-w * t) * (1 + w * t);
    const r = Math.sqrt(zeta * zeta - 1);
    const r1 = -w * (zeta - r);
    const r2 = -w * (zeta + r);
    return (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);
  };
  const out = [0];
  let p = 0;
  for (let ms = FRAME; ms < MAX_MS; ms += FRAME) {
    const d = left(ms);
    if (d <= REST) break;
    p = Math.max(p, 1 - d);
    out.push(p);
  }
  out.push(1);
  return out;
}

/** @type {WeakMap<object, { cancel(): void }>} */
const flips = new WeakMap();
/** @param {number} n */
const round = (n) => Math.round(n * 1000) / 1000;

/**
 * FLIP an element into the place it has now, from where it was (`fromRect`, from getBoundingClientRect before the
 * DOM changed): the pick moving into the original's place (POL-Motion › Pick an option). Runs spring.pick (or
 * `options.spring`), sampled per frame, with the Web Animations API on `transform` only, about the element's centre
 * (keep the default transform-origin). A second call on the same element interrupts the first; measure `fromRect`
 * mid-flight and it starts from wherever it is. Under a zoomed canvas the move is divided by the element's on-screen
 * scale. Under reduced motion, or with nothing to move, it does nothing: the element is already in its place.
 * @param {Element} el
 * @param {{ left: number, top: number, width: number, height: number }} fromRect
 * @param {{ spring?: { stiffness: number, damping: number, mass?: number } }} [options]
 * @returns {Animation | null}
 */
export function flipTo(el, fromRect, options = {}) {
  const win = el.ownerDocument?.defaultView ?? undefined;
  if (prefersReducedMotion(win) || typeof el.animate !== "function") return null;
  flips.get(el)?.cancel();
  flips.delete(el);
  const to = el.getBoundingClientRect();
  if (!to.width || !to.height) return null;
  const local = /** @type {HTMLElement} */ (el).offsetWidth;
  const zoom = local ? to.width / local : 1;
  const dx = (fromRect.left + fromRect.width / 2 - (to.left + to.width / 2)) / zoom;
  const dy = (fromRect.top + fromRect.height / 2 - (to.top + to.height / 2)) / zoom;
  const sx = fromRect.width / to.width;
  const sy = fromRect.height / to.height;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.001 && Math.abs(sy - 1) < 0.001) return null;
  const samples = sampleSpring(options.spring ?? spring.pick);
  const keyframes = samples.map((p) => ({
    transform: `translate(${round(dx * (1 - p))}px, ${round(dy * (1 - p))}px) scale(${round(sx + (1 - sx) * p)}, ${round(sy + (1 - sy) * p)})`,
  }));
  const animation = el.animate(keyframes, { duration: (samples.length - 1) * FRAME, easing: "linear" });
  flips.set(el, animation);
  return animation;
}

// ---------------------------------------------------------------- motion assets (#726, P2-10)
// The inspector's Motion section (E09, IN-13 fields, IN-14 token picker) tunes a Rive or Lottie element's duration,
// delay, easing and loop, or a CSS element's transition or animation, on the POL-Motion tokens. The picker's options
// come from `dur`, `ease` and `spring` above, so there is one source of numbers (test/motion.test.ts compares them with
// tokens.css). inspa tunes values; it never authors animation (PF-Explore › What it doesn't replace).

/** @typedef {{ readonly token: string, readonly ms: number }} MotionDurationToken */
/**
 * @typedef {{ readonly token: string, readonly value: string, readonly spring?: undefined }
 *   | { readonly token: string, readonly spring: { readonly stiffness: number, readonly damping: number }, readonly value?: undefined }} MotionEasingToken
 */

/** `inOut` -> `in-out`: the CSS spelling of an `ease` key. */
const kebab = (/** @type {string} */ k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
/** The duration steps in the order the picker lists them, shortest first. */
const DUR_ORDER = /** @type {const} */ (["instant", 1, 2, 3, 4, "settle"]);

/**
 * The IN-14 token picker's options for the Motion section: every duration token (--dur-instant to --dur-settle, in ms)
 * and every easing (--ease-out, --ease-in-out, --ease-exit as CSS curves, then spring.camera, spring.cursor and
 * spring.pick). A value that matches none of them is off-token, flagged like any other field (.v-f--warn).
 * @type {{ readonly duration: readonly MotionDurationToken[], readonly easing: readonly MotionEasingToken[] }}
 */
export const motionTokens = Object.freeze({
  duration: Object.freeze(DUR_ORDER.map((k) => Object.freeze({ token: `--dur-${k}`, ms: dur[k] }))),
  easing: Object.freeze([
    ...Object.entries(ease).map(([k, value]) => Object.freeze({ token: `--ease-${kebab(k)}`, value })),
    ...Object.entries(spring).map(([k, s]) => Object.freeze({ token: `spring.${k}`, spring: s })),
  ]),
});

/** @param {unknown} c @returns {c is { stiffness: number, damping: number, mass?: number }} */
const isSpring = (c) => typeof c === "object" && c !== null && "stiffness" in c && "damping" in c;
/** @param {number} n */
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * The four numbers of a `cubic-bezier(x1, y1, x2, y2)` timing function, or null for anything else.
 * @param {string} value
 * @returns {[number, number, number, number] | null}
 */
export function parseBezier(value) {
  const m = /^\s*cubic-bezier\(([^)]*)\)\s*$/.exec(value);
  if (!m) return null;
  const n = (m[1] ?? "").split(",").map((s) => Number(s.trim()));
  return n.length === 4 && n.every(Number.isFinite) ? /** @type {[number, number, number, number]} */ (n) : null;
}

/**
 * The curve preview's drawing (E09 Motion section, 120 x 48 by default): an SVG path `d` from the bottom-left corner
 * (time 0, progress 0) to the top-right (time `w`, progress 1, at y 0). A CSS easing is its cubic-bezier; a spring is a
 * polyline through `sampleSpring`, one point per 60 Hz frame, so it never rises above the top edge (no overshoot).
 * `linear` is a straight line; anything else it cannot draw is null.
 * @param {string | { stiffness: number, damping: number, mass?: number }} curve
 * @param {number} [w]
 * @param {number} [h]
 * @returns {string | null}
 */
export function motionCurvePath(curve, w = 120, h = 48) {
  if (isSpring(curve)) {
    const s = sampleSpring(curve);
    const last = s.length - 1;
    return s.map((p, i) => `${i ? "L" : "M"}${r2((i / last) * w)} ${r2((1 - p) * h)}`).join(" ");
  }
  if (typeof curve !== "string") return null;
  if (curve.trim() === "linear") return `M0 ${h} L${w} 0`;
  const b = parseBezier(curve);
  if (!b) return null;
  const [x1, y1, x2, y2] = b;
  return `M0 ${h} C${r2(x1 * w)} ${r2((1 - y1) * h)} ${r2(x2 * w)} ${r2((1 - y2) * h)} ${w} 0`;
}

/**
 * A CSS spelling of an easing or spring, for the curve preview's dot (`--v-curve-ease`, `--v-curve-dur`) or a CSS
 * element's transition: a CSS curve as it is, taking `fallbackMs` (the field's duration); a spring as `linear(...)`
 * through its samples, taking the time it takes to settle.
 * @param {string | { stiffness: number, damping: number, mass?: number }} curve
 * @param {number} [fallbackMs]
 * @returns {{ easing: string, ms: number }}
 */
export function motionTiming(curve, fallbackMs = dur.settle) {
  if (!isSpring(curve)) return { easing: String(curve), ms: fallbackMs };
  const s = sampleSpring(curve);
  return { easing: `linear(${s.map((p) => round(p)).join(", ")})`, ms: Math.round((s.length - 1) * FRAME) };
}
