// @inspa/kit/motion: the motion tokens as one JS export (#139, master doc › Polish › POL-Motion "Motion tokens, in
// @inspa/kit"). The same durations and easings as the --dur-* and --ease-* custom properties in
// tokens.css, this package's (test/motion.test.ts fails if the two drift), plus the Motion springs, which have no CSS
// spelling. Plain ESM so the package needs no build step. Use it for anything CSS cannot animate: Web Animations
// one-offs, Motion springs, the camera and cursors on requestAnimationFrame.

/**
 * Durations in ms. Under reduced motion every one but `instant` and `fade` drops to 0 (see `prefersReducedMotion`).
 * `snap`, `glide`, `soft` and `camera` are the V3 springs' settle times (`settleMs(springs.*)`, V3-01 Motion);
 * `fade` is the 120 ms of every exit and of every movement under reduced motion.
 */
export const dur = Object.freeze({
  instant: 0,
  1: 80,
  2: 140,
  3: 220,
  4: 320,
  settle: 600,
  snap: 160,
  glide: 220,
  soft: 260,
  camera: 280,
  fade: 120,
});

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
/** The duration steps in the order the picker lists them: the steps shortest first, then the V3 springs and the fade. */
const DUR_ORDER = /** @type {const} */ (["instant", 1, 2, 3, 4, "settle", "snap", "glide", "soft", "camera", "fade"]);

/**
 * The IN-14 token picker's options for the Motion section: every duration token (--dur-instant to --dur-settle, then
 * --dur-snap, --dur-glide, --dur-soft, --dur-camera and --dur-fade, in ms) and every easing (--ease-out, --ease-in-out, --ease-exit as CSS curves, then spring.camera, spring.cursor and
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

// ---------------------------------------------------------------- V3 motion law (master doc › V3-01 Motion)
// Liquid, never bouncy: four springs (mass 1) and the fade. CSS gets each spring as a `linear()` curve generated here
// (`springLinear`), pasted into tokens.css as --spring-*; test/motion.test.ts keeps the two in step (T-MO-01). The
// `liquid` recipes below (enter, exit, morph, glide) are the only way an editor surface moves in JS; they own the DOM
// contract: data-state (opening | open | closing | closed) and data-motion (snap | glide | soft | camera | fade).

/**
 * The V3 springs: snap (close to the pointer), glide (surfaces that change shape), soft (things that arrive on their
 * own) and camera (no overshoot). `spring` above is what a person picks for their own app; these are Inspa's.
 */
export const springs = Object.freeze({
  snap: Object.freeze({ stiffness: 1600, damping: 72 }),
  glide: Object.freeze({ stiffness: 860, damping: 53 }),
  soft: Object.freeze({ stiffness: 620, damping: 45 }),
  camera: Object.freeze({ stiffness: 450, damping: 42 }),
});

/** A spring has settled once its envelope is under 0.3% of the move (V3-01's settle column, within 10 ms). */
const SETTLE = 0.003;

/**
 * The time in ms a spring released from rest takes to settle: its decay envelope e^(-c/2m · t) falls under 0.3%.
 * snap 161, glide 219, soft 258, camera 277 (tokens.css rounds them to 160, 220, 260, 280).
 * @param {{ stiffness: number, damping: number, mass?: number }} s
 * @returns {number}
 */
export function settleMs(s) {
  const m = s.mass ?? 1;
  return (-Math.log(SETTLE) * 2 * m * 1000) / s.damping;
}

/**
 * The spring's position at `ms`, released from rest at 0 towards 1, overshoot and all (no clamp, unlike
 * `sampleSpring`).
 * @param {{ stiffness: number, damping: number, mass?: number }} s
 * @param {number} ms
 * @returns {number}
 */
