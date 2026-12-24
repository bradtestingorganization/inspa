import { springs } from "@inspa/kit/motion";
import { describe, expect, it } from "vitest";
import { clearShift, panelRect, RAIL_EDGE } from "./inspector/glide.js";
import {
  boundCamera,
  boxesInMarquee,
  clearOfChrome,
  CAMERA_MAX_ZOOM,
  createCameraSpring,
  fitFrames,
  HEADER_LANE,
  keepInSafe,
  shiftKeepingRoom,
  safeArea,
  CAMERA_MIN_ZOOM,
  createFlight,
  easeCamera,
  fitBox,
  FLIGHT_MAX_MS,
  FLIGHT_MIN_MS,
  gridSpacing,
  hasSavedCamera,
  loadCamera,
  runFlight,
  saveCamera,
  springProgress,
  SPRING_CAMERA,
  readoutStep,
  stepCamera,
  stepZoom,
  toCanvas,
  unionBox,
  ZOOM_PRESETS,
  zoomCameraAt,
  type Camera,
} from "./camera.js";

const VW = 1440;
const VH = 900;

describe("zoom presets (SH-2: ⌘+ / ⌘−)", () => {
  it("are 4, 10, 25, 50, 75, 100, 150, 200 and 400%", () => {
    expect(ZOOM_PRESETS).toEqual([0.04, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4]);
  });

  it("step up through every preset from 4% and down through every one from 400%", () => {
    const up = [CAMERA_MIN_ZOOM];
    while (up.at(-1)! < CAMERA_MAX_ZOOM) up.push(stepZoom(up.at(-1)!, 1));
    expect(up).toEqual([...ZOOM_PRESETS]);
    const down = [CAMERA_MAX_ZOOM];
    while (down.at(-1)! > CAMERA_MIN_ZOOM) down.push(stepZoom(down.at(-1)!, -1));
    expect(down).toEqual([...ZOOM_PRESETS].reverse());
  });

  it("from between two presets go to the nearer one that way", () => {
    expect(stepZoom(0.56, 1)).toBe(0.75);
    expect(stepZoom(0.56, -1)).toBe(0.5);
    expect(stepZoom(3, 1)).toBe(4);
    expect(stepZoom(0.05, -1)).toBe(0.04);
  });

  it("treat a zoom a hair off a preset as on it", () => {
    expect(stepZoom(1.0000001, -1)).toBe(0.75);
    expect(stepZoom(0.9999999, 1)).toBe(1.5);
    // The navigator's contract (#406): within 0.1% counts, so a fit at 99.999% steps to 150%.
    expect(stepZoom(0.99999, 1)).toBe(1.5);
    expect(stepZoom(1.00001, -1)).toBe(0.75);
  });

  it("from outside the range step to its nearer end", () => {
    expect(stepZoom(0.01, 1)).toBe(0.04);
    expect(stepZoom(9, -1)).toBe(4);
  });

  it("clamp at both ends of the range", () => {
    expect(stepZoom(4, 1)).toBe(4);
    expect(stepZoom(9, 1)).toBe(4);
    expect(stepZoom(0.04, -1)).toBe(0.04);
    expect(stepZoom(0.001, -1)).toBe(0.04);
  });

  it("stepCamera steps from the readout, like the navigator's − and +", () => {
    // 99.6% reads 100%: ⌘+ goes on to 150% and ⌘− to 75%, so the readout always changes.
    expect(stepCamera({ x: 0, y: 0, zoom: 0.996 }, 1, VW / 2, VH / 2).zoom).toBe(1.5);
    expect(stepCamera({ x: 0, y: 0, zoom: 0.996 }, -1, VW / 2, VH / 2).zoom).toBe(0.75);
    expect(stepCamera({ x: 0, y: 0, zoom: 1.004 }, -1, VW / 2, VH / 2).zoom).toBe(0.75);
    for (const z of [0.03, 0.041, 0.56, 0.996, 1.004, 2.5, 4.2])
      for (const dir of [1, -1] as const) expect(stepCamera({ x: 0, y: 0, zoom: z }, dir, 0, 0).zoom).toBe(readoutStep(z, dir));
  });

  it("stepCamera keeps the point it zooms about", () => {
    const cam: Camera = { x: 120, y: -40, zoom: 0.56 };
    const next = stepCamera(cam, 1, VW / 2, VH / 2);
    expect(next.zoom).toBe(0.75);
    const a = toCanvas(cam, VW / 2, VH / 2);
    const b = toCanvas(next, VW / 2, VH / 2);
    expect(b.x).toBeCloseTo(a.x, 9);
    expect(b.y).toBeCloseTo(a.y, 9);
  });
});

