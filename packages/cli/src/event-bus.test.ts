import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "./event-bus.js";

const changed = (file: string) => ({ type: "file.changed", files: [file], by: "inspa" }) as const;

describe("event bus (#12)", () => {
  it("numbers, stamps and sends each event to every subscriber in order", () => {
    const bus = createEventBus({ boot: "b1", now: () => new Date("2026-11-29T00:00:00.000Z") });
    const a: number[] = [];
    const b: number[] = [];
    bus.subscribe((f) => a.push(f.seq));
    const off = bus.subscribe((f) => b.push(f.seq));
    expect(bus.latest()).toBe(0);
    expect(bus.publish(changed("a.ts"))).toEqual({ kind: "event", seq: 1, at: "2026-11-29T00:00:00.000Z", event: changed("a.ts") });
    off();
    bus.publish(changed("b.ts"));
    expect(a).toEqual([1, 2]);
    expect(b).toEqual([1]);
    expect(bus.latest()).toBe(2);
  });

  it("refuses an event the protocol does not describe, and numbers nothing", () => {
    const bus = createEventBus();
    expect(() => bus.publish({ type: "file.changed", files: [], by: "inspa" })).toThrow();
    expect(() => bus.publish({ type: "nope" } as never)).toThrow();
    expect(bus.latest()).toBe(0);
  });

  it("replays what a client missed while it is kept, and says when it is not", () => {
    const bus = createEventBus({ boot: "b1", capacity: 3 });
    expect(bus.replay()).toEqual({ replay: "none", frames: [] });
    expect(bus.replay({ boot: "b1", after: 0 })).toEqual({ replay: "complete", frames: [] });
    for (const f of ["1", "2", "3", "4", "5"]) bus.publish(changed(f));
    // Kept: 3, 4, 5.
    expect(bus.replay({ boot: "b1", after: 2 }).frames.map((f) => f.seq)).toEqual([3, 4, 5]);
    expect(bus.replay({ boot: "b1", after: 4 })).toMatchObject({ replay: "complete" });
    expect(bus.replay({ boot: "b1", after: 4 }).frames.map((f) => f.seq)).toEqual([5]);
    expect(bus.replay({ boot: "b1", after: 5 })).toEqual({ replay: "complete", frames: [] });
    expect(bus.replay({ boot: "b1", after: 1 })).toEqual({ replay: "gap", frames: [] });
    expect(bus.replay({ boot: "b1", after: 6 })).toEqual({ replay: "reset", frames: [] });
    expect(bus.replay({ boot: "other", after: 3 })).toEqual({ replay: "reset", frames: [] });
  });

  describe("presence in the replay (item 7: cursor moves must not crowd out run.* and step.*)", () => {
    const member = (id: string, x = 0) => ({ id, name: id, color: "#335577", cursor: { x, y: 0.5 }, view: null });
    const join = (id: string) => ({ type: "presence.join", member: member(id) }) as const;
    const update = (id: string, x: number) => ({ type: "presence.update", member: member(id, x) }) as const;
    const leave = (id: string) => ({ type: "presence.leave", id, reason: "closed" }) as const;
    const types = (frames: { event: { type: string } }[]) => frames.map((f) => f.event.type);

    it("keeps a step through thousands of cursor moves, and replays only the newest update of each member", () => {
      const bus = createEventBus({ boot: "b1", capacity: 500 });
      const live: number[] = [];
      bus.subscribe((f) => live.push(f.seq));
      for (const id of ["a", "b", "c"]) bus.publish(join(id));
      bus.publish(changed("step.ts"));
      for (let i = 1; i <= 2000; i++) bus.publish(update(["a", "b", "c"][i % 3]!, i / 2000));
      // Every frame still went out live.
      expect(live).toHaveLength(2004);
      const r = bus.replay({ boot: "b1", after: 0 });
      expect(r.replay).toBe("complete");
      expect(types(r.frames)).toEqual([
        "presence.join",
        "presence.join",
        "presence.join",
        "file.changed",
        "presence.update",
        "presence.update",
        "presence.update",
      ]);
      // The newest move of each member, in the order they were sent.
      expect(r.frames.slice(4).map((f) => f.seq)).toEqual([2002, 2003, 2004]);
      expect(r.frames.at(-1)!.event).toEqual(update("c", 1)); // i = 2000 is c's
    });

    it("gives a client that resumes between a superseded update and its replacement the replacement, complete", () => {
      const bus = createEventBus({ boot: "b1", capacity: 3 });
      bus.publish(join("a")); // 1
      bus.publish(update("a", 0.1)); // 2, superseded by 4
      bus.publish(changed("x.ts")); // 3
      bus.publish(update("a", 0.2)); // 4
      expect(bus.replay({ boot: "b1", after: 2 })).toMatchObject({ replay: "complete" });
      expect(bus.replay({ boot: "b1", after: 2 }).frames.map((f) => f.seq)).toEqual([3, 4]);
      // Nothing was pushed out by capacity, so even from the start it is complete.
      expect(bus.replay({ boot: "b1", after: 0 }).frames.map((f) => f.seq)).toEqual([1, 3, 4]);
    });

    it("is not a gap when the oldest kept frame was superseded rather than pushed out", () => {
      const bus = createEventBus({ boot: "b1", capacity: 2 });
      bus.publish(update("a", 0.1)); // 1, the oldest kept, superseded by 3
      bus.publish(changed("x.ts")); // 2
      bus.publish(update("a", 0.2)); // 3
      // Kept: 2, 3; nothing pushed out by capacity.
      expect(bus.replay({ boot: "b1", after: 0 })).toMatchObject({ replay: "complete" });
      expect(bus.replay({ boot: "b1", after: 0 }).frames.map((f) => f.seq)).toEqual([2, 3]);
    });

    it("a leave takes the member's update out and is kept with its join", () => {
      const bus = createEventBus({ boot: "b1" });
      bus.publish(join("a")); // 1
      bus.publish(update("a", 0.1)); // 2
      bus.publish(leave("a")); // 3
      bus.publish(join("a")); // 4, back again
      bus.publish(update("a", 0.3)); // 5
      expect(bus.replay({ boot: "b1", after: 0 }).frames.map((f) => [f.seq, f.event.type])).toEqual([
        [1, "presence.join"],
        [3, "presence.leave"],
        [4, "presence.join"],
        [5, "presence.update"],
      ]);
    });

    it("is still a gap when capacity pushed out an event the client had not seen", () => {
      const bus = createEventBus({ boot: "b1", capacity: 2 });
      bus.publish(changed("1")); // 1, pushed out
      bus.publish(update("a", 0.1)); // 2, pushed out (it was a's newest update)
      bus.publish(changed("3")); // 3
      bus.publish(changed("4")); // 4
      expect(bus.replay({ boot: "b1", after: 0 })).toEqual({ replay: "gap", frames: [] });
      expect(bus.replay({ boot: "b1", after: 1 })).toEqual({ replay: "gap", frames: [] });
      expect(bus.replay({ boot: "b1", after: 2 }).frames.map((f) => f.seq)).toEqual([3, 4]);
      // a's next update has nothing left to take out.
      bus.publish(update("a", 0.2)); // 5; pushes out 3
      expect(bus.replay({ boot: "b1", after: 3 }).frames.map((f) => f.seq)).toEqual([4, 5]);
      expect(bus.replay({ boot: "b1", after: 2 })).toEqual({ replay: "gap", frames: [] });
    });
  });

  it("keeps sending to the others when one subscriber throws", () => {
    const onListenerError = vi.fn();
    const bus = createEventBus({ onListenerError });
    const got: number[] = [];
    bus.subscribe(() => {
      throw new Error("boom");
    });
    bus.subscribe((f) => got.push(f.seq));
    bus.publish(changed("a.ts"));
    expect(got).toEqual([1]);
    expect(onListenerError).toHaveBeenCalledTimes(1);
  });
});
