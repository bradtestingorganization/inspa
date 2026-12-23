import { describe, expect, it } from "vitest";
import type { FrameMessage } from "./bridge.js";
import { interactMessage } from "./interact.js";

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

describe("a ⌘-click while the page is in use", () => {
  it("selects at its point, ⇧ adds; Ctrl counts as ⌘; a plain click is the page's", () => {
    expect(interactMessage(click({ meta: true }), true)).toEqual({ x: 30, y: 40.5, add: false });
    expect(interactMessage(click({ ctrl: true, shift: true }), true)).toEqual({ x: 30, y: 40.5, add: true });
    expect(interactMessage(click(), true)).toBeNull();
    expect(interactMessage(click({ meta: true }), false)).toBeNull();
  });
});