describe("zoom about the pointer (SH-2: pinch, ⌘-scroll)", () => {
  it("a zoom from 4% to 400% in wheel-sized steps drifts under 1 px from the point under the pointer", () => {
    const px = 913.5;
    const py = 287.25;
    let cam: Camera = { x: 431, y: -77, zoom: CAMERA_MIN_ZOOM };
    const anchor = toCanvas(cam, px, py);
    while (cam.zoom < CAMERA_MAX_ZOOM) cam = zoomCameraAt(cam, Math.exp(0.04), px, py);
    expect(cam.zoom).toBe(CAMERA_MAX_ZOOM);
    // Where the canvas point that started under the pointer is drawn now, in screen px.
    const sx = anchor.x * cam.zoom + cam.x;
    const sy = anchor.y * cam.zoom + cam.y;
    expect(Math.hypot(sx - px, sy - py)).toBeLessThan(1);
  });

  it("clamps to 4% and 400%", () => {
    expect(zoomCameraAt({ x: 0, y: 0, zoom: 1 }, 1000, 10, 10).zoom).toBe(CAMERA_MAX_ZOOM);
    expect(zoomCameraAt({ x: 0, y: 0, zoom: 1 }, 1e-6, 10, 10).zoom).toBe(CAMERA_MIN_ZOOM);
  });
});

describe("grid spacing (SH-1)", () => {
  it("is 20 px at 50% and above, 40 px from 25% to 50%, none below 25%", () => {
    expect(gridSpacing(4)).toBe(20);
    expect(gridSpacing(1)).toBe(20);
    expect(gridSpacing(0.5)).toBe(20);
    expect(gridSpacing(0.4999)).toBe(40);
    expect(gridSpacing(0.25)).toBe(40);
    expect(gridSpacing(0.2499)).toBeNull();
    expect(gridSpacing(0.04)).toBeNull();
  });
});

describe("the marquee (SH-1: drag empty marquee-selects frames)", () => {
  const boxes = [
    { id: "a", x: 0, y: 0, w: 100, h: 100 },
    { id: "b", x: 200, y: 0, w: 100, h: 100 },
    { id: "c", x: 0, y: 200, w: 100, h: 100 },
  ];

  it("selects every box it touches, in their order, whichever way it is dragged", () => {
    expect(boxesInMarquee(boxes, -10, -10, 50, 50)).toEqual(["a"]);
    expect(boxesInMarquee(boxes, 250, 250, 50, 50)).toEqual(["a", "b", "c"]);
    expect(boxesInMarquee(boxes, 90, 90, 210, 10)).toEqual(["a", "b"]);
  });

  it("selects nothing over the empty canvas, nor a box it only meets at an edge", () => {
    expect(boxesInMarquee(boxes, 120, 120, 180, 180)).toEqual([]);
    expect(boxesInMarquee(boxes, 100, 0, 200, 100)).toEqual([]);
  });
});

describe("fit (⇧1, ⇧2)", () => {
  it("fits a box centred, at most at the zoom it is given", () => {
    const box = { x: 0, y: 0, w: 4160, h: 800 };
    const cam = fitBox(box, VW, VH);
    expect(cam.zoom).toBeCloseTo(VW / 4160, 9);
    const c = toCanvas(cam, VW / 2, VH / 2);
    expect(c.x).toBeCloseTo(2080, 6);
    expect(c.y).toBeCloseTo(400, 6);
    expect(fitBox({ x: 0, y: 0, w: 100, h: 100 }, VW, VH).zoom).toBe(1);
    expect(fitBox({ x: 0, y: 0, w: 100, h: 100 }, VW, VH, undefined, 4).zoom).toBe(4);
  });

  it("unionBox is the box round every box", () => {
    expect(unionBox([])).toBeNull();
    expect(
      unionBox([
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 20, y: -5, w: 10, h: 10 },
      ]),
    ).toEqual({ x: 0, y: -5, w: 30, h: 15 });
  });
});

describe("soft bounds (SH-2: the content box plus one window)", () => {
  const content = { x: 0, y: 0, w: 4000, h: 800 };

  it("leave a camera inside them alone", () => {
    const cam = fitBox(content, VW, VH);
    expect(boundCamera(cam, content, VW, VH)).toBe(cam);
    expect(boundCamera(cam, null, VW, VH)).toBe(cam);
  });

  it("bring a camera panned past them back to where the content's edge meets the window's", () => {
    // Panned far right of the content at 100%: the content is way off the left of the window.
    const cam: Camera = { x: -20000, y: 0, zoom: 1 };
    const b = boundCamera(cam, content, VW, VH);
    expect(b.zoom).toBe(1);
    // The content's right edge is drawn at the window's left edge.
    expect(content.x + content.w + b.x / b.zoom).toBeCloseTo(0, 6);
    expect(b.x).toBeCloseTo(-4000, 6);
    expect(b.y).toBe(cam.y);
  });

  it("ease the camera back, converge on the bound, and jump with reduced motion", () => {
    const cam: Camera = { x: -20000, y: 3000, zoom: 1 };
    const target = boundCamera(cam, content, VW, VH);
    let c = cam;
    let gap = Infinity;
    let frames = 0;
    while (c !== target && frames < 200) {
      const next = easeCamera(c, target, 16);
      const g = Math.hypot(next.x - target.x, next.y - target.y);
      expect(g).toBeLessThan(gap);
      gap = g;
      c = next;
      frames++;
    }
    expect(c).toBe(target);
    // About a second of frames, not a jump and not a crawl.
    expect(frames).toBeGreaterThan(10);
    expect(frames).toBeLessThan(120);
    expect(easeCamera(cam, target, 16, true)).toBe(target);
  });
});

