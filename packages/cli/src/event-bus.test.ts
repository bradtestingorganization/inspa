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
