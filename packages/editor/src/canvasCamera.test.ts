// @vitest-environment jsdom
// The camera's moving parts on the canvas (#405, master doc › E03 SH-2): one animation slot for the F flight and the
// soft bounds' ease back, any input stops it where it is, reduced motion jumps; the view store's selection (a
// marquee selects several frames, F flies to the first); a WebKit pinch (gesture events).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundCamera, toCanvas, type Box } from "./camera.js";
import {
  createCameraMotion,
  listenPinch,
  WHEEL_IDLE_MS,
} from "./canvasCamera.js";
import { zoomAt } from "./doc.js";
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

// In the reverse order of beforeEach (#322). The stubs were made over the fake timers, so unstubbing puts the fake
// requestAnimationFrame back; useRealTimers must come after it to put the real one back. The other way round, the
// window kept a dead clock's requestAnimationFrame that never calls back, and the next jsdom file in the worker
// (`isolate: false`) hung on its frames: kit reorder.test.ts failed, overlay hot-update tests timed out.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
    view.getState().setCamera(past, "user");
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
    view.getState().setCamera(inside, "user");
    motion.settle();
    frames();
    expect(view.getState().camera).toBe(inside);
  });

  it("wait for the wheel to be still, and any input cancels the wait", () => {
    const { view, motion } = setup();
    view.getState().setCamera(past, "user");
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
    view.getState().setCamera(past, "user");
    motion.settle();
    expect(view.getState().camera).toEqual(boundCamera(past, CONTENT, W, H));
  });

  it("and a flight share one slot: flying stops an ease back", () => {
    const { view, motion } = setup();
    view.getState().setCamera(past, "user");
    motion.settle();
    frames(2);
    const to = { x: -100, y: -100, zoom: 0.5 };
    motion.fly(to);
    frames();
    expect(view.getState().camera).toBe(to);
  });
});

