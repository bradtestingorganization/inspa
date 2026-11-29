// Types for @inspa/kit/follow (follow.js): one spring follower for teammate cursors and the camera (#299, #563).

import type { SpringOptions } from "./motion";

/** A follower's value: x and y in px, and scale when `from` or a target gave one. */
export interface FollowValue {
  x: number;
  y: number;
  scale?: number;
}

/** A target: axes left out keep their current target. */
export interface FollowTarget {
  x?: number;
  y?: number;
  scale?: number;
}

/** The window (or a fake clock in tests) whose requestAnimationFrame drives the follower. */
export interface FrameClock {
  requestAnimationFrame: (cb: (now: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
  matchMedia?: (query: string) => { matches: boolean };
}

export interface FollowerOptions {
  /** Called once per animation frame while it moves, and once after a jump; the caller writes the transform. */
  onFrame: (value: FollowValue) => void;
  /** Defaults to spring.cursor; pass spring.camera for the follow-mode camera. */
  spring?: SpringOptions;
  /** Where it starts (default x 0, y 0, no scale). */
  from?: FollowTarget;
  /** Overrides the OS reduced-motion setting. */
  reducedMotion?: boolean;
  /** Defaults to `window`. */
  win?: FrameClock;
}

export interface Follower {
  /** Ease towards `target`, keeping the current velocity (a retarget bends the path); a jump under reduced motion. */
  set: (target: FollowTarget) => void;
  /** Land on `target` in the next frame, with no motion. */
  jump: (target: FollowTarget) => void;
  /** Freeze where it is, at rest; a later `set` starts from there. */
  stop: () => void;
  /** The current value. */
  get: () => FollowValue;
}

/**
 * A damped spring (mass 1 unless given) for x, y and an optional scale on requestAnimationFrame. Never passes the
 * target, sleeps once settled and wakes on `set`.
 */
export declare function createFollower(options: FollowerOptions): Follower;