export function springAt(s, ms) {
  const m = s.mass ?? 1;
  const w = Math.sqrt(s.stiffness / m);
  const zeta = s.damping / (2 * Math.sqrt(s.stiffness * m));
  const t = ms / 1000;
  if (t <= 0) return 0;
  if (zeta < 1) {
    const wd = w * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const r = Math.sqrt(zeta * zeta - 1);
  const ra = -w * (zeta - r);
  const rb = -w * (zeta + r);
  return 1 - (rb * Math.exp(ra * t) - ra * Math.exp(rb * t)) / (rb - ra);
}

/**
 * The spring as a CSS `linear()` easing over its settle time: 21 points, 20 equal steps, 3 decimals, the last one 1.
 * Use it with `settleMs` (or the matching --dur-*) as the duration. Generated, never hand-tuned (V3-01).
 * @param {{ stiffness: number, damping: number, mass?: number }} s
 * @returns {string}
 */
export function springLinear(s) {
  const T = settleMs(s);
  const pts = [];
  for (let i = 0; i <= 20; i++) pts.push(i === 20 ? 1 : round(springAt(s, (i * T) / 20)));
  return `linear(${pts.join(", ")})`;
}

// ---- liquid: the recipes' JS half (enter, exit, morph, glide; loop is CSS only)

/** @typedef {"snap" | "glide" | "soft" | "camera"} SpringName */
/** @typedef {(cb: (t: number) => void) => unknown} Raf */
/** @typedef {{ stiffness: number, damping: number, mass?: number }} SpringSpec */
/** @typedef {{ raf?: Raf, reduce?: boolean, spring?: SpringName | SpringSpec }} LiquidOptions */
/** @typedef {{ o: number, s: number, y: number }} Look */

/** Rows that join M5's staggered fade-up: 40 ms after the shape, 24 ms apart, at most 6 in sequence. */
const STAGGER_AFTER = 40;
const STAGGER_GAP = 24;
const STAGGER_MAX = 6;
/** A spring step is integrated in slices of at most 2 ms, so a long frame never destabilises it. */
const SLICE = 2;
/** The longest frame integrated in one go (a tab coming back from the background resumes without a leap). */
const MAX_DT = 64;

/** @type {WeakMap<Element, any>} */
const live = new WeakMap();

/** @param {Element} el @returns {any} */
function winOf(el) {
  return el.ownerDocument?.defaultView ?? (typeof window === "undefined" ? undefined : window);
}
/** @param {Element} el @param {LiquidOptions} o @returns {Raf} */
function rafOf(el, o) {
  if (o.raf) return o.raf;
  const w = winOf(el);
  if (w && typeof w.requestAnimationFrame === "function") return (cb) => w.requestAnimationFrame(cb);
  return (cb) => setTimeout(() => cb(Date.now()), FRAME);
}
/** @param {Element} el @param {LiquidOptions} o @returns {boolean} */
function reducedFor(el, o) {
  return o.reduce ?? prefersReducedMotion(winOf(el));
}
/** @param {LiquidOptions["spring"]} s @param {SpringName} fallback @returns {{ name: string, spec: SpringSpec }} */
function springOf(s, fallback) {
  if (typeof s === "string") return { name: s in springs ? s : fallback, spec: springs[s] ?? springs[fallback] };
  if (s) return { name: "custom", spec: s };
  return { name: fallback, spec: springs[fallback] };
}

/**
 * `cubic-bezier(x1, y1, x2, y2)` at time x in 0..1 (Newton on x, then y).
 * @param {[number, number, number, number]} b @param {number} x
 */
function bezierAt(b, x) {
  const [x1, y1, x2, y2] = b;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const fx = ((ax * t + bx) * t + cx) * t - x;
    const d = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(fx) < 1e-6 || d === 0) break;
    t = Math.min(1, Math.max(0, t - fx / d));
  }
  return ((ay * t + by) * t + cy) * t;
}
const EXIT_CURVE = /** @type {[number, number, number, number]} */ (parseBezier(ease.exit));

/**
 * Steps a damped spring for every component of `x` towards `to` by `dt` ms, keeping velocity `v` (both in place).
 * @param {number[]} x @param {number[]} v @param {number[]} to @param {SpringSpec} s @param {number} dt
 */
