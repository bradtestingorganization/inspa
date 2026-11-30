import { describe, expect, it } from "vitest";
import { extentWidth, moveScreens, SCREEN_GAP, setScreenStates, STATE_GAP, stateFrames, type WorkspaceDoc } from "../canvasModel.js";
import { asideOf, mergeAside, putBack } from "./spreadAside.js";

const base = (): WorkspaceDoc => ({
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "b", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
    { id: "c", route: "/help", viewport: "desktop", x: 0, y: 1000, w: 1280, h: 800 },
  ],
});
const xy = (d: WorkspaceDoc, id: string) => {
  const s = d.screens.find((x) => x.id === id)!;
  return { x: s.x, y: s.y };
};

describe("Spread's neighbours (FR-7)", () => {
  it("spread frames sit 80 px apart, and 80 px from their screen", () => {
    expect(STATE_GAP).toBe(80);
    const a = setScreenStates(base(), "a", ["empty", "error"]).screens[0]!;
    const [f1, f2] = stateFrames(a);
    expect(f1!.x - (a.x + a.w)).toBe(80);
    expect(f2!.x - (f1!.x + f1!.w)).toBe(80);
  });

  it("records the screens Spread moved aside, and only those", () => {
    const before = base();
    const after = setScreenStates(before, "a", ["empty", "error"]);
    const aside = asideOf(before, after, "a");
    expect(aside.map((m) => m.id)).toEqual(["b"]);
    expect(aside[0]!.from).toEqual({ x: 1400, y: 0 });
    expect(aside[0]!.to.x).toBe(extentWidth(after.screens[0]!) + SCREEN_GAP);
  });

  it("Collapse brings a moved neighbour back to where it was", () => {
    const before = base();
    const spread = setScreenStates(before, "a", ["empty", "error"]);
    const aside = asideOf(before, spread, "a");
    const collapsed = putBack(setScreenStates(spread, "a", null), aside);
    expect(xy(collapsed, "b")).toEqual({ x: 1400, y: 0 });
    expect(xy(collapsed, "c")).toEqual({ x: 0, y: 1000 });
  });

  it("leaves a neighbour the person moved since, and never drops one onto another screen", () => {
    const before = base();
    const spread = setScreenStates(before, "a", ["empty", "error"]);
    const aside = asideOf(before, spread, "a");
    // Moved by hand after Spread: it stays where the person put it.
    const handMoved = moveScreens(spread, ["b"], 0, 2000);
    expect(xy(putBack(setScreenStates(handMoved, "a", null), aside), "b")).toEqual(xy(handMoved, "b"));
    // Its old place is taken (a still has a row of states): it stays aside.
    const stillSpread = putBack(spread, aside);
    expect(xy(stillSpread, "b")).toEqual(xy(spread, "b"));
  });

  it("a second Spread keeps the first place a screen came from", () => {
    const first = [{ id: "b", from: { x: 1400, y: 0 }, to: { x: 3000, y: 0 } }];
    const second = [
      { id: "b", from: { x: 3000, y: 0 }, to: { x: 4000, y: 0 } },
      { id: "d", from: { x: 10, y: 0 }, to: { x: 20, y: 0 } },
    ];
    expect(mergeAside(first, second)).toEqual([
      { id: "b", from: { x: 1400, y: 0 }, to: { x: 4000, y: 0 } },
      { id: "d", from: { x: 10, y: 0 }, to: { x: 20, y: 0 } },
    ]);
  });
});
