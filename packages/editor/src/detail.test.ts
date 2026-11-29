// The level of detail at run time (SH-3, detail.ts) and the snapshot sources (snapshots.ts): the plan follows the camera
// subscription at most once per animation frame, tells only the frames whose detail changed (a pan renders nothing),
// wakes itself when a 10 s keep-alive runs out, and a frame's first tile lifts it from a block to its snapshot.
import { describe, expect, it, vi } from "vitest";
import { createDetailStore, type DetailClock } from "./detail.js";
import { createDocStore, type Frame } from "./doc.js";
import { KEEP_ALIVE_MS } from "./lod.js";
import { createFakeSnapshotSource, fakeTile, NO_SNAPSHOTS } from "./snapshots.js";
import { createViewStore } from "./view.js";

const VW = 1440;
const VH = 900;

function frames(n: number, cols = 8): Frame[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `f${i}`,
    name: `Screen ${i}`,
    route: `/s${i}`,
    x: (i % cols) * 800,
    y: Math.floor(i / cols) * 560,
    w: 640,
    h: 400,
    src: `http://localhost:5173/s${i}`,
  }));
}

/** A clock the test turns by hand: `tick` runs the pending animation frame, `advance` moves time and runs due timers. */
function manualClock() {
  let t = 0;
  let nextId = 1;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; cb: () => void }>();
  const clock: DetailClock = {
    now: () => t,
    frame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => frames.delete(id),
    later: (cb, ms) => {
      const id = nextId++;
      timers.set(id, { at: t + ms, cb });
      return id;
    },
    cancelLater: (id) => timers.delete(id as number),
  };
  const tick = () => {
    const run = [...frames.values()];
    frames.clear();
    for (const cb of run) cb();
  };
  const advance = (ms: number) => {
    t += ms;
    for (const [id, tm] of [...timers]) {
      if (tm.at <= t) {
        timers.delete(id);
        tm.cb();
      }
    }
  };
  return { clock, tick, advance, pendingFrames: () => frames.size, pendingTimers: () => timers.size };
}

const at = (zoom: number, cx: number, cy: number) => ({ zoom, x: VW / 2 - cx * zoom, y: VH / 2 - cy * zoom });

function setup(opts: { n?: number; snapshots?: ReturnType<typeof createFakeSnapshotSource> | typeof NO_SNAPSHOTS } = {}) {
  const view = createViewStore({ reducedMotion: false, camera: at(0.5, 700, 200) });
  const doc = createDocStore({ frames: frames(opts.n ?? 16), loaded: true });
  const c = manualClock();
  const snapshots = opts.snapshots ?? createFakeSnapshotSource();
  const detail = createDetailStore({ view, doc, snapshots, clock: c.clock, vw: VW, vh: VH });
  const stop = detail.connect();
  return { view, doc, detail, stop, snapshots, ...c };
}

