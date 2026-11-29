// @inspa/kit/follow (#299, folded into #563): one spring follower for teammate cursors and the follow-mode camera
// (master doc › Polish › POL-Motion: "Spring. Never teleport. Follow mode's camera uses the same spring."). Driven by a
// fake requestAnimationFrame so every frame is counted: it settles on the target without passing it, sleeps once
// settled, bends on a retarget instead of jumping, lands in one frame under reduced motion, and stop() freezes it.
import { describe, expect, it } from "vitest";
import { createFollower, type FollowValue } from "../follow.js";
import { spring } from "../motion.js";

/** A fake window: rAF callbacks run only when `frame()` is called, 1000/60 ms apart. */
function fakeClock(reduced = false) {
  let id = 0;
  let now = 0;
  const pending = new Map<number, (t: number) => void>();
  let requests = 0;
  return {
    win: {
      requestAnimationFrame(cb: (t: number) => void) {
        requests++;
        pending.set(++id, cb);
        return id;
      },
      cancelAnimationFrame(n: number) {
        pending.delete(n);
      },
      matchMedia: () => ({ matches: reduced }),
    },
    /** Run one frame; false when nothing was scheduled. */
    frame(): boolean {
      if (pending.size === 0) return false;
      now += 1000 / 60;
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(now);
      return true;
    },
    get pending() {
      return pending.size;
    },
    get requests() {
      return requests;
    },
  };
}

function follower(opts: { reduced?: boolean; spring?: { stiffness: number; damping: number } } = {}) {
  const clock = fakeClock(opts.reduced);
  const frames: FollowValue[] = [];
  const f = createFollower({ spring: opts.spring ?? spring.cursor, onFrame: (v) => frames.push(v), win: clock.win });
  return { clock, frames, f };
}

