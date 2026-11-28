import { describe, expect, it } from "vitest";
import { nudgeOf, nudgeStep } from "./nudge.js";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "t.css" },
  { name: "--space-1", value: "4px", file: "t.css" },
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-3", value: "12px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
];
const key = (k: string, mods: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) => ({
  key: k,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  ...mods,
});

describe("nudgeOf (#305): key → property and direction", () => {
  it("maps bare arrows to the top/left margin, element moving the way the arrow points", () => {
    expect(nudgeOf(key("ArrowUp"))).toEqual({ prop: "margin", side: "top", dir: -1 });
    expect(nudgeOf(key("ArrowDown"))).toEqual({ prop: "margin", side: "top", dir: 1 });
    expect(nudgeOf(key("ArrowLeft"))).toEqual({ prop: "margin", side: "left", dir: -1 });
    expect(nudgeOf(key("ArrowRight"))).toEqual({ prop: "margin", side: "left", dir: 1 });
  });

  it("maps Shift+arrows to height (up/down) and width (left/right)", () => {
    expect(nudgeOf(key("ArrowUp", { shiftKey: true }))).toEqual({ prop: "height", dir: -1 });
    expect(nudgeOf(key("ArrowDown", { shiftKey: true }))).toEqual({ prop: "height", dir: 1 });
    expect(nudgeOf(key("ArrowLeft", { shiftKey: true }))).toEqual({ prop: "width", dir: -1 });
    expect(nudgeOf(key("ArrowRight", { shiftKey: true }))).toEqual({ prop: "width", dir: 1 });
  });

  it("leaves Alt+arrows (walk to parent/child), mod+arrows and other keys alone", () => {
    expect(nudgeOf(key("ArrowUp", { altKey: true }))).toBeNull();
    expect(nudgeOf(key("ArrowDown", { metaKey: true }))).toBeNull();
    expect(nudgeOf(key("ArrowLeft", { ctrlKey: true }))).toBeNull();
    expect(nudgeOf(key("a"))).toBeNull();
    expect(nudgeOf(key("Enter"))).toBeNull();
  });
});

describe("nudgeStep (#305)", () => {
  it("steps one margin side through the spacing tokens, keeping the other sides", () => {
    const r = nudgeStep({ prop: "margin", side: "top", dir: 1 }, "8px", "8px", TOKENS);
    expect(r).toEqual({ ok: true, change: { prop: "margin", value: "var(--space-3) 8px 8px" } });
  });

  it("drops the change when the step lands back on the element's own value", () => {
    const own = "var(--space-1)";
    const up = nudgeStep({ prop: "margin", side: "left", dir: 1 }, own, own, TOKENS);
    expect(up).toEqual({ ok: true, change: { prop: "margin", value: "var(--space-1) var(--space-1) var(--space-1) var(--space-2)" } });
    const back = nudgeStep({ prop: "margin", side: "left", dir: -1 }, "var(--space-1) var(--space-1) var(--space-1) var(--space-2)", own, TOKENS);
    expect(back).toEqual({ ok: true, change: null });
  });

  it("steps width/height through the size tokens, as token changes", () => {
    expect(nudgeStep({ prop: "width", dir: 1 }, "var(--space-2)", "8px", TOKENS)).toEqual({
      ok: true,
      change: { prop: "width", value: "var(--space-3)", token: "--space-3" },
    });
  });

  it("snaps an off-system value to the nearest token in the direction pressed", () => {
    expect(nudgeStep({ prop: "height", dir: 1 }, "10px", "10px", TOKENS)).toEqual({
      ok: true,
      change: { prop: "height", value: "var(--space-3)", token: "--space-3" },
    });
    expect(nudgeStep({ prop: "height", dir: -1 }, "10px", "10px", TOKENS)).toEqual({
      ok: true,
      change: { prop: "height", value: "var(--space-2)", token: "--space-2" },
    });
    const m = nudgeStep({ prop: "margin", side: "top", dir: 1 }, "6px", "6px", TOKENS);
    expect(m).toEqual({ ok: true, change: { prop: "margin", value: "var(--space-2) 6px 6px", offSystem: true } });
  });

  it("stops at both ends of the scale with a note, never falling back to raw pixels", () => {
    const top = nudgeStep({ prop: "width", dir: 1 }, "var(--space-4)", "16px", TOKENS);
    expect(top).toEqual({ ok: false, note: "Width is at the largest size token; nudge stops here." });
    const big = nudgeStep({ prop: "width", dir: 1 }, "120px", "120px", TOKENS);
    expect(big.ok).toBe(false);
    const bottom = nudgeStep({ prop: "margin", side: "top", dir: -1 }, "0px", "0px", TOKENS);
    expect(bottom).toEqual({ ok: false, note: "Top margin is at the smallest spacing token; nudge stops here." });
  });

  it("says so when the project has no spacing tokens", () => {
    const r = nudgeStep({ prop: "height", dir: 1 }, "10px", "10px", [TOKENS[0]!]);
    expect(r).toEqual({ ok: false, note: "No size tokens to nudge height through." });
  });
});