describe("the F flight (SH-2: spring.camera, 240 to 340 ms)", () => {
  const from: Camera = { x: 0, y: 0, zoom: 0.5 };
  const near = fitBox({ x: 1500, y: 0, w: 1280, h: 800 }, VW, VH, undefined, 1);
  const far = fitBox({ x: 60000, y: 30000, w: 1280, h: 800 }, VW, VH, undefined, 1);

  it("spring.camera starts at rest and settles on 1", () => {
    expect(springProgress(0)).toBe(0);
    expect(springProgress(0.05)).toBeGreaterThan(0);
    expect(springProgress(2)).toBeCloseTo(1, 6);
  });

  it("takes 240 to 340 ms, longer for farther", () => {
    const a = createFlight(from, near, VW, VH);
    const b = createFlight(from, far, VW, VH);
    for (const f of [a, b]) {
      expect(f.duration).toBeGreaterThanOrEqual(FLIGHT_MIN_MS);
      expect(f.duration).toBeLessThanOrEqual(FLIGHT_MAX_MS);
    }
    expect(b.duration).toBeGreaterThan(a.duration);
    expect(createFlight(from, from, VW, VH).duration).toBe(FLIGHT_MIN_MS);
  });

  it("starts where it is, ends on the target, and goes out a little on the way", () => {
    const f = createFlight(from, near, VW, VH);
    expect(f.at(0)).toEqual(from);
    expect(f.at(f.duration)).toBe(near);
    expect(f.at(f.duration + 100)).toBe(near);
    let lowest = Infinity;
    for (let t = 0; t <= f.duration; t += 4) lowest = Math.min(lowest, f.at(t).zoom);
    expect(lowest).toBeLessThan(Math.min(from.zoom, near.zoom));
    // The window's centre moves toward the target the whole way (no swinging back).
    const goal = toCanvas(near, VW / 2, VH / 2);
    let d = Infinity;
    for (let t = 0; t <= f.duration; t += 8) {
      const c = toCanvas(f.at(t), VW / 2, VH / 2);
      const nd = Math.hypot(goal.x - c.x, goal.y - c.y);
      expect(nd).toBeLessThanOrEqual(d + 1e-6);
      d = nd;
    }
  });

  it("lands without a jump: the last frames slow into the target, none of them a snap (#405)", () => {
    // QA's probe on #408 (16 ms frames): the last frame jumped 1.5 -> 5 px on a 5000 px trip and 22 -> 75 px on a
    // 60000 px one, because the spring was stopped 0.1% short of the target. Now each of the last frames moves no
    // more than the one before it, and the last one under 0.1% of the trip.
    const trips: Camera[] = [fitBox({ x: 5000, y: 0, w: 1280, h: 800 }, VW, VH, undefined, 1), far];
    for (const to of trips) {
      const f = createFlight(from, to, VW, VH);
      const goal = toCanvas(to, VW / 2, VH / 2);
      const start = toCanvas(from, VW / 2, VH / 2);
      const trip = Math.hypot(goal.x - start.x, goal.y - start.y);
      const ts = [80, 64, 48, 32, 16, 0].map((back) => f.duration - back);
      const steps: number[] = [];
      for (let i = 1; i < ts.length; i++) {
        const a = toCanvas(f.at(ts[i - 1]!), VW / 2, VH / 2);
        const b = toCanvas(f.at(ts[i]!), VW / 2, VH / 2);
        steps.push(Math.hypot(b.x - a.x, b.y - a.y));
      }
      for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeLessThanOrEqual(steps[i - 1]! + 1e-6);
      expect(steps.at(-1)! / trip).toBeLessThan(1e-3);
      expect(Math.abs(f.at(f.duration - 16).zoom / to.zoom - 1)).toBeLessThan(0.005);
    }
  });

  it("is a jump with reduced motion", () => {
    const f = createFlight(from, far, VW, VH, true);
    expect(f.duration).toBe(0);
    expect(f.at(0)).toBe(far);
  });

  it("plays once per frame and stops where it is on any input", () => {
    let now = 0;
    const queue: Array<() => void> = [];
    const clock = { now: () => now, frame: (cb: () => void) => queue.push(cb), cancel: () => queue.splice(0) };
    const f = createFlight(from, far, VW, VH);
    const seen: Camera[] = [];
    let ended = 0;
    const stop = runFlight(
      f,
      (c) => seen.push(c),
      clock,
      () => ended++,
    );
    for (let i = 0; i < 10; i++) {
      now += 16;
      queue.shift()!();
    }
    stop();
    const at = seen.at(-1)!;
    expect(at).toEqual(f.at(160));
    expect(at).not.toEqual(far);
    expect(queue).toHaveLength(0);
    expect(ended).toBe(1);
    stop();
    expect(ended).toBe(1);
  });

  it("runs to the end and lands on the target", () => {
    let now = 0;
    const queue: Array<() => void> = [];
    const clock = { now: () => now, frame: (cb: () => void) => queue.push(cb), cancel: () => queue.splice(0) };
    const f = createFlight(from, near, VW, VH);
    let last: Camera | null = null;
    let ended = 0;
    runFlight(
      f,
      (c) => (last = c),
      clock,
      () => ended++,
    );
    while (queue.length) {
      now += 16;
      queue.shift()!();
    }
    expect(last).toBe(near);
    expect(ended).toBe(1);
  });
});