describe("@inspa/kit/follow", () => {
  it("settles at 100 from 0 on spring.cursor without passing it, then sleeps", () => {
    const { clock, frames, f } = follower();
    f.set({ x: 100 });
    let n = 0;
    while (clock.frame()) if (++n > 600) throw new Error("never settled");
    expect(frames.length).toBeGreaterThan(5);
    const xs = frames.map((v) => v.x);
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]!).toBeLessThanOrEqual(100);
      expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!); // no bounce back either
    }
    expect(xs.at(-1)).toBe(100);
    expect(f.get()).toEqual({ x: 100, y: 0 });
    // Idle: nothing is scheduled, and more frames ask for nothing.
    const asked = clock.requests;
    expect(clock.pending).toBe(0);
    expect(clock.frame()).toBe(false);
    expect(clock.requests).toBe(asked);
  });

  it("is a spring, not a teleport: the first frame moves only part of the way", () => {
    const { clock, frames, f } = follower();
    f.set({ x: 100, y: -40 });
    clock.frame();
    expect(frames[0]!.x).toBeGreaterThan(0);
    expect(frames[0]!.x).toBeLessThan(20);
    expect(frames[0]!.y).toBeLessThan(0);
    expect(frames[0]!.y).toBeGreaterThan(-10);
  });

  it("wakes on set after sleeping", () => {
    const { clock, frames, f } = follower();
    f.set({ x: 10 });
    while (clock.frame());
    const before = frames.length;
    f.set({ x: 20 });
    expect(clock.pending).toBe(1);
    while (clock.frame());
    expect(frames.length).toBeGreaterThan(before);
    expect(f.get().x).toBe(20);
  });

  it("a retarget half-way keeps the value continuous and moving, with no jump", () => {
    const { clock, frames, f } = follower();
    f.set({ x: 100 });
    while (f.get().x < 50) clock.frame();
    const at = frames.length;
    const steps = frames.slice(1).map((v, i) => v.x - frames[i]!.x);
    const lastStep = steps.at(-1)!;
    f.set({ x: 0, y: 0 }); // back the other way
    clock.frame();
    const next = frames[at]!.x - frames[at - 1]!.x;
    // Velocity is kept: the next frame still moves forward (bends, does not restart from rest) and by no more than
    // the step before it, so the path is continuous.
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThanOrEqual(lastStep + 1e-9);
    while (clock.frame());
    expect(f.get().x).toBe(0);
    const all = frames.slice(1).map((v, i) => Math.abs(v.x - frames[i]!.x));
    expect(Math.max(...all)).toBeLessThan(15);
    // ... and it never passes the new target on the way back.
    expect(Math.min(...frames.slice(at).map((v) => v.x))).toBeGreaterThanOrEqual(0);
  });

  it("does not overshoot on spring.camera either, and carries scale", () => {
    const clock = fakeClock();
    const frames: FollowValue[] = [];
    const f = createFollower({ spring: spring.camera, from: { x: 0, y: 0, scale: 1 }, onFrame: (v) => frames.push(v), win: clock.win });
    f.set({ x: -300, scale: 2 });
    while (clock.frame());
    for (const v of frames) {
      expect(v.x).toBeGreaterThanOrEqual(-300);
      expect(v.scale!).toBeLessThanOrEqual(2);
    }
    expect(f.get()).toEqual({ x: -300, y: 0, scale: 2 });
  });

  it("lands in one frame under reduced motion", () => {
    const { clock, frames, f } = follower({ reduced: true });
    f.set({ x: 100, y: 50 });
    clock.frame();
    expect(frames).toEqual([{ x: 100, y: 50 }]);
    expect(clock.frame()).toBe(false);
  });

  it("reducedMotion: false overrides the OS setting", () => {
    const clock = fakeClock(true);
    const frames: FollowValue[] = [];
    const f = createFollower({ reducedMotion: false, onFrame: (v) => frames.push(v), win: clock.win });
    f.set({ x: 100 });
    clock.frame();
    expect(frames[0]!.x).toBeLessThan(100);
  });

  it("jump lands in the next frame with no motion", () => {
    const { clock, frames, f } = follower();
    f.jump({ x: 7, y: 8 });
    expect(f.get()).toEqual({ x: 7, y: 8 });
    clock.frame();
    expect(frames).toEqual([{ x: 7, y: 8 }]);
    expect(clock.pending).toBe(0);
  });

  it("stop() freezes the value where it is, and a later set starts from there at rest", () => {
    const { clock, frames, f } = follower({ spring: spring.camera });
    f.set({ x: 200 });
    for (let i = 0; i < 5; i++) clock.frame();
    const frozen = f.get().x;
    expect(frozen).toBeGreaterThan(0);
    expect(frozen).toBeLessThan(200);
    f.stop();
    expect(clock.pending).toBe(0);
    const count = frames.length;
    expect(clock.frame()).toBe(false);
    expect(frames.length).toBe(count);
    expect(f.get().x).toBe(frozen);
    f.set({ x: frozen - 100 });
    clock.frame();
    // From rest at `frozen`: the first step goes towards the new target, not on with the old velocity.
    expect(frames.at(-1)!.x).toBeLessThan(frozen);
    expect(frames.at(-1)!.x).toBeGreaterThan(frozen - 100);
  });

  it("a long frame gap keeps moving instead of jumping to the target", () => {
    const clock = fakeClock();
    const frames: FollowValue[] = [];
    const held: { cb?: (t: number) => void } = {};
    const win = { ...clock.win, requestAnimationFrame: (c: (t: number) => void) => ((held.cb = c), 1) };
    const f = createFollower({ onFrame: (v) => frames.push(v), win });
    f.set({ x: 1000 });
    held.cb!(0);
    held.cb!(5000); // a stalled tab: five seconds later
    expect(frames.at(-1)!.x).toBeLessThan(1000);
  });

  it("set to where it already is schedules nothing", () => {
    const { clock, f } = follower();
    f.set({ x: 0, y: 0 });
    expect(clock.pending).toBe(0);
  });
});
