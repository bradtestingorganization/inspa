import { describe, expect, it } from "vitest";
import { bannerMove } from "./bannerMorph.js";

const m = (kind: string, text: string, width: number) => ({ kind, text, width });

describe("bannerMove (V3-10 MO-HI-5)", () => {
  it("does nothing for a banner that just appeared", () => {
    expect(bannerMove(null, m("viewing", "Viewing 1 turn ago · read-only", 300), false)).toBe("none");
  });
  it("morphs between kinds, as before", () => {
    expect(bannerMove(m("reconnecting", "Reconnecting", 120), m("viewing", "Viewing 13:30", 200), false)).toBe("kind");
  });
  it("morphs the width when the distance's words change the width", () => {
    expect(bannerMove(m("viewing", "Viewing 1 turn ago · read-only", 300), m("viewing", "Viewing 12 turns ago · read-only", 318), false)).toBe("width");
  });
  it("leaves a banner alone when its words change but its width does not", () => {
    expect(bannerMove(m("viewing", "Viewing 2 turns ago · read-only", 310), m("viewing", "Viewing 3 turns ago · read-only", 310.2), false)).toBe("none");
  });
  it("never cuts an enter short", () => {
    expect(bannerMove(m("viewing", "Viewing 1 turn ago · read-only", 300), m("viewing", "Viewing 12 turns ago · read-only", 318), true)).toBe("none");
  });
  it("does nothing when nothing changed", () => {
    expect(bannerMove(m("viewing", "a", 300), m("viewing", "a", 300), false)).toBe("none");
  });
});