function stepSpring(x, v, to, s, dt) {
  const m = s.mass ?? 1;
  let left = dt;
  while (left > 0) {
    const h = Math.min(SLICE, left) / 1000;
    left -= SLICE;
    for (let i = 0; i < x.length; i++) {
      const xi = /** @type {number} */ (x[i]);
      const vi = /** @type {number} */ (v[i]);
      const a = (-s.stiffness * (xi - /** @type {number} */ (to[i])) - s.damping * vi) / m;
      v[i] = vi + a * h;
      x[i] = xi + /** @type {number} */ (v[i]) * h;
    }
  }
}
/** @param {number[]} x @param {number[]} v @param {number[]} to @param {number[]} eps */
function atRest(x, v, to, eps) {
  return x.every((xi, i) => {
    const e = /** @type {number} */ (eps[i] ?? eps[0]);
    return Math.abs(xi - /** @type {number} */ (to[i])) < e && Math.abs(/** @type {number} */ (v[i])) < e * 10;
  });
}
/** @param {number} n */
const r4 = (n) => Math.round(n * 10000) / 10000;

/**
 * Runs `frame(dt, elapsed)` on every animation frame until it returns true. `stop()` ends it without another frame;
 * `done` resolves when it ends either way.
 * @param {Raf} raf @param {(dt: number, elapsed: number) => boolean} frame
 * @returns {{ done: Promise<void>, stop(): void }}
 */
function loop(raf, frame) {
  /** @type {() => void} */
  let resolve = () => {};
  /** @type {Promise<void>} */
  const done = new Promise((r) => (resolve = r));
  /** @type {number | null} */
  let last = null;
  let elapsed = 0;
  let stopped = false;
  /** @param {number} t */
  const tick = (t) => {
    if (stopped) return;
    const dt = last === null ? FRAME : Math.min(MAX_DT, Math.max(0, t - last));
    last = t;
    elapsed += dt;
    if (frame(dt, elapsed)) {
      stopped = true;
      resolve();
    } else raf(tick);
  };
  raf(tick);
  return {
    done,
    stop() {
      stopped = true;
      resolve();
    },
  };
}

/** @param {Element} el @returns {any} */
function stopLive(el) {
  const cur = live.get(el);
  cur?.handle?.stop();
  return cur;
}
/** @param {HTMLElement} el @param {string} state @param {string} motion */
function mark(el, state, motion) {
  el.dataset.state = state;
  el.dataset.motion = motion;
}
/** @param {HTMLElement} el @returns {HTMLElement[]} */
function staggered(el) {
  return [.../** @type {NodeListOf<HTMLElement>} */ (el.querySelectorAll("[data-stagger]"))];
}
/** @param {HTMLElement} el @returns {HTMLElement[]} */
function counters(el) {
  return [.../** @type {NodeListOf<HTMLElement>} */ (el.querySelectorAll("[data-counter]"))];
}

/** The enter look at progress p (0 where it started, 1 at rest). @param {Look} from @param {number} p @returns {Look} */
function enterLook(from, p) {
  return { o: Math.min(1, Math.max(0, from.o + (1 - from.o) * p)), s: from.s + (1 - from.s) * p, y: from.y * (1 - p) };
}
/** @param {HTMLElement} el @param {Look} look */
function paintLook(el, look) {
  el.style.opacity = String(r4(look.o));
  el.style.transform = `translate(0px, ${r4(look.y)}px) scale(${r4(look.s)}, ${r4(look.s)})`;
}
/**
 * An `enter` origin: the middle of `from` (the button that opened it) in the surface's own px, so the surface comes from
 * there without its content being stretched to the button's shape.
 * @param {HTMLElement} el
 * @param {{ left: number, top: number, width: number, height: number }} from
 */
export function originAt(el, from) {
  const r = el.getBoundingClientRect();
  return { x: from.left + from.width / 2 - r.left, y: from.top + from.height / 2 - r.top };
}
/** @param {HTMLElement} el */
function clearPaint(el) {
  el.style.opacity = "";
  el.style.transform = "";
}

