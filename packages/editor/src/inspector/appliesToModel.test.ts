import { describe, expect, it } from "vitest";
import { appliesOptions, appliesTarget, defaultAppliesTo, NO_CALL_SITE, validAppliesTo } from "./appliesToModel.js";

describe("IN-4 Applies to", () => {
  it("defaults to This one when a prop or className can carry the edit, else Component", () => {
    expect(defaultAppliesTo(true)).toBe("one");
    expect(defaultAppliesTo(false)).toBe("component");
  });

  it("lists This one, Like this and Component in the board's order, with the counts it knows", () => {
    expect(appliesOptions({ canCarry: true, likeThis: 3, uses: 11 })).toEqual([
      { id: "one", label: "This one" },
      { id: "like", label: "Like this", count: 3 },
      { id: "component", label: "Component", count: 11 },
    ]);
  });

  it("leaves out counts it doesn't know", () => {
    const opts = appliesOptions({ canCarry: true });
    expect(opts.map((o) => o.count)).toEqual([undefined, undefined, undefined]);
  });

  it("can't pick This one or Like this when nothing at the call site can carry the edit", () => {
    const opts = appliesOptions({ canCarry: false, likeThis: 2 });
    expect(opts.find((o) => o.id === "one")?.disabled).toBe(NO_CALL_SITE);
    expect(opts.find((o) => o.id === "like")?.disabled).toBe(NO_CALL_SITE);
    expect(opts.find((o) => o.id === "component")?.disabled).toBeUndefined();
  });

  it("keeps a choice it can honour and falls back to the default otherwise", () => {
    expect(validAppliesTo("like", { canCarry: true })).toBe("like");
    expect(validAppliesTo(null, { canCarry: true })).toBe("one");
    expect(validAppliesTo("one", { canCarry: false })).toBe("component");
    expect(validAppliesTo(null, { canCarry: false })).toBe("component");
  });

  it("writes Component to the whole file and an instance to its line, for Used on", () => {
    expect(appliesTarget("component", "src/components/StatusPill.tsx:7:3")).toEqual({ file: "src/components/StatusPill.tsx" });
    expect(appliesTarget("one", "src/components/StatusPill.tsx:7:3")).toEqual({ file: "src/components/StatusPill.tsx", line: 7 });
    expect(appliesTarget("like", "src/components/StatusPill.tsx:7")).toEqual({ file: "src/components/StatusPill.tsx", line: 7 });
    expect(appliesTarget("component", "not a source")).toBeNull();
  });
});