describe("the saved camera (SH-2: per person, per project)", () => {
  function memory() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  }

  it("round-trips per project", () => {
    const s = memory();
    saveCamera("ledgerly", { x: 12, y: -30, zoom: 0.75 }, s);
    saveCamera("other", { x: 1, y: 2, zoom: 2 }, s);
    expect(loadCamera("ledgerly", s)).toEqual({ x: 12, y: -30, zoom: 0.75 });
    expect(loadCamera("other", s)).toEqual({ x: 1, y: 2, zoom: 2 });
    expect(loadCamera("never-opened", s)).toBeNull();
  });

  it("knows whether a project, or one of its designs, was left at a camera", () => {
    const keys = (...k: string[]) => ({ length: k.length, key: (i: number) => k[i] ?? null });
    const s = keys("inspa.editor.welcomed", "inspa.editor.camera:ledgerly/d1");
    expect(hasSavedCamera("ledgerly", s)).toBe(true);
    expect(hasSavedCamera("ledger", s)).toBe(false);
    expect(hasSavedCamera(null, s)).toBe(true); // the project is not named yet
    expect(hasSavedCamera(null, keys("inspa.editor.welcomed"))).toBe(false);
    expect(hasSavedCamera("ledgerly", null)).toBe(false);
  });

  it("ignores a bad value and a blocked storage", () => {
    const s = memory();
    for (const bad of ["{", "null", "[]", '{"x":1,"y":2}', '{"x":1,"y":2,"zoom":9}', '{"x":"1","y":2,"zoom":1}']) {
      s.m.set("inspa.editor.camera:p", bad);
      expect(loadCamera("p", s)).toBeNull();
    }
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadCamera("p", blocked)).toBeNull();
    expect(() => saveCamera("p", { x: 0, y: 0, zoom: 1 }, blocked)).not.toThrow();
    saveCamera("p", { x: NaN, y: 0, zoom: 1 }, s);
    // A camera that is not a number is never saved over the last one.
    expect(s.m.get("inspa.editor.camera:p")).toBe('{"x":"1","y":2,"zoom":1}');
  });
});

describe("the camera runs on the kit's JS spring, not the CSS --spring-camera curve (V3-01, #1089)", () => {
  it("SPRING_CAMERA is springs.camera, mass 1, not a copy that can drift", () => {
    expect(SPRING_CAMERA).toEqual({ ...springs.camera, mass: 1 });
  });
});

