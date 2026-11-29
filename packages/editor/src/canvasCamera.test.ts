// @vitest-environment jsdom
// The camera's moving parts on the canvas (#405, master doc › E03 SH-2): one animation slot for the F flight and the
// soft bounds' ease back, any input stops it where it is, reduced motion jumps; the view store's selection (a
// marquee selects several frames, F flies to the first).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundCamera, type Box } from "./camera.js";
import { createCameraMotion, WHEEL_IDLE_MS } from "./canvasCamera.js";
import { createViewStore } from "./view.js";

const W = 1440;
const H = 900;
const CONTENT: Box = { x: 0, y: 0, w: 1280, h: 800 };

let now = 0;
let queue: Array<[number, FrameRequestCallback]> = [];
let nextId = 1;

/** Runs animation frames 16 ms apart until none is left, or `max` of them. */
function frames(max = 200) {
  for (let i = 0; i < max && queue.length; i++) {
    now += 16;
    const run = queue;
    queue = [];
    for (const [, cb] of run) cb(now);
  }
}

beforeEach(() => {
  now = 0;
  queue = [];
  vi.useFakeTimers();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.push([id, cb]);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue = queue.filter(([i]) => i !== id);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(reducedMotion = false) {
  const view = createViewStore({ reducedMotion });
  const flying: boolean[] = [];
  const motion = createCameraMotion(
    view,
    () => ({ w: W, h: H }),
    () => CONTENT,
    (f) => flying.push(f),
  );
  return { view, motion, flying };
}

describe("the F flight on the canvas", () => {
  it("flies frame by frame and lands on the target", () => {
    const { view, motion, flying } = setup();
    const to = { x: -2000, y: -400, zoom: 1 };
    motion.fly(to);
    expect(motion.flying()).toBe(true);
    expect(flying).toEqual([true]);
    frames();
    expect(view.getState().camera).toBe(to);
    expect(motion.flying()).toBe(false);
    expect(flying).toEqual([true, false]);
  });

  it("stops where it is on any input", () => {
    const { view, motion, flying } = setup();
    const to = { x: -20000, y: -400, zoom: 1 };
    motion.fly(to);
    frames(6);
    const mid = view.getState().camera;
    motion.stop();
    frames();
    expect(view.getState().camera).toBe(mid);
    expect(mid).not.toEqual(to);
    expect(flying).toEqual([true, false]);
  });

  it("is a jump with reduced motion", () => {
    const { view, motion, flying } = setup(true);
    const to = { x: -2000, y: -400, zoom: 1 };
    motion.fly(to);
    expect(view.getState().camera).toBe(to);
    expect(motion.flying()).toBe(false);
    expect(flying).toEqual([true, false]);
  });
});

describe("the soft bounds on the canvas", () => {
  const past = { x: 9000, y: 0, zoom: 1 };

  it("ease the camera back once it is past them", () => {
    const { view, motion } = setup();
    view.getState().setCamera(past);
    motion.settle();
    frames(3);
    const x = view.getState().camera.x;
    expect(x).toBeLessThan(past.x);
    expect(x).toBeGreaterThan(boundCamera(past, CONTENT, W, H).x);
    frames();
    expect(view.getState().camera).toEqual(boundCamera(past, CONTENT, W, H));
  });

  it("leave a camera inside them alone", () => {
    const { view, motion } = setup();
    const inside = { x: 50, y: 40, zoom: 1 };
    view.getState().setCamera(inside);
    motion.settle();
    frames();
    expect(view.getState().camera).toBe(inside);
  });

  it("wait for the wheel to be still, and any input cancels the wait", () => {
    const { view, motion } = setup();
    view.getState().setCamera(past);
    motion.settleSoon();
    vi.advanceTimersByTime(WHEEL_IDLE_MS - 10);
    motion.settleSoon();
    vi.advanceTimersByTime(WHEEL_IDLE_MS - 10);
    frames();
    expect(view.getState().camera).toBe(past);
    motion.stop();
    vi.advanceTimersByTime(WHEEL_IDLE_MS * 2);
    frames();
    expect(view.getState().camera).toBe(past);
    motion.settleSoon();
    vi.advanceTimersByTime(WHEEL_IDLE_MS);
    frames();
    expect(view.getState().camera).toEqual(boundCamera(past, CONTENT, W, H));
  });

  it("jump back with reduced motion", () => {
    const { view, motion } = setup(true);
    view.getState().setCamera(past);
    motion.settle();
    expect(view.getState().camera).toEqual(boundCamera(past, CONTENT, W, H));
  });

  it("and a flight share one slot: flying stops an ease back", () => {
    const { view, motion } = setup();
    view.getState().setCamera(past);
    motion.settle();
    frames(2);
    const to = { x: -100, y: -100, zoom: 0.5 };
    motion.fly(to);
    frames();
    expect(view.getState().camera).toBe(to);
  });
});

describe("the selection", () => {
  it("is one frame from select, several from a marquee, and nothing from either's empty call", () => {
    const view = createViewStore();
    view.getState().select("a");
    expect(view.getState().selected).toBe("a");
    expect(view.getState().selection).toEqual(["a"]);
    view.getState().selectMany(["b", "c"]);
    expect(view.getState().selected).toBe("b");
    expect(view.getState().selection).toEqual(["b", "c"]);
    const before = view.getState();
    view.getState().selectMany(["b", "c"]);
    expect(view.getState()).toBe(before);
    view.getState().select("b");
    expect(view.getState().selection).toEqual(["b"]);
    view.getState().selectMany([]);
    expect(view.getState().selected).toBeNull();
    expect(view.getState().selection).toEqual([]);
    view.getState().select("a");
    view.getState().select(null);
    expect(view.getState().selection).toEqual([]);
  });
});
