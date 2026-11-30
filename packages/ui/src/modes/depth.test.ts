import { describe, expect, it, vi } from "vitest";
import * as modes from "./index.js";
import { createDepthStore, depthFlags, isDepth, projectDepth } from "./depth.js";

describe("depthFlags", () => {
  it("a draft's flags show layers (every file, 29 Nov), hide terminal, diff, file paths and token names, and ask for one result (P1-9)", () => {
    expect(depthFlags("simple")).toEqual({ layers: true, terminal: false, diff: false, filePaths: false, tokenNames: false, defaultOptions: 1 });
  });
  it("a repo file's flags show everything and ask for one result", () => {
    expect(depthFlags("pro")).toEqual({ layers: true, terminal: true, diff: true, filePaths: true, tokenNames: true, defaultOptions: 1 });
  });
  it("say nothing about the way out: its words follow the file depth (leavingCopy)", () => {
    for (const d of ["simple", "pro"] as const) expect(depthFlags(d)).not.toHaveProperty("leaving");
  });
});

describe("projectDepth (from facts: Decisions › Files, not modes)", () => {
  it("is the code set for a file linked to a repo, the design set for a draft", () => {
    expect(projectDepth({ repoLinked: true })).toBe("pro");
    expect(projectDepth({ repoLinked: false })).toBe("simple");
  });
});

describe("isDepth", () => {
  it("accepts only the two flag sets", () => {
    expect(isDepth("simple")).toBe(true);
    expect(isDepth("pro")).toBe(true);
    expect(isDepth("Pro")).toBe(false);
    expect(isDepth(null)).toBe(false);
  });
});

describe("createDepthStore (facts only, no switch)", () => {
  it("counts the canvas as linked to a repo until the host says otherwise", () => {
    const s = createDepthStore();
    expect(s.repoLinked()).toBe(true);
    expect(s.get()).toBe("pro");
    expect(createDepthStore({ repoLinked: false }).get()).toBe("simple");
  });

  it("follows the file's fact and notifies only on a real change", () => {
    const s = createDepthStore();
    const l = vi.fn();
    const off = s.subscribe(l);
    s.setRepoLinked(true);
    expect(l).not.toHaveBeenCalled();
    s.setRepoLinked(false);
    expect(s.get()).toBe("simple");
    expect(l).toHaveBeenCalledTimes(1);
    // Make it real links the draft to a repo: the same canvas now shows the code set.
    s.setRepoLinked(true);
    expect(s.get()).toBe("pro");
    expect(l).toHaveBeenCalledTimes(2);
    off();
    s.setRepoLinked(false);
    expect(l).toHaveBeenCalledTimes(2);
  });

  it("has no person's choice: nothing to set a depth by, nothing remembered", () => {
    const s = createDepthStore() as unknown as Record<string, unknown>;
    expect(s.set).toBeUndefined();
    expect(s.chosen).toBeUndefined();
    expect(s.setProjectDefault).toBeUndefined();
    expect((modes as Record<string, unknown>).DEPTH_KEY).toBeUndefined();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    createDepthStore().setRepoLinked(false);
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
});