/**
 * enter: a surface appears from its origin. transform-origin at the anchor (element-local px, or a CSS origin); from
 * scale(.96) translateY(6px) (or `y` px: -12 comes down from a top edge, V3-10 MO-HI-5) and opacity 0 to rest on the
 * spring (glide unless named); `[data-stagger]` children fade
 * up 4 px, 40 ms after, 24 ms apart (at most 6 in sequence). data-state opening, then open. An exit still running
 * reverses from where it is. Under reduced motion: a 120 ms opacity crossfade, no transform.
 * @param {HTMLElement} el
 * @param {LiquidOptions & { origin?: { x: number, y: number } | string, y?: number }} [o]
 * @returns {Promise<void>}
 */
function enter(el, o = {}) {
  const prev = stopLive(el);
  const raf = rafOf(el, o);
  if (o.origin) el.style.transformOrigin = typeof o.origin === "string" ? o.origin : `${o.origin.x}px ${o.origin.y}px`;
  const rows = staggered(el);
  /** @type {{ kind: string, look: Look, handle: { done: Promise<void>, stop(): void } | null }} */
  const state = { kind: "enter", look: { o: 0, s: 1, y: 0 }, handle: null };
  if (reducedFor(el, o)) {
    const o0 = prev?.look ? prev.look.o : 0;
    mark(el, "opening", "fade");
    el.style.transform = "";
    el.style.opacity = String(o0);
    for (const r of rows) clearPaint(r);
    state.look = { o: o0, s: 1, y: 0 };
    live.set(el, state);
    state.handle = loop(raf, (_dt, t) => {
      const k = Math.min(1, t / dur.fade);
      state.look = { o: o0 + (1 - o0) * k, s: 1, y: 0 };
      el.style.opacity = String(r4(state.look.o));
      if (k < 1) return false;
      clearPaint(el);
      el.dataset.state = "open";
      live.delete(el);
      return true;
    });
    return state.handle.done;
  }
  const { name, spec } = springOf(o.spring, "glide");
  /** @type {Look} */
  const from = prev?.look ?? { o: 0, s: 0.96, y: o.y ?? 6 };
  const fresh = !prev?.look;
  mark(el, "opening", name);
  state.look = enterLook(from, 0);
  paintLook(el, state.look);
  if (fresh) {
    for (const r of rows) {
      r.style.opacity = "0";
      r.style.transform = "translate(0px, 4px)";
    }
  }
  const x = [0];
  const v = [0];
  const settle = settleMs(spec);
  live.set(el, state);
  state.handle = loop(raf, (dt, t) => {
    stepSpring(x, v, [1], spec, dt);
    state.look = enterLook(from, /** @type {number} */ (x[0]));
    paintLook(el, state.look);
    let rowsDone = true;
    if (fresh) {
      rows.forEach((r, i) => {
        const after = t - STAGGER_AFTER - STAGGER_GAP * Math.min(i, STAGGER_MAX - 1);
        if (after >= settle) return clearPaint(r);
        rowsDone = false;
        const q = after <= 0 ? 0 : Math.min(1, springAt(spec, after));
        r.style.opacity = String(r4(q));
        r.style.transform = `translate(0px, ${r4(4 * (1 - q))}px)`;
      });
    }
    if (!rowsDone || !atRest(x, v, [1], [0.001])) return false;
    clearPaint(el);
    for (const r of rows) clearPaint(r);
    el.dataset.state = "open";
    live.delete(el);
    return true;
  });
  return state.handle.done;
}

/**
 * exit: any surface leaving. Opacity to 0 and scale(.98) toward its origin over 120 ms on --ease-exit (opacity only
 * under reduced motion). data-state closing, then the element is removed (with `remove: false`, left closed).
 * @param {HTMLElement} el
 * @param {LiquidOptions & { remove?: boolean }} [o]
 * @returns {Promise<void>}
 */
