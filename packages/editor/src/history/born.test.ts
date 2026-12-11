import { describe, expect, it } from "vitest";
import { bornAtTop, flipFrom, followBorn } from "./born.js";

describe("bornAtTop (V3-10 MO-HI-9)", () => {
  it("is empty on the first render", () => {
    expect(bornAtTop(null, [3, 2, 1])).toEqual([]);
    expect(bornAtTop([], [3, 2, 1])).toEqual([]);
  });

  it("finds a Restore or Undo turn added at the top", () => {
    expect(bornAtTop([2, 1], [3, 2, 1])).toEqual([3]);
  });

  it("finds a landed run that replaced its pending card", () => {
    // The pending card (a negative id) goes; the landed turn is born in its place.
    expect(bornAtTop([-1_000_000_100, 2, 1], [3, 2, 1])).toEqual([3]);
  });

  it("finds two turns that landed in one render", () => {
    expect(bornAtTop([2, 1], [4, 3, 2, 1])).toEqual([4, 3]);
  });

  it("is empty when nothing new is at the top", () => {
    expect(bornAtTop([3, 2, 1], [3, 2, 1])).toEqual([]);
    expect(bornAtTop([3, 2, 1], [2, 1])).toEqual([]);
    // A card that reappears lower down (a filter cleared) is not a new turn.
    expect(bornAtTop([3, 1], [3, 2, 1])).toEqual([]);
  });

  it("is empty when the list is a different one", () => {
    expect(bornAtTop([2, 1], [9, 8])).toEqual([]);
  });
});

describe("flipFrom (V3-10 MO-HI-9)", () => {
  const now = { left: 10, top: 200, width: 300, height: 80 };

  it("puts a card that moved down back where it was drawn", () => {
    expect(flipFrom(now, 100, 190)).toEqual({ left: 10, top: 110, width: 300, height: 80 });
  });

  it("starts from the card's in-flight place when a second turn lands mid-move", () => {
    // Layout top went 190 -> 280, but the card is still drawn 30 px above its layout box: it starts there, 90 px up.
    expect(flipFrom({ ...now, top: 250 }, 190, 280)).toEqual({ left: 10, top: 160, width: 300, height: 80 });
  });

  it("is null for a card that did not move", () => {
    expect(flipFrom(now, 190, 190)).toBeNull();
    expect(flipFrom(now, 190, 190.2)).toBeNull();
  });
});

describe("followBorn (V3-10 MO-HI-9: the new card is in view)", () => {
  it("scrolls to the top when the person's Restore or Undo added a turn below the fold", () => {
    expect(followBorn([3], true, 240)).toBe(0);
  });

  it("stays put when the list is already at the top", () => {
    expect(followBorn([3], true, 0)).toBeNull();
  });

  it("never moves the list for a run that landed on its own", () => {
    expect(followBorn([3], false, 240)).toBeNull();
  });

  it("does nothing when no turn was born", () => {
    expect(followBorn([], true, 240)).toBeNull();
  });
});
