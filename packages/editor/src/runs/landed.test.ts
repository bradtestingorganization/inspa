import { describe, expect, it } from "vitest";
import type { ElementRef } from "../overlay/selection.js";
import { createLineLife, keptPast, LINE_MS, newlyEnded, newlyLanded, washTargets, type LineClock } from "./landed.js";
import type { Run } from "./store.js";

/** A hand-wound clock: tests never wait. */
function fakeClock() {
  let t = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const clock: LineClock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimeout: (id) => {
      timers = timers.filter((x) => x.id !== id);
    },
  };
  const tick = (ms: number) => {
    t += ms;
    for (const x of timers.filter((y) => y.at <= t)) {
      timers = timers.filter((y) => y.id !== x.id);
      x.fn();
    }
  };
  return { clock, tick };
}

// T-RN-02 (master doc › V3-09 Runs, MO-RN-11, MO-RN-12, MO-RN-13): a landed line's 4 s.
describe("T-RN-02 the landed line's lifetime", () => {
  it("lives 4 s, then leaves", () => {
    const { clock, tick } = fakeClock();
    const left: string[] = [];
    const life = createLineLife(clock, (id) => left.push(id));
    expect(LINE_MS).toBe(4000);
    life.start("a");
    expect(life.showing()).toEqual(["a"]);
    tick(3999);
    expect(left).toEqual([]);
    tick(1);
    expect(left).toEqual(["a"]);
    expect(life.showing()).toEqual([]);
  });

  it("pauses while hovered or focused and resumes with the time left", () => {
    const { clock, tick } = fakeClock();
    const left: string[] = [];
    const life = createLineLife(clock, (id) => left.push(id));
    life.start("a");
    tick(1000);
    life.pause("a");
    tick(60_000);
    expect(left).toEqual([]);
    life.resume("a");
    tick(2999);
    expect(left).toEqual([]);
    tick(1);
    expect(left).toEqual(["a"]);
  });

  it("See changes removes it at once", () => {
    const { clock, tick } = fakeClock();
    const left: string[] = [];
    const life = createLineLife(clock, (id) => left.push(id));
    life.start("a");
    life.leave("a");
    expect(left).toEqual(["a"]);
    tick(5000);
    expect(left).toEqual(["a"]);
  });

  it("a stopped run's line is the same: it ends, says Stopped, and gets the same 4 s", () => {
    const before = [run("a", "running"), run("b", "running"), run("c", "landed", 3)];
    const after = [run("a", "stopped", 9), run("b", "landed", 9), run("c", "landed", 3)];
    expect(newlyEnded(after, before).map((r) => r.id)).toEqual(["a", "b"]);
    expect(newlyEnded(after, after)).toEqual([]);
    // A run that was already over when the stack mounted never gets a line.
    expect(newlyEnded([run("d", "landed", 1)], [run("d", "landed", 1)])).toEqual([]);
  });
});

const run = (id: string, state: Run["state"], endedAt?: number, src?: string): Run => ({ id, prompt: id, state, by: "you", at: 1, endedAt, src });
const el = (src: string, nth = 0): ElementRef => ({ frameId: "f1", src, nth, box: { x: 1, y: 2, width: 3, height: 4 }, name: "th", isComponent: false });

describe("RN-9 landed wash", () => {
  it("washes a run once when it lands, not again while it stays landed", () => {
    const running = [run("a", "running"), run("b", "landed", 5)];
    const landed = [run("a", "landed", 9), run("b", "landed", 5)];
    expect(newlyLanded(landed, running).map((r) => r.id)).toEqual(["a"]);
    expect(newlyLanded(landed, landed)).toEqual([]);
  });

  it("washes again when a retried run lands a second time", () => {
    expect(newlyLanded([run("a", "landed", 20)], [run("a", "landed", 9)]).map((r) => r.id)).toEqual(["a"]);
  });

  it("does not wash failed or stopped runs", () => {
    expect(newlyLanded([run("a", "failed", 9), run("b", "stopped", 9)], [run("a", "running"), run("b", "running")])).toEqual([]);
  });

  it("lands on the selected elements written at the run's source, every one of them", () => {
    const sel = [el("src/T.tsx:4:11", 0), el("src/T.tsx:4:11", 1), el("src/T.tsx:9:3")];
    expect(washTargets({ src: "src/T.tsx:4:11" }, sel).map((e) => e.nth)).toEqual([0, 1]);
  });

  it("matches a relative source against the frame's absolute one", () => {
    expect(washTargets({ src: "src/T.tsx:4:11" }, [el("/app/src/T.tsx:4:11")])).toHaveLength(1);
    expect(washTargets({ src: "rc/T.tsx:4:11" }, [el("/app/src/T.tsx:4:11")])).toHaveLength(0);
  });

  it("washes nothing when the run's element isn't in the canvas's selection, or the run has no source", () => {
    expect(washTargets({ src: "src/T.tsx:4:11" }, [el("src/T.tsx:9:3")])).toEqual([]);
    expect(washTargets({}, [el("src/T.tsx:4:11")])).toEqual([]);
  });
});

describe("keptPast (V3-09 C, #1311)", () => {
  it("is true only when a landed or stopped line has outlived its 4 s", () => {
    const now = 10_000;
    expect(keptPast([{ state: "landed", endedAt: now - 3_999 }], now)).toBe(false);
    expect(keptPast([{ state: "landed", endedAt: now - LINE_MS }], now)).toBe(true);
    expect(keptPast([{ state: "stopped", endedAt: now - 5_000 }], now)).toBe(true);
    expect(keptPast([{ state: "running", endedAt: now - 5_000 }], now)).toBe(false);
    expect(keptPast([], now)).toBe(false);
  });
});
