/** Frame focus (E04 FR-1): it is a selected frame, follows a single click, and Esc leaves it before the selection. */
import { describe, expect, it } from "vitest";
import { nextRegion, type Region } from "./focus.js";
import { createViewStore } from "./view.js";

describe("T-FO-03 nextRegion: F6 order", () => {
  const all: Region[] = ["banner", "panels", "canvas", "inspector", "composer"];
  it("walks banner → panels → canvas → inspector → composer → banner", () => {
    const seen: Array<Region | null> = [];
    let at: Region | null = "banner";
    for (let i = 0; i < 5; i++) seen.push((at = nextRegion(at, all)));
    expect(seen).toEqual(["panels", "canvas", "inspector", "composer", "banner"]);
  });
  it("skips closed regions", () => {
    expect(nextRegion("canvas", ["banner", "panels", "canvas", "composer"])).toBe("composer");
    expect(nextRegion("panels", ["banner", "panels", "composer"])).toBe("composer");
  });
  it("⇧ reverses, skipping the same way", () => {
    expect(nextRegion("banner", all, true)).toBe("composer");
    expect(nextRegion("composer", ["banner", "panels", "canvas", "composer"], true)).toBe("canvas");
  });
  it("from no region starts at the first open one (the last going back); none open is null", () => {
    expect(nextRegion(null, all)).toBe("banner");
    expect(nextRegion(null, ["canvas", "composer"])).toBe("canvas");
    expect(nextRegion(null, all, true)).toBe("composer");
    expect(nextRegion("canvas", [])).toBeNull();
  });
});

describe("frame focus", () => {
  it("focusing selects the frame, and focusFrame(null) keeps the selection", () => {
    const v = createViewStore();
    v.getState().focusFrame("a");
    expect(v.getState()).toMatchObject({ focusedFrame: "a", selected: "a", selection: ["a"] });
    v.getState().focusFrame(null);
    expect(v.getState()).toMatchObject({ focusedFrame: null, selected: "a" });
  });

  it("a click on another frame moves the focus; empty canvas or a marquee clears it", () => {
    const v = createViewStore();
    v.getState().focusFrame("a");
    v.getState().select("b");
    expect(v.getState().focusedFrame).toBe("b");
    v.getState().selectMany(["a", "b"]);
    expect(v.getState().focusedFrame).toBeNull();
    v.getState().focusFrame("a");
    v.getState().select(null);
    expect(v.getState()).toMatchObject({ focusedFrame: null, selected: null });
  });

  it("selecting without focus never focuses", () => {
    const v = createViewStore();
    v.getState().select("a");
    expect(v.getState().focusedFrame).toBeNull();
  });
});
