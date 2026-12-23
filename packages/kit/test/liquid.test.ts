// @vitest-environment jsdom
// T-MO-04 (master doc › Canvas screens › V3-01 Motion): the `liquid` recipes of @inspa/kit/motion, frame by frame on a
// fake requestAnimationFrame. enter sets data-state opening then open; exit sets closing then unmounts; an exit
// interrupted by enter ends open with no snap back to scale .96; morph applies the inverse transform on frame 0 and
// identity on the last; [data-counter] scale × box scale = 1 on every frame (±0.001); glide keeps one marker.
import { describe, expect, it } from "vitest";
import { liquid, originAt } from "../motion.js";

const FRAME = 1000 / 60;

/** A fake rAF: `step()` runs one 60 Hz frame; `run()` runs frames until nothing is queued (or `max`). */
function fakeRaf() {
  let queue: FrameRequestCallback[] = [];
  let now = 0;
  const raf = (cb: FrameRequestCallback) => {
    queue.push(cb);
    return queue.length;
  };
  const step = () => {
    now += FRAME;
    const q = queue;
    queue = [];
    for (const cb of q) cb(now);
  };
  const run = (each?: () => void, max = 400) => {
    for (let i = 0; i < max && queue.length > 0; i++) {
      step();
      each?.();
    }
    expect(queue.length, "settles within the frame budget").toBe(0);
  };
  return { raf, step, run, pending: () => queue.length };
}

interface Parsed {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}
/** Reads `translate(Xpx, Ypx) scale(SX, SY)` (either part optional); "" and "none" are identity. */
function parse(transform: string): Parsed {
  const out = { tx: 0, ty: 0, sx: 1, sy: 1 };
  const t = /translate\(\s*(-?[\d.e-]+)px,\s*(-?[\d.e-]+)px\s*\)/.exec(transform);
  if (t) {
    out.tx = Number(t[1]);
    out.ty = Number(t[2]);
  }
  const s = /scale\(\s*(-?[\d.e-]+)(?:,\s*(-?[\d.e-]+))?\s*\)/.exec(transform);
  if (s) {
    out.sx = Number(s[1]);
    out.sy = Number(s[2] ?? s[1]);
  }
  return out;
}

function surface(): HTMLElement {
  const el = document.createElement("div");
  for (let i = 0; i < 8; i++) {
    const row = document.createElement("div");
    row.setAttribute("data-stagger", "");
    el.append(row);
  }
  document.body.append(el);
  return el;
}

function rect(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} };
}