// V3-02 Canvas (master doc › Canvas screens › V3-02): fit, focus and first open aim at the safe area, the canvas left
// between the open islands plus 24 px, computed in one place and passed to fitBox everywhere.
describe("the safe area (V3-02 T-CV-01, T-CV-02)", () => {
  const open = { vw: 1440, vh: 900, left: { open: true, right: 304 }, inspector: { open: true, left: 1132 }, composerTop: 730 };

  it("T-CV-01: is the window minus the top islands, the side island, the inspector and the composer stack, plus 24 px", () => {
    expect(safeArea(open)).toEqual({ top: 80, left: 328, right: 332, bottom: 194 });
  });

  it("T-CV-01: with nothing open the left inset is the rail's right edge + 24, and the right is 24 from the window", () => {
    const shut = safeArea({ vw: 1440, vh: 900, left: { open: false, right: 52 }, inspector: { open: false, left: 1132 }, composerTop: 840 });
    expect(shut).toEqual({ top: 80, left: 76, right: 24, bottom: 84 });
  });

  it("T-CV-01: a closed inspector takes no room, and the chrome's top edge can be lower than the islands (a bar under them)", () => {
    const s = safeArea({ ...open, inspector: { open: false, left: 1132 }, top: 108 });
    expect(s).toEqual({ top: 132, left: 328, right: 24, bottom: 194 });
  });

  it("T-CV-02: the fitted box lies fully inside the safe rect for 1, 6 and 40 frames, at most at 100%", () => {
    const insets = safeArea(open);
    for (const n of [1, 6, 40]) {
      const frames = Array.from({ length: n }, (_, i) => ({ x: (i % 8) * 1440, y: Math.floor(i / 8) * 1000, w: 1280, h: 800 }));
      const box = unionBox(frames)!;
      const cam = fitBox(box, 1440, 900, insets);
      expect(cam.zoom).toBeLessThanOrEqual(1);
      const l = box.x * cam.zoom + cam.x;
      const t = box.y * cam.zoom + cam.y;
      const r = (box.x + box.w) * cam.zoom + cam.x;
      const b = (box.y + box.h) * cam.zoom + cam.y;
      expect(l).toBeGreaterThanOrEqual(insets.left - 1e-6);
      expect(t).toBeGreaterThanOrEqual(insets.top - 1e-6);
      expect(r).toBeLessThanOrEqual(1440 - insets.right + 1e-6);
      expect(b).toBeLessThanOrEqual(900 - insets.bottom + 1e-6);
    }
    // A small box is shown at its real size, never zoomed past 100%.
    expect(fitBox({ x: 0, y: 0, w: 200, h: 100 }, 1440, 900, insets).zoom).toBe(1);
  });

  it("T-CV-02: fitFrames keeps the 28 px header lane inside the safe area too, and focus uses the same insets", () => {
    const insets = safeArea(open);
    const frames = [
      { x: 0, y: 0, w: 1280, h: 800 },
      { x: 1440, y: 0, w: 1280, h: 800 },
      { x: 0, y: 1000, w: 1280, h: 800 },
    ];
    for (const cam of [fitFrames(frames, 1440, 900, insets), fitFrames([frames[1]!], 1440, 900, insets)]) {
      const top = 0 * cam.zoom + cam.y;
      expect(top - HEADER_LANE).toBeGreaterThanOrEqual(insets.top - 1e-6);
    }
    const one = fitFrames([frames[1]!], 1440, 900, insets);
    expect(1440 * one.zoom + one.x).toBeGreaterThanOrEqual(insets.left - 1e-6);
    expect(2720 * one.zoom + one.x).toBeLessThanOrEqual(1440 - insets.right + 1e-6);
    expect(800 * one.zoom + one.y).toBeLessThanOrEqual(900 - insets.bottom + 1e-6);
  });
});

