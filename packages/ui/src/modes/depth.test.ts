import { describe, expect, it, vi } from "vitest";
import { DEPTH_KEY, createDepthStore, depthFlags, isDepth, projectDepth } from "./depth.js";

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    map: m,
  };
}

describe("depthFlags", () => {
  it("Simple shows layers (every file, 29 Nov), hides terminal, diff, file paths and token names, asks for one result (P1-9), and leaves by Make it real", () => {
    expect(depthFlags("simple")).toEqual({
      layers: true,
      terminal: false,
      diff: false,
      filePaths: false,
      tokenNames: false,
      defaultOptions: 1,
      leaving: "make-it-real",
    });
  });
  it("Pro shows everything, asks for one result, and leaves by Hand off", () => {
    expect(depthFlags("pro")).toEqual({ layers: true, terminal: true, diff: true, filePaths: true, tokenNames: true, defaultOptions: 1, leaving: "hand-off" });
  });
});

describe("projectDepth", () => {
  it("is Pro for a repo with a component library, Simple otherwise", () => {
    expect(projectDepth({ componentLibrary: true })).toBe("pro");
    expect(projectDepth({ componentLibrary: false })).toBe("simple");
  });
});

describe("isDepth", () => {
  it("accepts only the two depths", () => {
    expect(isDepth("simple")).toBe(true);
    expect(isDepth("pro")).toBe(true);
    expect(isDepth("Pro")).toBe(false);
    expect(isDepth(null)).toBe(false);
  });
});

describe("createDepthStore", () => {
  it("answers Pro until the project or the person says otherwise", () => {
    const s = createDepthStore(memory());
    expect(s.get()).toBe("pro");
    expect(s.chosen()).toBeUndefined();
  });

  it("uses the project's default while the person has no choice", () => {
    const s = createDepthStore(memory());
    const l = vi.fn();
    s.subscribe(l);
    s.setProjectDefault("simple");
    expect(s.get()).toBe("simple");
    expect(l).toHaveBeenCalledTimes(1);
  });

  it("remembers the person's choice, which wins over the project's default", () => {
    const store = memory();
    const s = createDepthStore(store);
    s.set("simple");
    expect(store.map.get(DEPTH_KEY)).toBe("simple");
    s.setProjectDefault("pro");
    expect(s.get()).toBe("simple");
    // A new window (or a reload) reads it back.
    expect(createDepthStore(store).get()).toBe("simple");
  });

  it("ignores a stored value that is not a depth", () => {
    expect(createDepthStore(memory({ [DEPTH_KEY]: "expert" })).get()).toBe("pro");
  });

  it("notifies only on a real change, and stops after unsubscribe", () => {
    const s = createDepthStore(memory());
    const l = vi.fn();
    const off = s.subscribe(l);
    s.set("pro");
    expect(l).not.toHaveBeenCalled();
    s.set("simple");
    expect(l).toHaveBeenCalledTimes(1);
    off();
    s.set("pro");
    expect(l).toHaveBeenCalledTimes(1);
  });

  it("keeps working when storage throws", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
    };
    const s = createDepthStore(blocked);
    expect(s.get()).toBe("pro");
    s.set("simple");
    expect(s.get()).toBe("simple");
  });

  it("works with no storage at all", () => {
    const s = createDepthStore(undefined);
    s.set("simple");
    expect(s.get()).toBe("simple");
  });
});
