// Where the rail's camera moves go (#546, master doc › E02 Inventory, Geometry; E08 PN-2, PN-3): a row's click
// centres its frame clear of the open panel at the zoom you're at (zooming out only when it doesn't fit), a
// double-click fits it at most at 100% as F does, and a panel opening over the selection moves it clear by the
// overlap plus 24 px. The camera moves themselves play on camera.ts's runFlight; the panel's ease is 220 ms in-out.
import { describe, expect, it } from "vitest";
import type { Camera, FlightClock } from "../camera.js";
import { HEADER_ROOM } from "../doc.js";
import { createViewStore } from "../view.js";
import { createPanelCamera } from "./flights.js";
import { CAMERA_SHIFT_MS, cameraShiftProgress } from "../camera.js";
import {
  cameraNudge,
  clearOfPanel,
  clearOfPanelAll,
  CLEAR,
  easeInOut,
  flyTarget,
  focusTarget,
  frameBox,
  insetsFor,
  panelRight,
  safeArea,
  SHIFT_MS,
  shiftFlight,
} from "./geometry.js";

const VW = 1440;
const VH = 900;
const frame = { x: 1000, y: 400, w: 1280, h: 800 };
const screenBox = (cam: Camera, f = frame) => {
  const b = frameBox(f);
  return {
    left: b.x * cam.zoom + cam.x,
    right: (b.x + b.w) * cam.zoom + cam.x,
    top: b.y * cam.zoom + cam.y,
    bottom: (b.y + b.h) * cam.zoom + cam.y,
  };
};

describe("T-LS-02: the canvas safe area and the camera nudge (V3-06 › Safe area)", () => {
  it("safeArea({panel: 248, inspector: 296}) at 1440 × 900 runs x 305 → 1116", () => {
    expect(safeArea({ panel: 248, inspector: 296 }, VW)).toEqual({ left: 305, right: 1116 });
    // Closed: the rail alone (44 wide); no inspector: the right window edge's 12 px.
    expect(safeArea({ panel: null, inspector: null }, VW)).toEqual({ left: 12 + 44, right: VW - 12 });
  });

  it("cameraNudge brings a covered frame fully inside, and is 0 when it is inside already", () => {
    const safe = { left: 305, right: 1116 };
    expect(cameraNudge({ left: 400, right: 900 }, safe)).toBe(0);
    expect(cameraNudge({ left: 200, right: 700 }, safe)).toBe(105);
    expect(cameraNudge({ left: 900, right: 1200 }, safe)).toBe(-84);
    // Wider than the safe area: its left edge comes in, the rest runs under the inspector.
    expect(cameraNudge({ left: 100, right: 1400 }, safe)).toBe(205);
  });
});

describe("rail geometry", () => {
  it("the panel's edge is 12 + 44 + 1 + its width (V3-06); the free canvas starts 24 px past it", () => {
    expect(panelRight(248)).toBe(305);
    expect(insetsFor(248).left).toBe(305 + CLEAR);
    expect(insetsFor(null).left).toBe(48);
    expect(frameBox(frame)).toEqual({
      x: 1000,
      y: 400 - HEADER_ROOM,
      w: 1280,
      h: 800 + HEADER_ROOM,
    });
  });

  it("a click keeps the zoom when the frame fits there, centred right of the panel", () => {
    const cam = { x: -200, y: 50, zoom: 0.25 };
    const to = flyTarget(cam, frame, VW, VH, 264);
    expect(to.zoom).toBe(0.25);
    const s = screenBox(to);
    const free = insetsFor(264);
    expect((s.left + s.right) / 2).toBeCloseTo(free.left + (VW - free.left - free.right) / 2, 6);
    expect(s.left).toBeGreaterThan(panelRight(264));
  });

  it("a click zooms out only as far as the frame needs to fit", () => {
    const to = flyTarget({ x: 0, y: 0, zoom: 1 }, frame, VW, VH, 264);
    expect(to.zoom).toBeLessThan(1);
    const s = screenBox(to);
    expect(s.left).toBeGreaterThanOrEqual(insetsFor(264).left - 1e-6);
    expect(s.right).toBeLessThanOrEqual(VW - insetsFor(264).right + 1e-6);
  });

  it("a double-click fits the frame as F does, at most at 100%", () => {
    const small = { x: 10, y: 10, w: 200, h: 120 };
    expect(focusTarget(small, VW, VH, null).zoom).toBe(1);
    const to = focusTarget(frame, VW, VH, 300);
    const s = screenBox(to);
    expect(s.left).toBeGreaterThanOrEqual(panelRight(300) + CLEAR - 1e-6);
  });

  it("a panel opening over the selected frame moves it clear by the overlap plus 24 px, else nothing", () => {
    const cam = { x: -300, y: 0, zoom: 0.5 };
    const before = screenBox(cam);
    const to = clearOfPanel(cam, frame, VW, VH, 264)!;
    expect(to.zoom).toBe(0.5);
    expect(to.y).toBe(0);
    expect(screenBox(to).left).toBeCloseTo(panelRight(264) + 24, 6);
    expect(to.x - cam.x).toBeCloseTo(panelRight(264) + 24 - before.left, 6);
    // Already right of the panel, wholly to its left, above or below it: nothing moves.
    expect(clearOfPanel({ x: 0, y: 0, zoom: 0.5 }, frame, VW, VH, 264)).toBeNull();
    expect(clearOfPanel({ x: -2400, y: 0, zoom: 1 }, frame, VW, VH, 264)).toBeNull();
    expect(clearOfPanel({ x: -500, y: -2000, zoom: 1 }, frame, VW, VH, 264)).toBeNull();
    expect(clearOfPanel({ x: -500, y: 600, zoom: 1 }, frame, VW, VH, 264)).toBeNull();
  });

  it("several selected frames: the one furthest under the panel sets the shift; frames clear of it never move it (#1157)", () => {
    const cam = { x: -300, y: 0, zoom: 0.5 };
    // A second frame further left than `frame` (so further under the panel), and one far right, clear of it.
    const left = { x: 700, y: 400, w: 400, h: 300 };
    const right = { x: 3000, y: 400, w: 400, h: 300 };
    const to = clearOfPanelAll(cam, [frame, left, right], VW, VH, 264)!;
    expect(to).toEqual(clearOfPanel(cam, left, VW, VH, 264));
    expect(screenBox(to, left).left).toBeCloseTo(panelRight(264) + CLEAR, 6);
    expect(screenBox(to, frame).left).toBeGreaterThan(panelRight(264) + CLEAR);
    // The first selected frame clear of the panel, a later one under it: the camera still moves (the rail read only the first).
    expect(clearOfPanel(cam, right, VW, VH, 264)).toBeNull();
    expect(clearOfPanelAll(cam, [right, left], VW, VH, 264)).toEqual(clearOfPanel(cam, left, VW, VH, 264));
    // None under it (right of the panel, or below its rows): null.
    const below = { x: 700, y: 3000, w: 400, h: 300 };
    expect(clearOfPanelAll(cam, [right, below], VW, VH, 264)).toBeNull();
    expect(clearOfPanelAll(cam, [], VW, VH, 264)).toBeNull();
  });
});