// V3-02 MO-CV-1 (V3-01 M2): fit, ⇧2, ⌘0 and the zoom keys run on springs.camera, retargetable without a jump.
describe("the camera spring (V3-02 MO-CV-1)", () => {
  const W = 1440;
  const H = 900;
  /** A frame's centre on screen under `c`: what a person sees move. */
  const at = (c: { x: number; y: number; zoom: number }, p = { x: 640, y: 400 }) => ({ x: p.x * c.zoom + c.x, y: p.y * c.zoom + c.y });

  it("lands exactly on its target and reports done", () => {
    const s = createCameraSpring({ x: 0, y: 0, zoom: 0.4 }, W, H);
    s.retarget({ x: -300, y: 120, zoom: 0.8 });
    let c = s.camera();
    let t = 0;
    while (!s.done() && t < 3000) {
      t += 16;
      c = s.step(16);
    }
    expect(s.done()).toBe(true);
    expect(c).toEqual({ x: -300, y: 120, zoom: 0.8 });
    // springs.camera has no overshoot (ζ 0.99): it settles in well under a second.
    expect(t).toBeLessThan(900);
  });

  it("never overshoots: the zoom moves one way only", () => {
    const s = createCameraSpring({ x: 0, y: 0, zoom: 0.4 }, W, H);
    s.retarget({ x: 0, y: 0, zoom: 1 });
    let last = 0.4;
    while (!s.done()) {
      const z = s.step(16).zoom;
      expect(z).toBeGreaterThanOrEqual(last - 1e-9);
      expect(z).toBeLessThanOrEqual(1 + 1e-9);
      last = z;
    }
  });

  it("a retarget 100 ms in keeps the velocity: the path bends, it never jumps", () => {
    const s = createCameraSpring({ x: 0, y: 0, zoom: 0.4 }, W, H);
    s.retarget({ x: -200, y: 60, zoom: 0.45 });
    const b = { x: -420, y: 40, zoom: 0.6 };
    let prev = at(s.camera());
    let biggest = 0;
    let lastStep = 0;
    let worstKink = 0;
    for (let ms = 0; !s.done() && ms < 3000; ) {
      if (ms === 96) s.retarget(b);
      ms += 16;
      const p = at(s.step(16));
      const d = Math.hypot(p.x - prev.x, p.y - prev.y);
      biggest = Math.max(biggest, d);
      worstKink = Math.max(worstKink, Math.abs(d - lastStep));
      lastStep = d;
      prev = p;
    }
    expect(s.camera()).toEqual(b);
    // Per 16 ms frame a frame's centre never jumps: the largest step stays under the 40 px of T-CV-08.
    expect(biggest).toBeLessThan(40);
    // And the retarget bends the path instead of restarting it: no frame-to-frame change of speed over 12 px.
    expect(worstKink).toBeLessThan(12);
  });

  it("is time-based: one 48 ms step lands where three 16 ms steps do (to a pixel)", () => {
    const one = createCameraSpring({ x: 0, y: 0, zoom: 0.5 }, W, H);
    const three = createCameraSpring({ x: 0, y: 0, zoom: 0.5 }, W, H);
    one.retarget({ x: -500, y: 200, zoom: 0.9 });
    three.retarget({ x: -500, y: 200, zoom: 0.9 });
    const a = one.step(48);
    three.step(16);
    three.step(16);
    const b = three.step(16);
    expect(Math.abs(a.x - b.x)).toBeLessThan(1);
    expect(Math.abs(a.y - b.y)).toBeLessThan(1);
    expect(Math.abs(a.zoom - b.zoom)).toBeLessThan(1e-3);
  });

  it("jumps with reduced motion", () => {
    const s = createCameraSpring({ x: 0, y: 0, zoom: 0.5 }, W, H, true);
    s.retarget({ x: 10, y: 20, zoom: 1 });
    expect(s.done()).toBe(true);
    expect(s.camera()).toEqual({ x: 10, y: 20, zoom: 1 });
  });
});