describe("createDetailStore", () => {
  it("plans at once on connect: the frames in reach at 50% are live, the rest their snapshots", () => {
    const { detail } = setup();
    expect(detail.get("f0")).toBe("live");
    expect(detail.get("f15")).toBe("snapshot");
    expect(detail.get("nope")).toBe("block");
  });

  it("follows the camera once per animation frame, and tells only the frames whose detail changed", () => {
    const { view, detail, tick, pendingFrames } = setup();
    const f0 = vi.fn();
    const f15 = vi.fn();
    detail.subscribe("f0", f0);
    detail.subscribe("f15", f15);
    // A run of wheel events inside one frame: one plan, and a pan that changes no tier tells nobody.
    for (let i = 1; i <= 5; i++) view.getState().setCamera(at(0.5, 700 + i, 200));
    expect(pendingFrames()).toBe(1);
    tick();
    expect(f0).not.toHaveBeenCalled();
    expect(f15).not.toHaveBeenCalled();
    // Zooming out past 15% turns every frame into a block: each hears of it once.
    view.getState().setCamera(at(0.1, 700, 200));
    tick();
    expect(detail.get("f0")).toBe("block");
    expect(f0).toHaveBeenCalledTimes(1);
    expect(f15).toHaveBeenCalledTimes(1);
  });

  it("a live frame that leaves the camera stays live 10 s, then drops back by itself", () => {
    const { view, detail, tick, advance } = setup();
    expect(detail.get("f0")).toBe("live");
    view.getState().setCamera(at(0.5, 30000, 30000));
    tick();
    expect(detail.get("f0")).toBe("live");
    advance(KEEP_ALIVE_MS - 1);
    tick();
    expect(detail.get("f0")).toBe("live");
    advance(1);
    tick();
    expect(detail.get("f0")).toBe("snapshot");
  });

  it("focus (F) makes the focused screen live with its linked screens warm, anywhere on the canvas", () => {
    const { view, doc, detail, tick } = setup();
    doc.getState().mirror({ arrows: [{ from: "f9", to: "f10" }] });
    view.getState().setCamera(at(0.1, 30000, 30000));
    tick();
    expect(detail.get("f9")).toBe("block");
    detail.focus("f9");
    tick();
    expect(detail.focused()).toBe("f9");
    expect(detail.get("f9")).toBe("live");
    expect(detail.get("f10")).toBe("live");
    detail.focus(null);
    tick();
    expect(detail.get("f9")).toBe("block");
  });

  it("follows the window's size: a smaller window has fewer frames in reach", () => {
    const { view, detail, tick, advance } = setup({ n: 40 });
    view.getState().setCamera({ x: 0, y: 0, zoom: 1 });
    tick();
    expect(detail.get("f2")).toBe("live");
    detail.resize(400, 300);
    tick();
    // Out of reach now, so only kept alive: 10 s later it is back to its snapshot, and f0, still in view, is live.
    advance(KEEP_ALIVE_MS);
    tick();
    expect(detail.get("f2")).toBe("snapshot");
    expect(detail.get("f0")).toBe("live");
  });

  it("with no snapshots, frames off the budget are blocks; a first tile lifts one to its snapshot", () => {
    const snaps = createFakeSnapshotSource({ paint: false });
    const { view, detail, tick } = setup({ snapshots: snaps });
    view.getState().setCamera(at(0.25, 700, 200));
    tick();
    expect(detail.get("f3")).toBe("block");
    snaps.set("f3", fakeTile("f3"));
    tick();
    expect(detail.get("f3")).toBe("snapshot");
  });

  it("stops following everything when disconnected, timers included, and can connect again", () => {
    const { view, detail, stop, tick, pendingFrames, pendingTimers } = setup();
    view.getState().setCamera(at(0.5, 30000, 30000));
    tick();
    expect(pendingTimers()).toBe(1);
    stop();
    expect(pendingTimers()).toBe(0);
    view.getState().setCamera(at(0.1, 700, 200));
    expect(pendingFrames()).toBe(0);
    expect(detail.get("f0")).toBe("live");
    // Connecting again plans at once from where things are now.
    detail.connect();
    expect(detail.get("f0")).toBe("block");
  });
});

describe("snapshot sources", () => {
  it("NO_SNAPSHOTS has none and never calls back", () => {
    expect(NO_SNAPSHOTS.get("f0")).toBeNull();
    const off = NO_SNAPSHOTS.subscribe(() => {
      throw new Error("never");
    });
    off();
  });

  it("the fake paints a tile per frame, and a hot reload refreshes it with a new URL", () => {
    const snaps = createFakeSnapshotSource();
    const first = snaps.get("f0");
    expect(first).toMatch(/^data:image\/svg\+xml/);
    expect(snaps.get("f0")).toBe(first);
    expect(snaps.version("f0")).toBe(1);
    const heard = vi.fn();
    const off = snaps.subscribe(heard);
    snaps.refresh();
    expect(heard).toHaveBeenCalledWith("f0");
    expect(snaps.get("f0")).not.toBe(first);
    expect(snaps.version("f0")).toBe(2);
    off();
    snaps.refresh("f0");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("the fake tile is never white (so an e2e can tell it from a white flash)", () => {
    const svg = decodeURIComponent(fakeTile("f0").split(",")[1]!);
    expect(svg).not.toMatch(/fill="#fff(fff)?"/i);
    expect(svg).toContain('fill="#dfe5ee"');
  });

  it("set and clear by hand when it does not paint", () => {
    const snaps = createFakeSnapshotSource({ paint: false });
    expect(snaps.get("f0")).toBeNull();
    const heard = vi.fn();
    snaps.subscribe(heard);
    snaps.set("f0", "blob:x");
    expect(snaps.get("f0")).toBe("blob:x");
    snaps.set("f0", null);
    expect(snaps.get("f0")).toBeNull();
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
