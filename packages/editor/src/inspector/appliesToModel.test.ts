import type { LayerNode } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import {
  appliesCounts,
  appliesOptions,
  appliesTarget,
  defaultAppliesTo,
  NO_CALL_SITE,
  validAppliesTo,
} from "./appliesToModel.js";

describe("IN-4 Applies to", () => {
  it("defaults to Like this (V3-07 at rest) when a prop or className can carry the edit, else Component", () => {
    expect(defaultAppliesTo(true)).toBe("like");
    expect(defaultAppliesTo(false)).toBe("component");
  });

  it("lists This one, Like this and Everywhere (V3-07; the Component choice) in the board's order, with the counts it knows", () => {
    expect(appliesOptions({ canCarry: true, likeThis: 3, uses: 11 })).toEqual([
      { id: "one", label: "This one" },
      { id: "like", label: "Like this", count: 3 },
      { id: "component", label: "Everywhere", count: 11 },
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
    expect(validAppliesTo(null, { canCarry: true })).toBe("like");
    expect(validAppliesTo("one", { canCarry: false })).toBe("component");
    expect(validAppliesTo(null, { canCarry: false })).toBe("component");
  });

  it("writes Component to the whole file and an instance to its line, for Used on", () => {
    expect(
      appliesTarget("component", "src/components/StatusPill.tsx:7:3"),
    ).toEqual({ file: "src/components/StatusPill.tsx" });
    expect(appliesTarget("one", "src/components/StatusPill.tsx:7:3")).toEqual({
      file: "src/components/StatusPill.tsx",
      line: 7,
    });
    expect(appliesTarget("like", "src/components/StatusPill.tsx:7")).toEqual({
      file: "src/components/StatusPill.tsx",
      line: 7,
    });
    expect(appliesTarget("component", "not a source")).toBeNull();
  });

  describe("counts", () => {
    const PILL = "src/components/StatusPill.tsx:7:5";
    const pill = (id: string, usage: string): LayerNode => ({
      id,
      kind: "component",
      label: "StatusPill",
      component: "StatusPill",
      tag: "span",
      src: PILL,
      usage,
      children: [],
    });
    const div = (id: string, kids: LayerNode[]): LayerNode => ({
      id,
      kind: "element",
      label: "div",
      component: "Page",
      tag: "div",
      src: "src/Page.tsx:3:1",
      children: kids,
    });
    // Two pills from one call site (a list), one from another.
    const nodes = [
      div("d", [
        pill("a", "src/List.tsx:9:7"),
        pill("b", "src/List.tsx:9:7"),
        pill("c", "src/Header.tsx:4:3"),
      ]),
    ];

    it("counts Like this from the layers tree (same source and call site) and Component from the uses", () => {
      expect(
        appliesCounts({ nodes, truncated: false }, { src: PILL, nth: 1 }, 11),
      ).toEqual({ likeThis: 2, uses: 11 });
      expect(
        appliesCounts({ nodes, truncated: false }, { src: PILL, nth: 2 }, 11),
      ).toEqual({ likeThis: 1, uses: 11 });
    });

    it("Everywhere is never less than Like this (AU-6): a uses count of call sites is raised to the instances on the screen", () => {
      // StatusPill is called from one place in code (uses 1) but renders three times on this screen.
      expect(
        appliesCounts({ nodes, truncated: false }, { src: PILL, nth: 0 }, 1),
      ).toEqual({ likeThis: 2, uses: 3 });
    });

    it("leaves a count out when it isn't known, never a 0 or a guess", () => {
      expect(appliesCounts(null, { src: PILL, nth: 0 }, undefined)).toEqual({});
      expect(appliesCounts(null, { src: PILL, nth: 0 }, 4)).toEqual({
        uses: 4,
      });
      expect(
        appliesCounts(
          { nodes, truncated: true },
          { src: PILL, nth: 0 },
          undefined,
        ),
      ).toEqual({});
      expect(
        appliesCounts(
          { nodes, truncated: false },
          { src: "src/Other.tsx:1:1", nth: 0 },
          undefined,
        ),
      ).toEqual({});
      // A plain element has no Like this count: the count is a component's.
      expect(
        appliesCounts(
          { nodes, truncated: false },
          { src: "src/Page.tsx:3:1", nth: 0 },
          undefined,
        ),
      ).toEqual({});
    });
  });
});