describe("a panel opening keeps every whole frame clear of it (V3-02 MO-CV-3, #1157)", () => {
  // The audit's layout: 1440 × 900, four 1300 px screens in a row at 24 %, right edges 392, 733, 1075, 1416.
  const VW = 1440;
  const VH = 900;
  const frames = [0, 1423, 2846, 4269].map((x) => ({ x, y: 0, w: 1300, h: 800 }));
  const cam = { zoom: 0.24, x: 80, y: 300 };
  const closed = { top: 80, right: 24, bottom: 194, left: 80 };
  const onScreen = (c: { zoom: number; x: number }, f: { x: number; w: number }) => ({ left: f.x * c.zoom + c.x, right: (f.x + f.w) * c.zoom + c.x });

  it("the Screens panel (island right edge 305): the frames are fitted inside it, none under the panel", () => {
    const open = { ...closed, left: 329 };
    const next = keepInSafe(cam, frames, closed, open, VW, VH);
    expect(next).not.toBeNull();
    for (const f of frames) {
      const r = onScreen(next!, f);
      expect(r.left).toBeGreaterThanOrEqual(329 - 0.5);
      expect(r.right).toBeLessThanOrEqual(VW - 24 + 0.5);
    }
    expect(next!.zoom).toBeLessThan(cam.zoom);
  });

  it("the inspector (left edge 1132): /settings no longer runs under it", () => {
    const open = { ...closed, right: 332 };
    const next = keepInSafe(cam, frames, closed, open, VW, VH)!;
    for (const f of frames) expect(onScreen(next, f).right).toBeLessThanOrEqual(VW - 332 + 0.5);
  });

  it("frames that still fit pan by the change in the safe area's centre, and the zoom stays", () => {
    // One screen in the middle of the window: the centre moves (329 − 80) / 2 and the screen with it.
    const one = [{ x: 0, y: 0, w: 1300, h: 800 }];
    const mid = { zoom: 0.5, x: 400, y: 200 };
    const next = keepInSafe(mid, one, closed, { ...closed, left: 329 }, VW, VH)!;
    expect(next.zoom).toBe(mid.zoom);
    expect(next.x - mid.x).toBeCloseTo((329 - 80) / 2, 5);
  });

  it("the centre pan is topped up when it would still leave a whole frame under the panel", () => {
    const two = frames.slice(0, 2);
    const next = keepInSafe(cam, two, closed, { ...closed, left: 329 }, VW, VH)!;
    expect(next.zoom).toBe(cam.zoom);
    expect(onScreen(next, two[0]!).left).toBeGreaterThanOrEqual(329 - 0.5);
    expect(onScreen(next, two[1]!).right).toBeLessThanOrEqual(VW - 24 + 0.5);
  });

  it("frames that were not whole before don't count: a camera zoomed into one screen only pans with the centre", () => {
    const close = { zoom: 1.2, x: 300 - 1423 * 1.2, y: 120 };
    const next = keepInSafe(close, frames, closed, { ...closed, left: 329 }, VW, VH)!;
    expect(next.zoom).toBe(close.zoom);
    expect(next.x - close.x).toBeCloseTo((329 - 80) / 2, 5);
  });

  it("with /invoices selected and clear, the inspector opening still moves the others out from under it (#1157 part 2)", () => {
    const open = { ...closed, right: 332 };
    const next = keepInSafe(cam, frames, closed, open, VW, VH, [frames[0]!])!;
    expect(next).not.toBeNull();
    for (const f of frames) expect(onScreen(next, f).right).toBeLessThanOrEqual(VW - 332 + 0.5);
    expect(onScreen(next, frames[0]!).left).toBeGreaterThanOrEqual(closed.left - 0.5);
  });

  it("with a selection, nothing moves when no whole frame would end under the chrome (no pan with the centre)", () => {
    // Two screens, the right one ending 2 px left of where the inspector's safe area starts.
    const two = [
      { x: 0, y: 0, w: 1300, h: 800 },
      { x: 1440, y: 0, w: 1280, h: 800 },
    ];
    const c = { zoom: 0.4, x: 1440 - 332 - 2 - 2720 * 0.4, y: 120 };
    expect(keepInSafe(c, two, closed, { ...closed, right: 332 }, VW, VH, [two[1]!])).toBeNull();
    // With nothing selected, the same open pans with the centre (MO-CV-3).
    expect(keepInSafe(c, two, closed, { ...closed, right: 332 }, VW, VH)).not.toBeNull();
  });

  it("a selection the new chrome covers is the chrome's to clear (MO-INS-1, MO-LS-4): no move here", () => {
    // /settings, the rightmost, runs under the inspector: MO-INS-1 shifts it, so the canvas stays out of the way.
    expect(keepInSafe(cam, frames, closed, { ...closed, right: 332 }, VW, VH, [frames[3]!])).toBeNull();
    // /dashboard, the leftmost, ends under the Screens panel: MO-LS-4's.
    expect(keepInSafe(cam, frames, closed, { ...closed, left: 329 }, VW, VH, [frames[0]!])).toBeNull();
  });

  it("a selection in the safe area's 24 px band but clear of the chrome: the canvas still keeps the others clear (#1157 part 3)", () => {
    // The selection's right edge 10 px left of the inspector (in the band, not under it): MO-INS-1 has nothing to
    // shift, so the canvas makes the room, and the wider screen below no longer ends under the inspector.
    const sel = { x: 0, y: 0, w: 1000, h: 400 };
    const other = { x: 0, y: 500, w: 1300, h: 400 };
    const c = { zoom: 0.5, x: 1132 - 10 - 500, y: 120 };
    const open = { ...closed, right: 332 };
    const next = keepInSafe(c, [sel, other], closed, open, VW, VH, [sel]);
    expect(next).not.toBeNull();
    expect(next!.zoom).toBe(c.zoom);
    for (const f of [sel, other]) {
      expect(onScreen(next!, f).right).toBeLessThanOrEqual(VW - 332 + 0.5);
      expect(onScreen(next!, f).left).toBeGreaterThanOrEqual(closed.left - 0.5);
    }
    // 1 px under the inspector is the chrome's to clear (MO-INS-1): the canvas stays out of the way.
    expect(keepInSafe({ ...c, x: 1132 + 1 - 500 }, [sel, other], closed, open, VW, VH, [sel])).toBeNull();
    // At lg and md the chrome is drawn narrower than it tests against: no band, the strict gate (no race).
    expect(keepInSafe(c, [sel, other], closed, open, VW, VH, [sel], false)).toBeNull();
  });

  it("a selection above or below the inspector's rows, though over it on x: the canvas keeps the others clear (#1157 part 4)", () => {
    // The selection (its box with the header lane) is over the inspector on x but ends above the sheet's top (64): the
    // inspector's MO-INS-1 shift doesn't move it (clearShift 0), so the canvas makes the room, and the screen below,
    // whole before, no longer ends under the inspector.
    const rows = { left: { top: 64, bottom: VH - 12 }, right: { top: 64, bottom: VH - 64 } };
    const sheet = panelRect(VW, VH, 296);
    const sel = { x: 0, y: 0, w: 1000, h: 400 };
    const other = { x: 0, y: 600, w: 1300, h: 400 };
    const c = { zoom: 0.5, x: 1132 + 50 - 500, y: -150 };
    const open = { ...closed, right: 332 };
    const rect = (k: { x: number; y: number; zoom: number }) => ({ x: k.x, y: k.y, width: sel.w * k.zoom, height: sel.h * k.zoom });
    expect(clearShift(rect(c), sheet, RAIL_EDGE)).toBe(0);
    // x alone (no rows), as before: the canvas yields to a chrome shift that never comes.
    expect(keepInSafe(c, [sel, other], closed, open, VW, VH, [sel])).toBeNull();
    const next = keepInSafe(c, [sel, other], closed, open, VW, VH, [sel], true, rows);
    expect(next).not.toBeNull();
    expect(next!.zoom).toBe(c.zoom);
    expect(next!.y).toBe(c.y);
    expect(onScreen(next!, other).right).toBeLessThanOrEqual(VW - 332 + 0.5);
    expect(onScreen(next!, other).left).toBeGreaterThanOrEqual(closed.left - 0.5);
    // Below the sheet's bottom too.
    const below = { ...c, y: VH - 64 + 1 };
    expect(clearOfChrome(below, [sel], open, VW, true, rows)).toBe(true);
    // Across the sheet's rows by a few px: the inspector shifts it (MO-INS-1), so the canvas stays out of the way.
    const across = { ...c, y: -100 };
    expect(clearShift(rect(across), sheet, RAIL_EDGE)).not.toBe(0);
    expect(keepInSafe(across, [sel, other], closed, open, VW, VH, [sel], true, rows)).toBeNull();
    // The 1 px between them: neither moves, so they never race.
    expect(clearOfChrome({ ...c, y: 64 - 200 }, [sel], open, VW, true, rows)).toBe(false);
    // The left panel's rows run to 12 px from the bottom: a box over it on x but below that is clear of it.
    const leftOpen = { ...closed, left: 329 };
    expect(clearOfChrome({ zoom: 0.5, x: 100, y: VH - 12 + 1 }, [sel], leftOpen, VW, true, rows)).toBe(true);
    expect(clearOfChrome({ zoom: 0.5, x: 100, y: VH - 64 + 1 }, [sel], leftOpen, VW, true, rows)).toBe(false);
  });

  it("a close is the same move the other way, and no change is no move", () => {
    const back = keepInSafe(cam, [], { ...closed, left: 329 }, closed, VW, VH)!;
    expect(back.x - cam.x).toBeCloseTo(-(329 - 80) / 2, 5);
    expect(keepInSafe(cam, frames, closed, closed, VW, VH)).toBeNull();
  });
});

