import { afterEach, describe, expect, it, vi } from "vitest";
import { createViewStore } from "../view.js";
import { createOverlayStore, type ElementRef } from "./selection.js";
import { EDITING_TEXT_CHIP, FINDING_TEXT_CHIP, PENDING_SHOW_MS, textEditingOf } from "./text-editing.js";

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

describe("the text lookup before typing (#1622)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows only once the lookup has run past 300 ms, then begin ends it", () => {
    vi.useFakeTimers();
    const { text } = setup();
    text.getState().wait("s1", title.src);
    expect(text.getState().pending).toEqual({ frameId: "s1", src: title.src, shows: false });
    vi.advanceTimersByTime(PENDING_SHOW_MS - 1);
    expect(text.getState().pending?.shows).toBe(false);
    vi.advanceTimersByTime(1);
    expect(text.getState().pending?.shows).toBe(true);
    text.getState().begin("s1", title.src);
    expect(text.getState().pending).toBeNull();
    expect(text.getState().editing).toEqual({ frameId: "s1", src: title.src });
  });

  it("a quick lookup never shows: begin before 300 ms leaves nothing to show later", () => {
    vi.useFakeTimers();
    const { text } = setup();
    const seen: boolean[] = [];
    text.subscribe((s) => seen.push(s.pending?.shows === true));
    text.getState().wait("s1", title.src);
    vi.advanceTimersByTime(120);
    text.getState().begin("s1", title.src);
    vi.advanceTimersByTime(PENDING_SHOW_MS * 4);
    expect(seen).not.toContain(true);
    expect(text.getState().pending).toBeNull();
  });

  it("a refusal or a failed read settles it, only for the same element", () => {
    vi.useFakeTimers();
    const { text } = setup();
    text.getState().wait("s1", title.src);
    vi.advanceTimersByTime(PENDING_SHOW_MS);
    text.getState().settle("s1", cell.src);
    text.getState().settle("s2", title.src);
    expect(text.getState().pending?.shows).toBe(true);
    text.getState().settle("s1", title.src);
    expect(text.getState().pending).toBeNull();
    expect(text.getState().editing).toBeNull();
    // Settled before it showed: the timer can't bring it back.
    text.getState().wait("s1", title.src);
    text.getState().settle("s1", title.src);
    vi.advanceTimersByTime(PENDING_SHOW_MS * 2);
    expect(text.getState().pending).toBeNull();
  });

  it("clears when the selection moves to another element, not when it is reselected", () => {
    vi.useFakeTimers();
    const { overlay, text } = setup();
    text.getState().wait("s1", title.src);
    overlay.getState().select({ ...title });
    expect(text.getState().pending).not.toBeNull();
    overlay.getState().select(cell);
    expect(text.getState().pending).toBeNull();
    vi.advanceTimersByTime(PENDING_SHOW_MS * 2);
    expect(text.getState().pending).toBeNull();
  });

  it("a second lookup replaces the first, and its own 300 ms starts over", () => {
    vi.useFakeTimers();
    const { overlay, text } = setup();
    text.getState().wait("s1", title.src);
    vi.advanceTimersByTime(200);
    overlay.getState().select(cell);
    text.getState().wait("s1", cell.src);
    vi.advanceTimersByTime(200);
    expect(text.getState().pending).toEqual({ frameId: "s1", src: cell.src, shows: false });
    vi.advanceTimersByTime(100);
    expect(text.getState().pending?.shows).toBe(true);
  });

  it("the chip says it is finding the text", () => {
    expect(FINDING_TEXT_CHIP).toBe("Finding the text…");
    expect(PENDING_SHOW_MS).toBe(300);
  });
});