describe("the camera spring after a frame (#1447)", () => {
  it("writes no camera in its first frame, then glides to the target", () => {
    const { view, motion, flying } = setup();
    const start = view.getState().camera;
    const to = { x: start.x - 300, y: start.y, zoom: start.zoom };
    motion.glideTo(to, "glide", { afterFrame: true });
    expect(flying).toEqual([true]);
    expect(motion.target()).toEqual(to);
    frames(1);
    expect(view.getState().camera).toBe(start);
    frames(1);
    expect(view.getState().camera.x).toBeLessThan(start.x);
    frames();
    expect(view.getState().camera).toEqual(to);
    expect(flying).toEqual([true, false]);
  });

  it("stops on input before its first move", () => {
    const { view, motion } = setup();
    const start = view.getState().camera;
    motion.glideTo(
      { x: start.x - 300, y: start.y, zoom: start.zoom },
      "glide",
      { afterFrame: true },
    );
    motion.stop();
    frames();
    expect(view.getState().camera).toBe(start);
    expect(motion.target()).toBeNull();
  });

  it("moves in its first frame without it", () => {
    const { view, motion } = setup();
    const start = view.getState().camera;
    motion.glideTo({ x: start.x - 300, y: start.y, zoom: start.zoom }, "glide");
    frames(1);
    expect(view.getState().camera.x).toBeLessThan(start.x);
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

describe("a WebKit pinch (gesture events, SH-2)", () => {
  /** A synthetic GestureEvent: jsdom has no such class, and Chromium can't make a real one. */
  function gesture(
    el: Element,
    type: string,
    props: { scale?: number; clientX?: number; clientY?: number },
  ) {
    const e = Object.assign(
      new Event(type, { cancelable: true, bubbles: true }),
      props,
    );
    el.dispatchEvent(e);
    return e;
  }

  function pinchSetup() {
    const { view, motion } = setup();
    const el = document.createElement("div");
    document.body.append(el);
    const pinch = listenPinch(el, {
      zoomBy: (factor, x, y) =>
        view
          .getState()
          .setCamera(zoomAt(view.getState().camera, factor, x, y), "user"),
      stop: motion.stop,
      settleSoon: motion.settleSoon,
    });
    return { view, motion, el, pinch };
  }

  it("zooms by each change's ratio to the last, about the pointer, and never lets WebKit magnify the page", () => {
    const { view, el, pinch } = pinchSetup();
    const under = toCanvas(view.getState().camera, 300, 200);
    expect(
      gesture(el, "gesturestart", { scale: 1, clientX: 300, clientY: 200 })
        .defaultPrevented,
    ).toBe(true);
    expect(pinch.active()).toBe(true);
    expect(
      gesture(el, "gesturechange", { scale: 2, clientX: 300, clientY: 200 })
        .defaultPrevented,
    ).toBe(true);
    expect(view.getState().camera.zoom).toBeCloseTo(2, 9);
    gesture(el, "gesturechange", { scale: 3, clientX: 300, clientY: 200 });
    expect(view.getState().camera.zoom).toBeCloseTo(3, 9);
    gesture(el, "gesturechange", { scale: 1.5, clientX: 300, clientY: 200 });
    expect(view.getState().camera.zoom).toBeCloseTo(1.5, 9);
    // The canvas point under the pointer stays under it (< 1 px drift on screen).
    const now = toCanvas(view.getState().camera, 300, 200);
    expect(
      Math.abs(now.x - under.x) * view.getState().camera.zoom,
    ).toBeLessThan(1);
    expect(
      Math.abs(now.y - under.y) * view.getState().camera.zoom,
    ).toBeLessThan(1);
    expect(
      gesture(el, "gestureend", { scale: 1.5, clientX: 300, clientY: 200 })
        .defaultPrevented,
    ).toBe(true);
    expect(pinch.active()).toBe(false);
    pinch.detach();
  });

  it("clamps to 4% and 400% like every zoom", () => {
    const { view, el, pinch } = pinchSetup();
    gesture(el, "gesturestart", { scale: 1, clientX: 0, clientY: 0 });
    gesture(el, "gesturechange", { scale: 50, clientX: 0, clientY: 0 });
    expect(view.getState().camera.zoom).toBe(4);
    gesture(el, "gesturechange", { scale: 0.001, clientX: 0, clientY: 0 });
    expect(view.getState().camera.zoom).toBe(0.04);
    pinch.detach();
  });

  it("anchors at the last pointer when the event has none", () => {
    const { view, el, pinch } = pinchSetup();
    el.dispatchEvent(
      Object.assign(new Event("pointermove"), { clientX: 400, clientY: 100 }),
    );
    gesture(el, "gesturestart", { scale: 1 });
    gesture(el, "gesturechange", { scale: 2 });
    expect(view.getState().camera).toEqual({ x: -400, y: -100, zoom: 2 });
    pinch.detach();
  });

  it("stops a flight where it is, then eases back inside the soft bounds once the pinch is still", () => {
    const { view, motion, el, pinch } = pinchSetup();
    motion.fly({ x: -20000, y: -400, zoom: 1 });
    frames(6);
    gesture(el, "gesturestart", { scale: 1, clientX: 0, clientY: 0 });
    expect(motion.flying()).toBe(false);
    // Out far enough, about a far corner, that the content is past the soft bounds.
    gesture(el, "gesturechange", { scale: 0.05, clientX: 0, clientY: 0 });
    gesture(el, "gestureend", { scale: 0.05, clientX: 0, clientY: 0 });
    const pinched = view.getState().camera;
    expect(boundCamera(pinched, CONTENT, W, H)).not.toEqual(pinched);
    vi.advanceTimersByTime(WHEEL_IDLE_MS);
    frames();
    const end = view.getState().camera;
    expect(boundCamera(end, CONTENT, W, H)).toEqual(end);
    pinch.detach();
  });

  it("never eases during a pinch: fingers held still past the wheel's wait, then on, zoom straight from where they were", () => {
    const { view, el, pinch } = pinchSetup();
    // Panned well past the soft bounds: an ease would pull the camera back.
    view.getState().setCamera({ x: 9000, y: 0, zoom: 1 }, "user");
    gesture(el, "gesturestart", { scale: 1, clientX: 0, clientY: 0 });
    gesture(el, "gesturechange", { scale: 1.2, clientX: 0, clientY: 0 });
    const held = view.getState().camera;
    expect(boundCamera(held, CONTENT, W, H)).not.toEqual(held);
    vi.advanceTimersByTime(WHEEL_IDLE_MS * 3);
    frames(30);
    expect(view.getState().camera).toBe(held);
    gesture(el, "gesturechange", { scale: 1.5, clientX: 0, clientY: 0 });
    const on = zoomAt(held, 1.5 / 1.2, 0, 0);
    expect(view.getState().camera).toEqual(on);
    vi.advanceTimersByTime(WHEEL_IDLE_MS * 3);
    frames(30);
    expect(view.getState().camera).toEqual(on);
    // The ease back comes only once the pinch ends.
    gesture(el, "gestureend", { scale: 1.5, clientX: 0, clientY: 0 });
    vi.advanceTimersByTime(WHEEL_IDLE_MS);
    frames();
    const end = view.getState().camera;
    expect(boundCamera(end, CONTENT, W, H)).toEqual(end);
    pinch.detach();
  });

  it("a change stops an ease back already under way where it is", () => {
    const { view, motion, el, pinch } = pinchSetup();
    view.getState().setCamera({ x: 9000, y: 0, zoom: 1 }, "user");
    motion.settle();
    frames(3);
    const mid = view.getState().camera;
    expect(mid.x).toBeLessThan(9000);
    // A change with no start seen (the pinch began before the canvas listened) still stops it.
    gesture(el, "gesturechange", { scale: 1, clientX: 0, clientY: 0 });
    frames();
    expect(view.getState().camera).toBe(mid);
    pinch.detach();
  });

  it("does nothing once detached", () => {
    const { view, el, pinch } = pinchSetup();
    pinch.detach();
    const before = view.getState().camera;
    gesture(el, "gesturestart", { scale: 1, clientX: 0, clientY: 0 });
    const e = gesture(el, "gesturechange", {
      scale: 2,
      clientX: 0,
      clientY: 0,
    });
    expect(e.defaultPrevented).toBe(false);
    expect(view.getState().camera).toBe(before);
  });
});

describe("camera requests on the running spring (CS-1)", () => {
  it("a pan-only request bending a running fit keeps the fit's label, so no pan-only move zooms", async () => {
    const { breaksRule } = await import("./cameraRequest.js");
    const { view, motion } = setup();
    view.getState().setCamera({ x: 0, y: 0, zoom: 1 }, "user");
    motion.glideTo({ x: 100, y: 50, zoom: 0.5 }, "camera", { kind: "fit" });
    frames(3);
    // The chrome changes mid-fit (a resize): a pan of the running spring's target.
    motion.panBy(40, 0, "camera", "chrome");
    frames();
    const moves = view.getState().cameraTrace().slice(1);
    expect(moves.length).toBeGreaterThan(3);
    expect(moves.every((m) => m.kind === "fit")).toBe(true);
    expect(moves.some(breaksRule)).toBe(false);
    expect(view.getState().camera).toEqual({ x: 140, y: 50, zoom: 0.5 });
  });

  it("a pan-only spring keeps the label of the latest pan-only request", () => {
    const { view, motion } = setup();
    view.getState().setCamera({ x: 0, y: 0, zoom: 1 }, "user");
    motion.panBy(-200, 0, "glide", "panel");
    frames(2);
    motion.panBy(30, 0, "glide", "chrome");
    frames();
    const kinds = new Set(
      view
        .getState()
        .cameraTrace()
        .slice(1)
        .map((m) => m.kind),
    );
    expect([...kinds]).toEqual(["panel", "chrome"]);
    expect(view.getState().camera.zoom).toBe(1);
  });
});
