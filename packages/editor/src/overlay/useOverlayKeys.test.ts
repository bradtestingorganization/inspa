// @vitest-environment jsdom
import type { MarkBox } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { buildTree } from "./hit.js";
import type { ElementRef } from "./selection.js";
import { canvasHasKeys, indexOf, overlayKey, walkTo } from "./useOverlayKeys.js";

const box = (src: string, x: number, y: number, width: number, height: number, tag = "div"): MarkBox => ({ src, tag, x, y, width, height });
// A row (td) holding two pills written at one place, and a second cell.
const tree = buildTree([
  box("a:1", 0, 0, 400, 100, "tr"),
  box("a:2", 0, 0, 200, 100, "td"),
  box("p:1", 10, 10, 50, 20, "span"),
  box("p:1", 70, 10, 50, 20, "span"),
  box("a:3", 200, 0, 200, 100, "td"),
]);
const sel = (src: string, nth = 0): ElementRef => ({ frameId: "f", src, nth, box: { x: 0, y: 0, width: 1, height: 1 }, name: "x", isComponent: false });

function key(k: string, opts: Partial<KeyboardEvent> & { code?: string } = {}) {
  return {
    key: k,
    code: opts.code ?? "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    repeat: false,
    target: document.body,
    ...opts,
  } as Parameters<typeof overlayKey>[0];
}

describe("overlayKey", () => {
  const one = { selection: [sel("a:2")], interact: false };
  it("walks: ↵ child, ⇧↵ parent, Tab and ⇧Tab siblings", () => {
    expect(overlayKey(key("Enter"), one)).toEqual({ walk: "child" });
    expect(overlayKey(key("Enter", { shiftKey: true }), one)).toEqual({ walk: "parent" });
    expect(overlayKey(key("Tab"), one)).toEqual({ walk: "next" });
    expect(overlayKey(key("Tab", { shiftKey: true }), one)).toEqual({ walk: "prev" });
  });
  it("leaves Tab and ↵ alone with nothing selected (no keyboard trap), and ⌘⇧↵ to Send to dev", () => {
    expect(overlayKey(key("Tab"), { selection: [], interact: false })).toBeNull();
    expect(overlayKey(key("Enter"), { selection: [], interact: false })).toBeNull();
    expect(overlayKey(key("Enter", { metaKey: true, shiftKey: true }), one)).toBeNull();
  });
  it("⌘⇧A (Ctrl on Windows and Linux) selects all like this", () => {
    expect(overlayKey(key("A", { code: "KeyA", metaKey: true, shiftKey: true }), one)).toEqual({ matching: true });
    expect(overlayKey(key("A", { code: "KeyA", ctrlKey: true, shiftKey: true }), one)).toEqual({ matching: true });
  });
  it("I toggles Interact, V goes back, and nothing walks in Interact", () => {
    expect(overlayKey(key("i", { code: "KeyI" }), one)).toEqual({ interact: true });
    const on = { ...one, interact: true };
    expect(overlayKey(key("i", { code: "KeyI" }), on)).toEqual({ interact: false });
    expect(overlayKey(key("v", { code: "KeyV" }), on)).toEqual({ interact: false });
    expect(overlayKey(key("v", { code: "KeyV" }), one)).toBeNull();
    expect(overlayKey(key("Enter"), on)).toBeNull();
    expect(overlayKey(key("Tab"), on)).toBeNull();
  });
  it("honours defaultPrevented (OV-10's ↵ on an instance), text fields and focused chrome", () => {
    expect(overlayKey(key("Enter", { defaultPrevented: true }), one)).toBeNull();
    const input = document.createElement("input");
    document.body.append(input);
    expect(overlayKey(key("i", { code: "KeyI", target: input }), one)).toBeNull();
    const button = document.createElement("button");
    document.body.append(button);
    expect(overlayKey(key("Enter", { target: button }), one)).toBeNull();
    input.remove();
    button.remove();
  });
});

describe("canvasHasKeys", () => {
  it("is the page body and the canvas, not an island", () => {
    const canvas = document.createElement("div");
    canvas.className = "ed-canvas";
    const inner = document.createElement("div");
    canvas.append(inner);
    const isl = document.createElement("div");
    isl.className = "ed-isl";
    document.body.append(canvas, isl);
    expect(canvasHasKeys(document.body)).toBe(true);
    expect(canvasHasKeys(inner)).toBe(true);
    expect(canvasHasKeys(isl)).toBe(false);
    // #1333: the selection bar sits in the canvas, but its controls (spans among them) keep their keys.
    const sbar = document.createElement("div");
    sbar.className = "ed-sbar";
    const props = document.createElement("span");
    props.tabIndex = -1;
    sbar.append(props);
    canvas.append(sbar);
    expect(canvasHasKeys(props)).toBe(false);
    canvas.remove();
    isl.remove();
  });
});

describe("tree walks", () => {
  it("finds the selection by source and nth, and walks child, parent, siblings", () => {
    expect(indexOf(tree, sel("p:1", 1))).toBe(3);
    expect(indexOf(tree, sel("p:1", 2))).toBeNull();
    expect(walkTo(tree, 1, "child")).toBe(2);
    expect(walkTo(tree, 2, "parent")).toBe(1);
    expect(walkTo(tree, 2, "next")).toBe(3);
    expect(walkTo(tree, 2, "prev")).toBe(3);
    expect(walkTo(tree, 1, "next")).toBe(4);
    expect(walkTo(tree, 0, "parent")).toBeNull();
    expect(walkTo(tree, 2, "child")).toBeNull();
  });
});
