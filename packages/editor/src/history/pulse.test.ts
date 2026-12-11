// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { pulseChanged, shouldPulse } from "./pulse.js";

describe("MO-HI-8 Changed ring pulse", () => {
  it("pulses only on a fresh open on a turn, and never with reduced motion", () => {
    expect(shouldPulse(3, undefined, false)).toBe(true);
    expect(shouldPulse(3, null, false)).toBe(true);
    expect(shouldPulse(4, 3, false)).toBe(true);
    expect(shouldPulse(3, 3, false)).toBe(false); // same open re-rendering: once
    expect(shouldPulse(null, 3, false)).toBe(false); // the History button opens on the latest: no pulse
    expect(shouldPulse(3, undefined, true)).toBe(false);
  });

  it("marks only the changed frames and clears the mark when its animation ends", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div class="ed-fr" data-frame="a"></div><div class="ed-fr" data-frame="b"></div>`;
    const els = pulseChanged(["b", "zz"], root, (cb) => cb());
    expect(els.map((e) => e.dataset.frame)).toEqual(["b"]);
    const b = root.querySelector<HTMLElement>('[data-frame="b"]')!;
    expect(b.hasAttribute("data-changed-pulse")).toBe(true);
    expect(root.querySelector('[data-frame="a"]')!.hasAttribute("data-changed-pulse")).toBe(false);
    const other = new Event("animationend") as AnimationEvent;
    Object.defineProperty(other, "animationName", { value: "ed-ring-pulse" });
    b.dispatchEvent(other);
    expect(b.hasAttribute("data-changed-pulse")).toBe(true);
    const mine = new Event("animationend") as AnimationEvent;
    Object.defineProperty(mine, "animationName", { value: "ed-changed-pulse" });
    b.dispatchEvent(mine);
    expect(b.hasAttribute("data-changed-pulse")).toBe(false);
  });
});