describe("liquid.enter (T-MO-04)", () => {
  it("sets data-state opening, then open; grows from scale .96 and y 6 px on the spring", () => {
    const { raf, run } = fakeRaf();
    const el = surface();
    const done = liquid.enter(el, { raf, spring: "glide", reduce: false });
    expect(el.dataset.state).toBe("opening");
    expect(el.dataset.motion).toBe("glide");
    const first = parse(el.style.transform);
    expect(first.sx).toBeCloseTo(0.96, 3);
    expect(first.ty).toBeCloseTo(6, 3);
    expect(Number(el.style.opacity)).toBe(0);
    run(() => {
      if (el.dataset.state === "opening") expect(parse(el.style.transform).sx).toBeGreaterThanOrEqual(0.96 - 1e-6);
    });
    expect(el.dataset.state).toBe("open");
    expect(el.style.transform).toBe("");
    expect(el.style.opacity).toBe("");
    return done;
  });

  it("stages [data-stagger] children 40 ms after the shape, 24 ms apart, at most 6 in sequence", () => {
    const { raf, step, run } = fakeRaf();
    const el = surface();
    void liquid.enter(el, { raf, spring: "glide", reduce: false });
    const rows = [...el.querySelectorAll<HTMLElement>("[data-stagger]")];
    for (const r of rows) expect(Number(r.style.opacity)).toBe(0);
    // 3 frames = 50 ms: the shape is moving, row 0 (delay 40 ms) has started, row 1 (64 ms) has not.
    step();
    step();
    step();
    expect(Number(el.style.opacity)).toBeGreaterThan(0);
    expect(Number(rows[0]!.style.opacity)).toBeGreaterThan(0);
    expect(Number(rows[1]!.style.opacity)).toBe(0);
    // Rows 5, 6 and 7 share the sixth slot.
    for (let i = 0; i < 9; i++) step();
    expect(rows[5]!.style.opacity).toBe(rows[6]!.style.opacity);
    expect(rows[6]!.style.opacity).toBe(rows[7]!.style.opacity);
    run();
    for (const r of rows) {
      expect(r.style.opacity).toBe("");
      expect(r.style.transform).toBe("");
    }
  });

  it("comes from another offset when given y (V3-10 MO-HI-5: -12 from a top edge), and still settles at rest", () => {
    const { raf, run } = fakeRaf();
    const el = surface();
    const done = liquid.enter(el, { raf, spring: "glide", origin: "50% 0%", y: -12, reduce: false });
    expect(el.dataset.motion).toBe("glide");
    expect(el.style.transformOrigin).toBe("50% 0%");
    const first = parse(el.style.transform);
    expect(first.ty).toBeCloseTo(-12, 3);
    expect(first.sx).toBeCloseTo(0.96, 3);
    // It comes down to rest: never further up than where it started, and past 0 only by glide's overshoot (2.8%).
    run(() => {
      if (el.dataset.state !== "opening") return;
      const ty = parse(el.style.transform).ty;
      expect(ty).toBeGreaterThanOrEqual(-12 - 1e-6);
      expect(ty).toBeLessThanOrEqual(12 * 0.03);
    });
    expect(el.dataset.state).toBe("open");
    expect(el.style.transform).toBe("");
    return done;
  });

  it("an enter with y that interrupts an exit reverses from where it is, not from y", () => {
    const { raf, step, run } = fakeRaf();
    const el = surface();
    void liquid.enter(el, { raf, y: -12, reduce: false });
    run();
    void liquid.exit(el, { raf, reduce: false });
    step();
    step();
    void liquid.enter(el, { raf, y: -12, reduce: false });
    expect(parse(el.style.transform).ty).toBeCloseTo(0, 3);
    run();
    expect(el.dataset.state).toBe("open");
  });

  it("an exit that interrupts an enter with y leaves from where it is, not from rest", () => {
    const { raf, step, run } = fakeRaf();
    const el = surface();
    void liquid.enter(el, { raf, y: -12, reduce: false });
    step();
    step();
    const ty = parse(el.style.transform).ty;
    const opacityAt = Number(el.style.opacity);
    expect(ty).toBeLessThan(-1);
    void liquid.exit(el, { raf, reduce: false, remove: false });
    step();
    expect(parse(el.style.transform).ty).toBeCloseTo(ty, 3);
    expect(Number(el.style.opacity)).toBeLessThanOrEqual(opacityAt);
    run();
    expect(el.dataset.state).toBe("closed");
  });

  it("names the origin it grows from", () => {
    const { raf, run } = fakeRaf();
    const el = surface();
    void liquid.enter(el, { raf, origin: { x: 12, y: 0 }, reduce: false });
    expect(el.style.transformOrigin).toBe("12px 0px");
    run();
  });

  it("under reduced motion is a 120 ms opacity crossfade with no transform, and still reaches open", () => {
    const { raf, run } = fakeRaf();
    const el = surface();
    void liquid.enter(el, { raf, reduce: true });
    expect(el.dataset.motion).toBe("fade");
    let frames = 0;
    run(() => {
      frames++;
      expect(el.style.transform).toBe("");
    });
    expect(frames * FRAME).toBeLessThanOrEqual(120 + FRAME);
    expect(el.dataset.state).toBe("open");
  });
});