function exit(el, o = {}) {
  const prev = stopLive(el);
  const raf = rafOf(el, o);
  const reduce = reducedFor(el, o);
  /** @type {Look} */
  const from = prev?.look ?? { o: 1, s: 1, y: 0 };
  const toS = reduce ? from.s : Math.min(from.s, 0.98);
  mark(el, "closing", "fade");
  for (const r of staggered(el)) clearPaint(r);
  /** @type {{ kind: string, look: Look, handle: { done: Promise<void>, stop(): void } | null }} */
  const state = { kind: "exit", look: from, handle: null };
  live.set(el, state);
  state.handle = loop(raf, (_dt, t) => {
    const k = Math.min(1, t / dur.fade);
    const e = bezierAt(EXIT_CURVE, k);
    state.look = { o: from.o * (1 - e), s: from.s + (toS - from.s) * e, y: from.y };
    paintLook(el, state.look);
    if (k < 1) return false;
    live.delete(el);
    if (o.remove === false) {
      el.dataset.state = "closed";
      el.style.transform = "";
    } else el.remove();
    return true;
  });
  return state.handle.done;
}

/** @param {HTMLElement} el @param {number[]} x [tx, ty, sx, sy] @param {number} radius */
function paintMorph(el, x, radius) {
  const [tx, ty, sx, sy] = /** @type {[number, number, number, number]} */ (x);
  el.style.transform = `translate(${r4(tx)}px, ${r4(ty)}px) scale(${sx}, ${sy})`;
  if (radius > 0) el.style.clipPath = `inset(0px round ${r4(radius / sx)}px / ${r4(radius / sy)}px)`;
  for (const c of counters(el)) {
    c.style.transformOrigin = "0px 0px";
    c.style.transform = `scale(${1 / sx}, ${1 / sy})`;
  }
}
/** @param {HTMLElement} el */
function clearMorph(el) {
  el.style.transform = "";
  el.style.clipPath = "";
  for (const c of counters(el)) c.style.transform = "";
}

/**
 * morph: one element changes shape (capsule to card, rail to rail + panel, chip to field). FLIP: `before` is its rect
 * measured before the DOM changed; the inverse transform is applied at once (frame 0), then it springs to identity
 * (glide unless named). `[data-counter]` content gets the inverse scale on every frame so text never stretches; with
 * `radius`, a clip-path keeps the corners round in step. A second morph mid-flight starts from where it is on screen
 * and keeps its velocity. data-state opening then open (closing then closed with `to: "closed"`). Instant under
 * reduced motion.
 * @param {HTMLElement} el
 * @param {{ left: number, top: number, width: number, height: number }} before
 * @param {LiquidOptions & { radius?: number, to?: "open" | "closed" }} [o]
 * @returns {Promise<void>}
 */
function morph(el, before, o = {}) {
  const prev = stopLive(el);
  const raf = rafOf(el, o);
  const end = o.to ?? "open";
  if (reducedFor(el, o)) {
    clearMorph(el);
    mark(el, end, "fade");
    live.delete(el);
    return Promise.resolve();
  }
  const { name, spec } = springOf(o.spring, "glide");
  const saved = el.style.transform;
  el.style.transform = "";
  const last = el.getBoundingClientRect();
  el.style.transform = saved;
  if (!last.width || !last.height) {
    clearMorph(el);
    mark(el, end, name);
    live.delete(el);
    return Promise.resolve();
  }
  const x = [before.left - last.left, before.top - last.top, before.width / last.width, before.height / last.height];
  const v = [0, 0, 0, 0];
  if (prev?.kind === "morph") {
    // Keep the on-screen velocity: px/s carry over; a scale's rate is re-expressed against the new size.
    v[0] = prev.v[0];
    v[1] = prev.v[1];
    v[2] = (prev.v[2] * prev.last.width) / last.width;
    v[3] = (prev.v[3] * prev.last.height) / last.height;
  }
  const radius = o.radius ?? prev?.radius ?? 0;
  el.style.transformOrigin = "0px 0px";
  mark(el, end === "open" ? "opening" : "closing", name);
  paintMorph(el, x, radius);
  /** @type {{ kind: string, x: number[], v: number[], last: DOMRect, radius: number, handle: { done: Promise<void>, stop(): void } | null }} */
  const state = { kind: "morph", x, v, last, radius, handle: null };
  live.set(el, state);
  const to = [0, 0, 1, 1];
  state.handle = loop(raf, (dt) => {
    stepSpring(x, v, to, spec, dt);
    if (atRest(x, v, to, [0.05, 0.05, 0.0005, 0.0005])) {
      clearMorph(el);
      el.dataset.state = end;
      live.delete(el);
      return true;
    }
    paintMorph(el, x, radius);
    return false;
  });
  return state.handle.done;
}

