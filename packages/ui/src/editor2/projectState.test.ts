import { describe, expect, it } from "vitest";
import { claimProjectState, PROJECT_KEYS } from "./projectState.js";

const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe("claimProjectState", () => {
  it("keeps state on a first visit and when the same project reopens", () => {
    const s = mem({ "inspa:last-selection": "x" });
    expect(claimProjectState("ledgerly", s)).toBe(false);
    expect(claimProjectState("ledgerly", s)).toBe(false);
    expect(s.m.get("inspa:last-selection")).toBe("x");
  });
  it("clears the fixed-key state when another project takes the origin, and leaves namespaced keys", () => {
    const s = mem({ "inspa.editor.owner": "ledgerly", "inspa.editor.camera:ledgerly": "c", ...Object.fromEntries(PROJECT_KEYS.map((k) => [k, "1"])) });
    expect(claimProjectState("shop", s)).toBe(true);
    for (const k of PROJECT_KEYS) expect(s.m.has(k)).toBe(false);
    expect(s.m.get("inspa.editor.camera:ledgerly")).toBe("c");
    expect(claimProjectState("shop", s)).toBe(false);
  });
});