describe("liquid.exit (T-MO-04)", () => {
  it("sets closing, fades and shrinks toward .98 on the 120 ms fade, then unmounts", () => {
    const { raf, run } = fakeRaf();
    const el = surface();
    el.dataset.state = "open";
    const done = liquid.exit(el, { raf, reduce: false });
    expect(el.dataset.state).toBe("closing");
    expect(el.dataset.motion).toBe("fade");
    let last = 1;
    let frames = 0;
    run(() => {
      frames++;
      if (!el.isConnected) return;
      const o = Number(el.style.opacity);
      expect(o).toBeLessThanOrEqual(last + 1e-9);
      last = o;
      expect(parse(el.style.transform).sx).toBeGreaterThanOrEqual(0.98 - 1e-6);
    });
    expect(frames * FRAME).toBeLessThanOrEqual(120 + FRAME);
    expect(el.isConnected).toBe(false);
    return done;
  });

  it("with remove: false ends closed and stays in the DOM", () => {
    const { raf, run } = fakeRaf();
    const el = surface();
    void liquid.exit(el, { raf, reduce: false, remove: false });
    run();
    expect(el.isConnected).toBe(true);
    expect(el.dataset.state).toBe("closed");
  });

  it("an exit interrupted by enter reverses from where it is and ends open, with no snap back to .96", () => {
    const { raf, step, run } = fakeRaf();
    const el = surface();
    void liquid.enter(el, { raf, reduce: false });
    run();
    void liquid.exit(el, { raf, reduce: false });
    step();
    step();
    step();
    const at = parse(el.style.transform).sx;
    const opacityAt = Number(el.style.opacity);
    expect(at).toBeLessThan(1);
    expect(opacityAt).toBeLessThan(1);
    void liquid.enter(el, { raf, reduce: false });
    expect(el.dataset.state).toBe("opening");
    expect(parse(el.style.transform).sx).toBeGreaterThanOrEqual(at - 0.001);
    expect(Number(el.style.opacity)).toBeGreaterThanOrEqual(opacityAt - 0.001);
    run(() => {
      expect(parse(el.style.transform).sx).toBeGreaterThanOrEqual(at - 0.001);
    });
    expect(el.dataset.state).toBe("open");
    expect(el.isConnected).toBe(true);
  });
});

describe("liquid.morph (T-MO-04)", () => {
  function box(last: ReturnType<typeof rect>) {
    const el = document.createElement("div");
    const counter = document.createElement("div");
    counter.setAttribute("data-counter", "");
    el.append(counter);
    document.body.append(el);
    el.getBoundingClientRect = () => last as DOMRect;
    return { el, counter };
  }

  it("applies the inverse transform on frame 0, identity on the last, and counter-scales content on every frame", () => {
    const { raf, run } = fakeRaf();
    const { el, counter } = box(rect(100, 200, 400, 300));
    void liquid.morph(el, rect(150, 240, 200, 60), { raf, spring: "glide", reduce: false });
    expect(el.dataset.state).toBe("opening");
    expect(el.dataset.motion).toBe("glide");
    expect(el.style.transformOrigin).toBe("0px 0px");
    const f0 = parse(el.style.transform);
    expect(f0.tx).toBeCloseTo(50, 3);
    expect(f0.ty).toBeCloseTo(40, 3);
    expect(f0.sx).toBeCloseTo(0.5, 3);
    expect(f0.sy).toBeCloseTo(0.2, 3);
    const check = () => {
      const b = parse(el.style.transform);
      const c = parse(counter.style.transform);
      expect(Math.abs(b.sx * c.sx - 1)).toBeLessThanOrEqual(0.001);
      expect(Math.abs(b.sy * c.sy - 1)).toBeLessThanOrEqual(0.001);
    };
    check();
    let frames = 0;
    run(() => {
      frames++;
      check();
    });
    expect(frames).toBeGreaterThan(5);
    const end = parse(el.style.transform);
    expect(end).toEqual({ tx: 0, ty: 0, sx: 1, sy: 1 });
    expect(counter.style.transform).toBe("");
    expect(el.dataset.state).toBe("open");
  });

  it("keeps the corners with a clip-path that is animated in step", () => {
    const { raf, step, run } = fakeRaf();
    const { el } = box(rect(0, 0, 400, 200));
    void liquid.morph(el, rect(0, 0, 200, 100), { raf, radius: 14, reduce: false });
    // At scale 0.5 the clip radius doubles, so it reads 14 px on screen.
    expect(el.style.clipPath).toBe("inset(0px round 28px / 28px)");
    step();
    expect(el.style.clipPath).toMatch(/^inset\(0px round [\d.]+px \/ [\d.]+px\)$/);
    run();
    expect(el.style.clipPath).toBe("");
  });

  it("a retarget mid-flight never jumps: the box stays where it was on screen", () => {
    const { raf, step, run } = fakeRaf();
    let last = rect(0, 0, 400, 300);
    const { el } = box(last);
    el.getBoundingClientRect = () => last as DOMRect;
    void liquid.morph(el, rect(300, 300, 100, 100), { raf, reduce: false });
    for (let i = 0; i < 5; i++) step();
    const b = parse(el.style.transform);
    const onScreen = rect(last.left + b.tx, last.top + b.ty, last.width * b.sx, last.height * b.sy);
    // The layout changes again (say the card closes back to a capsule), measured where it is now.
    last = rect(500, 0, 200, 50);
    void liquid.morph(el, onScreen, { raf, reduce: false, to: "closed" });
    expect(el.dataset.state).toBe("closing");
    const a = parse(el.style.transform);
    expect(last.left + a.tx).toBeCloseTo(onScreen.left, 3);
    expect(last.width * a.sx).toBeCloseTo(onScreen.width, 3);
    step();
    const n = parse(el.style.transform);
    // Momentum is kept: one frame on, it has moved less than a fresh spring's whole first-second budget would jump.
    expect(Math.abs(last.left + n.tx - onScreen.left)).toBeLessThan(28);
    run();
    expect(el.dataset.state).toBe("closed");
  });

  it("is instant under reduced motion", () => {
    const { raf, run } = fakeRaf();
    const { el } = box(rect(0, 0, 400, 300));
    void liquid.morph(el, rect(10, 10, 100, 100), { raf, reduce: true });
    expect(el.style.transform).toBe("");
    expect(el.dataset.state).toBe("open");
    run();
  });
});