/** `translate(Xpx, Ypx) scale(SX, SY)` as [x, y, sx, sy]; identity for what it cannot read. @param {string} t */
function parseTransform(t) {
  const tr = /translate\(\s*(-?[\d.e-]+)px,\s*(-?[\d.e-]+)px\s*\)/.exec(t);
  const sc = /scale\(\s*(-?[\d.e-]+)(?:,\s*(-?[\d.e-]+))?\s*\)/.exec(t);
  return [tr ? Number(tr[1]) : 0, tr ? Number(tr[2]) : 0, sc ? Number(sc[1]) : 1, sc ? Number(sc[2] ?? sc[1]) : 1];
}

/** @type {WeakMap<Element, { left: number, top: number, width: number, height: number }>} */
const glideBase = new WeakMap();

/**
 * glide: one persistent marker travels to `toRect` (the selection ring, a list's hover pill, a segmented thumb): a
 * translate and scale from its own laid-out box, transform only, on snap unless named. The transform is its place, so
 * it stays; a second glide mid-flight bends toward the new target with its velocity. Instant under reduced motion.
 * @param {HTMLElement} marker
 * @param {{ left: number, top: number, width: number, height: number }} toRect
 * @param {LiquidOptions & { offset?: boolean }} [o]
 * @returns {Promise<void>}
 */
function glide(marker, toRect, o = {}) {
  const prev = stopLive(marker);
  const raf = rafOf(marker, o);
  let base = glideBase.get(marker);
  if (!base) {
    const saved = marker.style.transform;
    marker.style.transform = "";
    const r = marker.getBoundingClientRect();
    marker.style.transform = saved;
    base = { left: r.left, top: r.top, width: r.width || 1, height: r.height || 1 };
    glideBase.set(marker, base);
  }
  // `offset`: the rect's left and top are the translation itself and the size never scales, for a marker whose own
  // width changes (a bar whose controls change): a cached first-call size would stretch it.
  const to = o.offset
    ? [toRect.left, toRect.top, 1, 1]
    : [toRect.left - base.left, toRect.top - base.top, toRect.width / base.width, toRect.height / base.height];
  /** @param {number[]} x */
  const paint = (x) => {
    const [tx, ty, sx, sy] = /** @type {[number, number, number, number]} */ (x);
    marker.style.transformOrigin = "0px 0px";
    marker.style.transform = `translate(${r4(tx)}px, ${r4(ty)}px) scale(${r4(sx)}, ${r4(sy)})`;
  };
  if (reducedFor(marker, o)) {
    marker.dataset.motion = "fade";
    paint(to);
    live.set(marker, { kind: "glide", x: to.slice(), v: [0, 0, 0, 0], handle: null });
    return Promise.resolve();
  }
  const { name, spec } = springOf(o.spring, "snap");
  marker.dataset.motion = name;
  const x = prev?.kind === "glide" ? prev.x : parseTransform(marker.style.transform);
  const v = prev?.kind === "glide" ? prev.v : [0, 0, 0, 0];
  paint(x);
  /** @type {{ kind: string, x: number[], v: number[], handle: { done: Promise<void>, stop(): void } | null }} */
  const state = { kind: "glide", x, v, handle: null };
  live.set(marker, state);
  state.handle = loop(raf, (dt) => {
    stepSpring(x, v, to, spec, dt);
    const rest = atRest(x, v, to, [0.05, 0.05, 0.0005, 0.0005]);
    if (rest) {
      for (let i = 0; i < 4; i++) {
        x[i] = /** @type {number} */ (to[i]);
        v[i] = 0;
      }
    }
    paint(x);
    return rest;
  });
  return state.handle.done;
}

/**
 * The V3 recipes (V3-01 › Five recipes): enter, exit, morph and glide. The fifth, loop, is CSS only (animations on
 * opacity and transform of pseudo-elements, `animation: none` under reduced motion).
 */
export const liquid = Object.freeze({ enter, exit, morph, glide });
