import { describe, expect, it } from "vitest";
import { runsAnchor } from "./anchor.js";
import { FOCUSED_PAIR, placeComposer, TOASTS_CLEAR } from "./placement.js";

describe("placeComposer (CM-1: centred, never under a panel, the navigator or the minimap)", () => {
  it("with no islands, centres between the open panels", () => {
    expect(placeComposer({ width: 1440, panelLeft: 316, panelRight: 308, islandsLeft: null })).toEqual({ left: 0, right: 0 });
    expect(placeComposer({ width: 1280, panelLeft: 316, panelRight: 308, islandsLeft: null })).toEqual({ left: 316, right: 308 });
  });

  it("ignores islands under the inspector: its edge already bounds the pair", () => {
    expect(placeComposer({ width: 1440, panelLeft: 0, panelRight: 308, islandsLeft: 1240 })).toEqual({ left: 0, right: 0 });
    expect(placeComposer({ width: 1280, panelLeft: 0, panelRight: 308, islandsLeft: 1100 })).toEqual({ left: 0, right: 308 });
  });

  it("opening a rail panel does not move the pair while the window is wide enough for both", () => {
    const closed = placeComposer({ width: 1920, panelLeft: 0, panelRight: 0, islandsLeft: null });
    expect(placeComposer({ width: 1920, panelLeft: 316, panelRight: 0, islandsLeft: null })).toEqual(closed);
    expect(placeComposer({ width: 1920, panelLeft: 316, panelRight: 308, islandsLeft: null })).toEqual(closed);
    expect(placeComposer({ width: 1280, panelLeft: 316, panelRight: 0, islandsLeft: null })).toEqual({ left: 316, right: 0 });
  });

  it("opening a frame (the inspector appears) does not move the pair while it still clears the inspector", () => {
    const closed = placeComposer({ width: 1920, panelLeft: 0, panelRight: 0, islandsLeft: null });
    expect(placeComposer({ width: 1920, panelLeft: 0, panelRight: 308, islandsLeft: null })).toEqual(closed);
  });

  it("stays centred on the canvas area when the focused pair fits beside the islands", () => {
    expect(placeComposer({ width: 1920, panelLeft: 0, panelRight: 0, islandsLeft: 1554 })).toEqual({ left: 0, right: 0 });
  });

  it("moves left just enough when it would reach under them: the focused pair ends 12 px short of the islands", () => {
    // 1440 wide, the navigator 354 px at 12 px from the edge: centred, the focused pair would end past its left edge.
    expect(720 + FOCUSED_PAIR / 2).toBeGreaterThan(1074);
    const place = placeComposer({ width: 1440, panelLeft: 0, panelRight: 0, islandsLeft: 1074 });
    expect(place).toEqual({ left: 0, right: 102 });
    const centre = (place.left + 1440 - place.right) / 2;
    expect(centre + FOCUSED_PAIR / 2 - 12).toBe(1074 - 12);
  });

  it("too narrow to move far enough beside the open rail panel: the band left of the islands, clear of the panel", () => {
    expect(placeComposer({ width: 1440, panelLeft: 316, panelRight: 0, islandsLeft: 1074 })).toEqual({ left: 316, right: 366 });
  });

  it("stays centred when only the minimap's edge is near and the pair clears it", () => {
    expect(placeComposer({ width: 1440, panelLeft: 0, panelRight: 0, islandsLeft: 1196 })).toEqual({ left: 0, right: 0 });
  });

  it("at 1280 and 1024 the move stops at the toasts' corner and the input shrinks instead", () => {
    expect(placeComposer({ width: 1280, panelLeft: 0, panelRight: 0, islandsLeft: 914 })).toEqual({ left: TOASTS_CLEAR, right: 366 });
    expect(placeComposer({ width: 1024, panelLeft: 0, panelRight: 0, islandsLeft: 658 })).toEqual({ left: TOASTS_CLEAR, right: 366 });
  });
});

describe("the runs column anchors on the composer", () => {
  it("ends 8 px above the capsule top-left corner, wherever placement put it", () => {
    expect(runsAnchor({ left: 140, top: 700, width: 800, height: 48 })).toEqual({ left: 140, top: 692 });
  });
});
