// @inspa/kit/follow: one spring follower for teammate cursors and the follow-mode camera (#299, folded into #563).
// Master doc › Polish › POL-Motion › Every moment, specified: "Teammate cursors: drawn every frame, eased between
// network updates. Spring. Never teleport. Follow mode's camera uses the same spring." and How it's built: "The camera
// and cursors write transforms outside React on requestAnimationFrame". Plain ESM, no React, no dependency: each rAF
// tick integrates a damped spring (mass 1) for x, y and an optional scale and hands the value to `onFrame`; the caller
// writes the transform. Like sampleSpring (motion.js) it never passes the target (POL-Feel: no bounce or overshoot).

import { prefersReducedMotion, spring as springs } from "./motion.js";

/** Integration step in seconds: small enough that semi-implicit Euler is stable for every kit spring. */
const STEP = 1 / 240;
/** The longest frame gap integrated at once (s): after a stalled tab the value keeps moving, it never jumps. */
const MAX_GAP = 1 / 15;
/** The first tick after waking has no previous timestamp: it advances one 60 Hz frame. */
const FIRST = 1 / 60;
/** Settled: every axis this close to its target (px, or scale units for `scale`) and this slow (per second). */
const REST = { x: 0.05, y: 0.05, scale: 0.0005 };
const REST_SPEED = { x: 1, y: 1, scale: 0.01 };
const AXES = /** @type {const} */ (["x", "y", "scale"]);

/**
 * @typedef {{ x: number, y: number, scale?: number }} FollowValue
 * @typedef {{ x?: number, y?: number, scale?: number }} FollowTarget
 * @typedef {{
 *   requestAnimationFrame: (cb: (now: number) => void) => number,
 *   cancelAnimationFrame: (id: number) => void,
 *   matchMedia?: (query: string) => { matches: boolean },
 * }} FrameClock
 */

/**
 * A spring follower. `set(target)` eases towards the target on requestAnimationFrame and calls `onFrame(value)` once
 * per frame until it settles, then sleeps (no rAF) until the next `set`. A `set` mid-flight retargets and keeps the
 * velocity, so a new network update bends the path instead of restarting it. `jump(target)` lands there in the next
 * frame with no motion; under reduced motion `set` does the same. `stop()` freezes the value where it is (any input
 * cancels a camera move where it is) and a later `set` starts from there, at rest. `get()` reads the current value.
 * Axes left out of a target keep their current target; `scale` is reported only when `from` or a target gave one.
 * @param {{
 *   onFrame: (value: FollowValue) => void,
 *   spring?: { stiffness: number, damping: number, mass?: number },
 *   from?: FollowTarget,
 *   reducedMotion?: boolean,
 *   win?: FrameClock,
 * }} options `spring` defaults to spring.cursor (pass spring.camera for the camera); `reducedMotion` overrides the OS
 *   setting; `win` is the window whose requestAnimationFrame drives it (tests pass a fake clock).
 * @returns {{
 *   set: (target: FollowTarget) => void,
 *   jump: (target: FollowTarget) => void,
 *   stop: () => void,
 *   get: () => FollowValue,
 * }}
 */
export function createFollower(options) {
  const { onFrame } = options;
  const s = options.spring ?? springs.cursor;
  const mass = s.mass ?? 1;
  const win = /** @type {FrameClock | undefined} */ (options.win ?? (typeof window === "undefined" ? undefined : window));
  const from = options.from ?? {};
  let hasScale = typeof from.scale === "number";
  const pos = { x: from.x ?? 0, y: from.y ?? 0, scale: from.scale ?? 1 };
  const vel = { x: 0, y: 0, scale: 0 };
  const target = { ...pos };
  /** @type {number | null} */
  let frame = null;
  /** @type {number | null} */
  let last = null;
  let moving = false;

  const reduced = () => options.reducedMotion ?? prefersReducedMotion(/** @type {any} */ (win));

  /** @returns {FollowValue} */
  const value = () => (hasScale ? { x: pos.x, y: pos.y, scale: pos.scale } : { x: pos.x, y: pos.y });

  /** @param {FollowTarget} t */
  const aim = (t) => {
    for (const k of AXES) {
      const v = t[k];
      if (typeof v === "number" && Number.isFinite(v)) target[k] = v;
    }
    if (typeof t.scale === "number") hasScale = true;
  };

  const cancel = () => {
    if (frame !== null && win) win.cancelAnimationFrame(frame);
    frame = null;
    last = null;
  };

  const schedule = () => {
    if (frame !== null || !win) return;
    frame = win.requestAnimationFrame(tick);
  };

  /** @param {number} dt seconds */
  const integrate = (dt) => {
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      for (const k of AXES) {
        const before = target[k] - pos[k];
        if (before === 0 && vel[k] === 0) continue;
        const accel = (s.stiffness * before - s.damping * vel[k]) / mass;
        vel[k] += accel * h;
        pos[k] += vel[k] * h;
        const after = target[k] - pos[k];
        // Never pass the target: crossing it lands on it, at rest (an underdamped spring stops where it first
        // reaches the target). Moving away from a target that was retargeted behind it is not a crossing.
        if (before !== 0 && Math.sign(after) !== Math.sign(before)) {
          pos[k] = target[k];
          vel[k] = 0;
        }
      }
    }
  };

  const settled = () =>
    AXES.every((k) => Math.abs(target[k] - pos[k]) <= REST[k] && Math.abs(vel[k]) <= REST_SPEED[k]);

  /** @param {number} now */
  function tick(now) {
    frame = null;
    if (moving) {
      const dt = last === null ? FIRST : Math.min(Math.max(0, (now - last) / 1000), MAX_GAP);
      last = now;
      integrate(dt);
      if (settled()) {
        for (const k of AXES) {
          pos[k] = target[k];
          vel[k] = 0;
        }
        moving = false;
        last = null;
      }
    }
    onFrame(value());
    if (moving) schedule();
  }

  /** @param {FollowTarget} t */
  const jump = (t) => {
    aim(t);
    for (const k of AXES) {
      pos[k] = target[k];
      vel[k] = 0;
    }
    moving = false;
    last = null;
    schedule();
  };

  return {
    set(t) {
      if (reduced()) {
        jump(t);
        return;
      }
      aim(t);
      if (settled()) return;
      moving = true;
      schedule();
    },
    jump,
    stop() {
      cancel();
      moving = false;
      for (const k of AXES) {
        target[k] = pos[k];
        vel[k] = 0;
      }
    },
    get: value,
  };
}