describe("a panel's shift for a covered selection keeps the other whole frames clear too (V3-02 MO-CV-3, #1157)", () => {
  // Two 1280 px screens side by side at 36 %, the inspector already open (left edge 1132): the audit's steps 2 and 3.
  const frames = [0, 1440].map((x) => ({ x, y: 0, w: 1280, h: 800 }));
  const cam = { zoom: 0.36, x: 100, y: 120 };
  const prev = { top: 80, right: VW - 1132 + 24, bottom: 194, left: 80 };
  const next = { ...prev, left: 305 + 24 };
  const sel = [frames[0]!];
  const at = (c: Camera, f: { x: number; w: number }) => ({ left: f.x * c.zoom + c.x, right: (f.x + f.w) * c.zoom + c.x });
  // The Screens panel's own shift (MO-LS-4): the selection's left edge to the panel's edge plus 24.
  const shifted = { ...cam, x: cam.x + (329 - at(cam, frames[0]!).left) };

  it("the shift alone would push the right-hand screen under the inspector", () => {
    expect(at(shifted, frames[1]!).right).toBeGreaterThan(1132);
  });

  it("instead both screens fit between the panel and the inspector, zooming out only", () => {
    const to = shiftKeepingRoom(cam, shifted, frames, sel, prev, next, VW, VH);
    expect(to.zoom).toBeLessThan(cam.zoom);
    for (const f of frames) {
      expect(at(to, f).left).toBeGreaterThanOrEqual(329 - 1);
      expect(at(to, f).right).toBeLessThanOrEqual(1132 - 24 + 1);
    }
  });

  it("keeps the shift as it is when nothing else would end under the chrome", () => {
    const one = [frames[0]!];
    expect(shiftKeepingRoom(cam, shifted, one, sel, prev, next, VW, VH)).toBe(shifted);
    // A wider window: both screens still fit after the shift.
    const wide = { ...prev, right: 24 };
    expect(shiftKeepingRoom(cam, shifted, frames, sel, wide, { ...wide, left: 329 }, 2400, VH)).toBe(shifted);
  });

  it("frames not whole before (cut by the window) don't count", () => {
    const off = [frames[0]!, { x: 3200, y: 0, w: 1280, h: 800 }];
    expect(shiftKeepingRoom(cam, shifted, off, sel, prev, next, VW, VH)).toBe(shifted);
  });
});
