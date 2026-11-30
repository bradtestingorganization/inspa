import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { createOverlayStore, type ElementRef } from "./selection.js";
import { EDITING_TEXT_CHIP, textEditingOf } from "./text-editing.js";

const title: ElementRef = { frameId: "s1", src: "src/Page.tsx:5:2", nth: 0, box: { x: 0, y: 0, width: 200, height: 24 }, name: "h1", isComponent: false };
const cell: ElementRef = {
  frameId: "s1",
  src: "src/InvoiceTable.tsx:30:8",
  nth: 0,
  box: { x: 0, y: 40, width: 50, height: 20 },
  name: "td",
  isComponent: false,
};

function setup() {
  const overlay = createOverlayStore(createViewStore());
  overlay.getState().select(title);
  return { overlay, text: textEditingOf(overlay) };
}

describe("text editing state (OV-9)", () => {
  it("begins on the element and ends on its commit", () => {
    const { text } = setup();
    expect(text.getState().editing).toBeNull();
    text.getState().begin("s1", title.src);
    expect(text.getState().editing).toEqual({ frameId: "s1", src: title.src });
    text.getState().end("s1", title.src);
    expect(text.getState().editing).toBeNull();
  });

  it("ends on cancel or revert of the same element only", () => {
    const { text } = setup();
    text.getState().begin("s1", title.src);
    // Another frame's or another element's message is not this edit's end.
    text.getState().end("s2", title.src);
    text.getState().end("s1", cell.src);
    expect(text.getState().editing).not.toBeNull();
    text.getState().end("s1", title.src);
    expect(text.getState().editing).toBeNull();
  });

  it("clears when the selection moves to another element or is cleared", () => {
    const { overlay, text } = setup();
    text.getState().begin("s1", title.src);
    overlay.getState().select(cell);
    expect(text.getState().editing).toBeNull();
    overlay.getState().select(title);
    text.getState().begin("s1", title.src);
    overlay.getState().select(null);
    expect(text.getState().editing).toBeNull();
  });

  it("is one store per overlay store, and the chip doesn't promise Esc keeps", () => {
    const { overlay, text } = setup();
    expect(textEditingOf(overlay)).toBe(text);
    expect(EDITING_TEXT_CHIP).toMatch(/^Editing text/);
    expect(EDITING_TEXT_CHIP).not.toContain("Esc");
  });
});
