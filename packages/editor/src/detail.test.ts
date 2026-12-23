// The level of detail at run time (SH-3, detail.ts) and the snapshot sources (snapshots.ts): the plan follows the camera
// subscription at most once per animation frame, tells only the frames whose detail changed (a pan renders nothing),
// wakes itself when a 10 s keep-alive runs out, and a frame's first tile lifts it from a block to its snapshot.
import { describe, expect, it, vi } from "vitest";
import { createDetailStore, STILL_MS, type DetailClock } from "./detail.js";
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
    for (let i = 1; i <= 5; i++) view.getState().setCamera(at(0.5, 700 + i, 200), "user");
    expect(pendingFrames()).toBe(1);
    tick();
    expect(f0).not.toHaveBeenCalled();
    expect(f15).not.toHaveBeenCalled();
    // Zooming out past 40% turns every live frame into its snapshot: each hears of it once, the others not at all.
    view.getState().setCamera(at(0.1, 700, 200), "user");
    tick();
    expect(detail.get("f0")).toBe("snapshot");
    expect(f0).toHaveBeenCalledTimes(1);
    expect(f15).not.toHaveBeenCalled();
  });

  it("a live frame that leaves the camera stays live 10 s, then drops back by itself", () => {
    const { view, detail, tick, advance } = setup();
    expect(detail.get("f0")).toBe("live");
    view.getState().setCamera(at(0.5, 30000, 30000), "user");
    tick();
    expect(detail.get("f0")).toBe("live");
    advance(KEEP_ALIVE_MS - 1);
    tick();
    expect(detail.get("f0")).toBe("live");
    advance(1);
    tick();
    expect(detail.get("f0")).toBe("snapshot");
  });

  it("a picked screen is live with its linked screens warm; open alone (F), nothing else runs", () => {
    const { view, doc, detail, tick, advance } = setup();
    doc.getState().mirror({ arrows: [{ from: "f9", to: "f10" }] });
    expect(detail.get("f0")).toBe("live");
    const settle = () => {
      tick();
      advance(STILL_MS);
      tick();
    };
    view.getState().select("f9");
    settle();
    expect([detail.get("f0"), detail.get("f9"), detail.get("f10")]).toEqual(["live", "live", "live"]);
    view.getState().focusFrame("f9");
    settle();
    expect([detail.get("f0"), detail.get("f9"), detail.get("f10")]).toEqual(["snapshot", "live", "snapshot"]);
    view.getState().focusFrame(null);
    settle();
    expect(detail.get("f0")).toBe("live");
  });

  it("a frame goes live only once the camera is still: a flight holds it at its snapshot until STILL_MS after the last move (#933)", () => {
    const { view, detail, tick, advance, pendingTimers } = setup();
    expect(detail.get("f0")).toBe("live");
    // Fly from far left of the canvas to f9 (second row), writing the camera every 16 ms like runFlight.
    view.getState().setCamera(at(0.5, 30000, 30000), "user");
    tick();
    advance(KEEP_ALIVE_MS);
    tick();
    expect(detail.get("f9")).toBe("snapshot");
    const f9 = vi.fn();
    detail.subscribe("f9", f9);
    for (let i = 1; i <= 20; i++) {
      advance(16);
      view.getState().setCamera(at(0.5, 30000 - i * 1450, 30000 - i * 1478), "user");
      tick();
      expect(detail.get("f9")).not.toBe("live");
    }
    // Landed on f9: still held for STILL_MS, then the hold's own timer plans again and f9 goes live, told once.
    expect(view.getState().camera).toEqual(at(0.5, 1000, 440));
    advance(STILL_MS - 1);
    tick();
    expect(detail.get("f9")).toBe("snapshot");
    expect(pendingTimers()).toBeGreaterThan(0);
    advance(1);
    tick();
    expect(detail.get("f9")).toBe("live");
    expect(f9.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("frames already live stay live while the camera moves, and a held frame with no tile stays a block", () => {
    const { view, detail, tick, advance } = setup({ snapshots: NO_SNAPSHOTS });
    expect(detail.get("f0")).toBe("live");
    view.getState().setCamera(at(0.5, 701, 200), "user");
    tick();
    expect(detail.get("f0")).toBe("live");
    // Far away at 50%: f12 (no tile) would go live, but the camera just moved.
    view.getState().setCamera(at(0.5, 3200, 760), "user");
    tick();
    expect(detail.get("f12")).toBe("block");
    advance(STILL_MS);
    tick();
    expect(detail.get("f12")).toBe("live");
  });

  it("a flight's slow frame (longer than STILL_MS, under load) still counts as moving: motion is seen when the plan runs", () => {
    const { view, detail, tick, advance } = setup({ snapshots: NO_SNAPSHOTS });
    view.getState().setCamera(at(0.5, 2000, 700), "user");
    advance(STILL_MS * 2);
    tick();
    expect(detail.get("f12")).toBe("block");
    view.getState().setCamera(at(0.5, 3200, 760), "user");
    advance(STILL_MS * 2);
    tick();
    expect(detail.get("f12")).toBe("block");
    advance(STILL_MS);
    tick();
    expect(detail.get("f12")).toBe("live");
  });

  it("a new selection waits for the camera too: its flight starts on the next frame, so it never mounts before it", () => {
    const { view, detail, tick, advance } = setup();
    view.getState().setCamera(at(0.2, 700, 200), "user");
    tick();
    advance(STILL_MS);
    tick();
    expect(detail.get("f3")).toBe("snapshot");
    // Selected with the camera still: held one STILL_MS anyway (the selected screen is live at any zoom).
    view.getState().select("f3");
    tick();
    expect(detail.get("f3")).toBe("snapshot");
    advance(STILL_MS);
    tick();
    expect(detail.get("f3")).toBe("live");
  });

  it("follows the window's size: a smaller window has fewer frames in reach", () => {
    const { view, detail, tick, advance } = setup({ n: 40 });
    view.getState().setCamera({ x: 0, y: 0, zoom: 1 }, "user");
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
    view.getState().setCamera(at(0.25, 700, 200), "user");
    tick();
    expect(detail.get("f3")).toBe("block");
    snaps.set("f3", fakeTile("f3"));
    tick();
    expect(detail.get("f3")).toBe("snapshot");
  });

  it("stops following everything when disconnected, timers included, and can connect again", () => {
    const { view, detail, stop, tick, pendingFrames, pendingTimers } = setup();
    view.getState().setCamera(at(0.5, 30000, 30000), "user");
    tick();
    expect(pendingTimers()).toBe(1);
    stop();
    expect(pendingTimers()).toBe(0);
    view.getState().setCamera(at(0.1, 700, 200), "user");
    expect(pendingFrames()).toBe(0);
    expect(detail.get("f0")).toBe("live");
    // Connecting again plans at once from where things are now.
    detail.connect();
    expect(detail.get("f0")).toBe("snapshot");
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
