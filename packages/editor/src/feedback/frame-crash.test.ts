import { describe, expect, it } from "vitest";
import { frameCrashDoing, frameCrashesToOffer, type FrameCrashFact } from "./feedback.js";

const live: FrameCrashFact = { status: { kind: "live" } };
const crashed = (message: string, fix?: "trying" | "tried"): FrameCrashFact => ({ status: { kind: "crashed", message }, ...(fix ? { fix } : {}) });
const names: Record<string, string> = { s1: "Dashboard", s2: "Invoices" };
const nameOf = (id: string) => names[id] ?? "this screen";

describe("frame crash offers (FB-2)", () => {
  it("offers each crashed frame once, with its name and error in What happened", () => {
    const offered = new Set<string>();
    expect(frameCrashesToOffer({ s1: live, s2: crashed("TypeError: items is undefined") }, nameOf, offered)).toEqual([
      { doing: "The screen Invoices crashed: TypeError: items is undefined" },
    ]);
    // The same crash again (a re-render, another facts update): no second toast.
    expect(frameCrashesToOffer({ s1: live, s2: crashed("TypeError: items is undefined") }, nameOf, offered)).toEqual([]);
    // A different error on the same frame is a new crash.
    expect(frameCrashesToOffer({ s2: crashed("RangeError: bad") }, nameOf, offered)).toEqual([{ doing: frameCrashDoing("Invoices", "RangeError: bad") }]);
  });

  it("waits while the agent tries its one fix on a draft, and offers once that fix is done", () => {
    const offered = new Set<string>();
    expect(frameCrashesToOffer({ s1: crashed("boom", "trying") }, nameOf, offered)).toEqual([]);
    expect(frameCrashesToOffer({ s1: crashed("boom", "tried") }, nameOf, offered)).toHaveLength(1);
  });

  it("offers nothing for live, loading, sign-in or snapshot frames", () => {
    const facts = { a: live, b: { status: { kind: "loading" } }, c: { status: { kind: "sign-in" } }, d: { status: { kind: "snapshot" } } };
    expect(frameCrashesToOffer(facts, nameOf, new Set())).toEqual([]);
  });
});