describe("the camera moves", () => {
  function fakeClock() {
    let t = 0;
    const queue = new Map<number, () => void>();
    let id = 0;
    const clock: FlightClock = {
      now: () => t,
      frame: (cb) => {
        queue.set(++id, cb);
        return id;
      },
      cancel: (n) => void queue.delete(n),
    };
    const tick = (ms: number) => {
      t += ms;
      const cbs = [...queue.values()];
      queue.clear();
      for (const cb of cbs) cb();
    };
    return { clock, tick, pending: () => queue.size };
  }

  it("the ease clear of a panel runs on springs.camera over --dur-camera (V3-01), a jump under reduced motion", () => {
    const from = { x: 0, y: 0, zoom: 1 };
    const to = { x: 100, y: 0, zoom: 1 };
    const f = shiftFlight(from, to);
    expect(SHIFT_MS).toBe(CAMERA_SHIFT_MS);
    expect(f.duration).toBe(360);
    expect(f.at(0)).toEqual(from);
    // The spring's curve, not --ease-in-out's symmetric S: it leaves fast and settles slowly, never past the target.
    for (let t = 0; t <= SHIFT_MS; t += 12) expect(f.at(t).x).toBeCloseTo(100 * cameraShiftProgress(t), 6);
    expect(f.at(SHIFT_MS / 2).x).toBeGreaterThan(75);
    let last = 0;
    for (let t = 0; t <= SHIFT_MS; t += 6) {
      const x = f.at(t).x;
      expect(x).toBeGreaterThanOrEqual(last);
      expect(x).toBeLessThanOrEqual(100);
      last = x;
    }
    expect(f.at(SHIFT_MS)).toEqual(to);
    expect(shiftFlight(from, to, true).duration).toBe(0);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
  });

  it("plays to the end, and any other camera change stops it where it is", () => {
    const view = createViewStore({ reducedMotion: false });
    const { clock, tick, pending } = fakeClock();
    const cam = createPanelCamera(view, () => ({ w: VW, h: VH }), clock);
    const to = { x: 500, y: 0, zoom: 1 };
    cam.shift(to);
    tick(SHIFT_MS + 10);
    expect(view.getState().camera).toEqual(to);
    expect(pending()).toBe(0);

    cam.fly({ x: -3000, y: 0, zoom: 0.5 });
    tick(50);
    const mid = view.getState().camera;
    expect(mid).not.toEqual(to);
    // A wheel, say: the camera is someone else's now.
    view.getState().setCamera({ ...mid, x: mid.x + 7 }, "user");
    tick(1000);
    expect(view.getState().camera.x).toBe(mid.x + 7);
    expect(pending()).toBe(0);
  });

  it("reduced motion jumps", () => {
    const view = createViewStore({ reducedMotion: true });
    const { clock, pending } = fakeClock();
    const cam = createPanelCamera(view, () => ({ w: VW, h: VH }), clock);
    cam.fly({ x: 10, y: 20, zoom: 0.5 });
    expect(view.getState().camera).toEqual({ x: 10, y: 20, zoom: 0.5 });
    expect(pending()).toBe(0);
  });
});
