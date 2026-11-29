import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { boundaryAnnounce, boundaryOf, confine, fileOf, insideChip } from "./boundary-geometry.js";
import { createOverlayStore, type ElementRef } from "./selection.js";
import { boundaryKey } from "./useBoundaryKeys.js";

const table: ElementRef = {
  frameId: "s1",
  src: "src/InvoiceTable.tsx:12:4",
  nth: 0,
  box: { x: 10, y: 20, width: 300, height: 200 },
  name: "InvoiceTable",
  isComponent: true,
};
const cell: ElementRef = {
  frameId: "s1",
  src: "src/InvoiceTable.tsx:30:8",
  nth: 0,
  box: { x: 20, y: 40, width: 50, height: 20 },
  name: "td",
  isComponent: false,
};
const header: ElementRef = { frameId: "s1", src: "src/Page.tsx:5:2", nth: 0, box: { x: 0, y: 0, width: 400, height: 18 }, name: "header", isComponent: false };
const div: ElementRef = { ...header, name: "div" };

const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, ...extra }) as KeyboardEvent;

function setup() {
  const view = createViewStore();
  const overlay = createOverlayStore(view);
  return { view, overlay, boundary: boundaryOf(overlay) };
}

describe("the component boundary (OV-10)", () => {
  it("enters a component instance and leaves it, with the component's file as the scope", () => {
    const { boundary } = setup();
    expect(boundary.getState().enter(table)).toBe(true);
    const inside = boundary.getState().inside!;
    expect(inside.name).toBe("InvoiceTable");
    expect(inside.file).toBe("src/InvoiceTable.tsx");
    expect(insideChip(inside)).toBe("◇ InvoiceTable · inside");
    boundary.getState().leave();
    expect(boundary.getState().inside).toBeNull();
  });

  it("does not enter an element that is not an instance", () => {
    const { boundary } = setup();
    expect(boundary.getState().enter(div)).toBe(false);
    expect(boundary.getState().inside).toBeNull();
  });

  it("confines hover and selection to the instance while inside", () => {
    const { boundary } = setup();
    expect(confine(null, header)).toBe(header);
    boundary.getState().enter(table);
    const inside = boundary.getState().inside;
    expect(confine(inside, cell)).toBe(cell);
    expect(confine(inside, table)).toBe(table);
    expect(confine(inside, header)).toBeNull();
    expect(confine(inside, { ...cell, frameId: "s2" })).toBeNull();
    expect(confine(inside, null)).toBeNull();
  });

  it("↵ on a selected instance enters; ↵ on a plain element is left to ↵-child; Esc leaves only when inside", () => {
    const { overlay, boundary } = setup();
    overlay.getState().select(div);
    expect(boundaryKey(key("Enter"), overlay, boundary, false)).toBeNull();
    expect(boundaryKey(key("Escape"), overlay, boundary, false)).toBeNull();
    overlay.getState().select(table);
    expect(boundaryKey(key("Enter"), overlay, boundary, false)).toBe("enter");
    expect(boundaryKey(key("Enter", { shiftKey: true }), overlay, boundary, false)).toBeNull();
    expect(boundaryKey(key("Enter", { defaultPrevented: true }), overlay, boundary, false)).toBeNull();
    boundary.getState().enter(table);
    // Already inside this one: ↵ goes on to the child.
    expect(boundaryKey(key("Enter"), overlay, boundary, false)).toBeNull();
    expect(boundaryKey(key("Escape"), overlay, boundary, false)).toBe("leave");
  });

  it("has no boundary in Simple: ↵ walks to the child there", () => {
    const { overlay, boundary } = setup();
    overlay.getState().select(table);
    expect(boundaryKey(key("Enter"), overlay, boundary, true)).toBeNull();
  });

  it("leaves when the selection moves to another frame or is cleared, not when it moves inside", () => {
    const { overlay, boundary } = setup();
    overlay.getState().select(table);
    boundary.getState().enter(table);
    overlay.getState().select(cell);
    expect(boundary.getState().inside).not.toBeNull();
    overlay.getState().select({ ...cell, frameId: "s2" });
    expect(boundary.getState().inside).toBeNull();
    overlay.getState().select(table);
    boundary.getState().enter(table);
    overlay.getState().select(null);
    expect(boundary.getState().inside).toBeNull();
  });

  it("is one store per overlay store, and says what changed", () => {
    const { overlay, boundary } = setup();
    expect(boundaryOf(overlay)).toBe(boundary);
    expect(fileOf("a/B.tsx:3")).toBe("a/B.tsx");
    boundary.getState().enter(table);
    const inside = boundary.getState().inside;
    expect(boundaryAnnounce(inside)).toMatch(/^Inside InvoiceTable/);
    expect(boundaryAnnounce(null, inside)).toBe("Left InvoiceTable");
  });
});