describe("liquid.glide (T-MO-04)", () => {
  it("moves one marker to the target rect with transform only, on snap by default, and never jumps when retargeted", () => {
    const { raf, step, run } = fakeRaf();
    const marker = document.createElement("span");
    marker.setAttribute("data-glide", "list-hover");
    document.body.append(marker);
    marker.getBoundingClientRect = () => rect(0, 0, 100, 20) as DOMRect;
    void liquid.glide(marker, rect(0, 40, 100, 20), { raf, reduce: false });
    expect(marker.dataset.motion).toBe("snap");
    for (let i = 0; i < 4; i++) step();
    const mid = parse(marker.style.transform);
    expect(mid.ty).toBeGreaterThan(0);
    expect(mid.ty).toBeLessThan(40 * 1.05);
    void liquid.glide(marker, rect(0, 120, 200, 20), { raf, reduce: false });
    const after = parse(marker.style.transform);
    expect(after.ty).toBeCloseTo(mid.ty, 3);
    run();
    const end = parse(marker.style.transform);
    expect(end.ty).toBeCloseTo(120, 3);
    expect(end.sx).toBeCloseTo(2, 3);
    expect(marker.style.width).toBe("");
    expect(marker.style.top).toBe("");
    expect(document.querySelectorAll('[data-glide="list-hover"]')).toHaveLength(1);
  });

  it("is instant under reduced motion", () => {
    const { raf } = fakeRaf();
    const marker = document.createElement("span");
    document.body.append(marker);
    marker.getBoundingClientRect = () => rect(0, 0, 100, 20) as DOMRect;
    void liquid.glide(marker, rect(0, 40, 100, 20), { raf, reduce: true });
    expect(parse(marker.style.transform).ty).toBe(40);
  });
});

describe("originAt", () => {
  it("is the middle of the button, measured from the surface's corner", () => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 300 }) as DOMRect;
    expect(originAt(el, { left: 20, top: 10, width: 40, height: 20 })).toEqual({ x: -60, y: -30 });
  });
});
