import { describe, expect, it } from "vitest";
import type { FrameMessage } from "./bridge.js";
import { interactMessage } from "./interact.js";

const key = (k: string, mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean; up: boolean }> = {}): FrameMessage => ({
  type: "inspa:key",
  version: 1,
  key: k,
  meta: false,
  ctrl: false,
  shift: false,
  alt: false,
  ...mods,
});
const click = (mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean }> = {}): FrameMessage => ({
  type: "inspa:click",
  version: 1,
  x: 30,
  y: 40.5,
  meta: false,
  ctrl: false,
  shift: false,
  src: "src/ui/StatusPill.tsx:4:10",
  label: "<StatusPill>",
  ...mods,
});

describe("interactMessage (OV-14: V and ⌘-click while the app's frame has the keyboard)", () => {
  it("a forwarded bare V goes back to Select", () => {
    expect(interactMessage(key("v"), true)).toEqual({ interact: false });
    expect(interactMessage(key("V"), true)).toEqual({ interact: false });
  });
  it("V with a modifier, its release, or another key does nothing", () => {
    expect(interactMessage(key("v", { meta: true }), true)).toBeNull();
    expect(interactMessage(key("v", { shift: true }), true)).toBeNull();
    expect(interactMessage(key("v", { up: true }), true)).toBeNull();
    expect(interactMessage(key("i"), true)).toBeNull();
  });
  it("a ⌘-click selects at its point, ⇧ adds; Ctrl counts as ⌘", () => {
    expect(interactMessage(click({ meta: true }), true)).toEqual({ select: { x: 30, y: 40.5, add: false } });
    expect(interactMessage(click({ ctrl: true, shift: true }), true)).toEqual({ select: { x: 30, y: 40.5, add: true } });
    expect(interactMessage(click(), true)).toBeNull();
  });
  it("outside Interact nothing happens", () => {
    expect(interactMessage(key("v"), false)).toBeNull();
    expect(interactMessage(click({ meta: true }), false)).toBeNull();
  });
});
