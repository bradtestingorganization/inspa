// The view state behind connector hover, live re-route, selection and Hide (master doc › E05 Flow, FR-12, Select,
// Delete; #742).
import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { layoutConnectors, strengthOf } from "./connectors.js";

const frames = [
  { id: "a", x: 0, y: 0, w: 400, h: 300 },
  { id: "b", x: 560, y: 0, w: 400, h: 300 },
  { id: "c", x: 1120, y: 0, w: 400, h: 300 },
];

describe("connector view state", () => {
  it("a found link keeps its file and line for the popover's From and Go to source; a seen one has none", () => {
    const [found, seen] = layoutConnectors(frames, [
      { from: "a", to: "b", kind: "link", text: "Globex row", source: { file: "src/InvoiceTable.tsx", line: 31 } },
      { from: "b", to: "c", kind: "seen", text: "Back" },
    ]);
    expect(found?.source).toEqual({ file: "src/InvoiceTable.tsx", line: 31 });
    expect(seen?.source).toBeNull();
  });

  it("a hovered frame's connectors are at full strength, the rest at 35%", () => {
    const view = createViewStore();
    view.getState().setHoveredFrame("a");
    const ctx = { selectedFrame: view.getState().selected, hoveredFrame: view.getState().hoveredFrame };
    expect(strengthOf({ kind: "link", from: "a", to: "b" }, ctx)).toBe(1);
    expect(strengthOf({ kind: "link", from: "b", to: "c" }, ctx)).toBe(0.35);
    view.getState().setHoveredFrame(null);
    expect(view.getState().hoveredFrame).toBeNull();
  });

  it("selecting a connector clears the frame selection, and selecting a frame clears the connector", () => {
    const view = createViewStore();
    view.getState().select("a");
    view.getState().selectConnector("a>b");
    expect(view.getState()).toMatchObject({ selectedConnector: "a>b", selected: null, selection: [] });
    view.getState().select("b");
    expect(view.getState()).toMatchObject({ selectedConnector: null, selected: "b" });
    view.getState().selectConnector("a>b");
    view.getState().select(null);
    expect(view.getState().selectedConnector).toBeNull();
    // A marquee is a selection too, even one that catches nothing.
    view.getState().selectConnector("a>b");
    view.getState().selectMany([]);
    expect(view.getState().selectedConnector).toBeNull();
    view.getState().selectConnector("a>b");
    view.getState().selectMany(["a", "b"]);
    expect(view.getState()).toMatchObject({ selectedConnector: null, selection: ["a", "b"] });
  });

  it("Hide takes a connector off the canvas and out of the selection; Show hidden connectors brings all back", () => {
    const view = createViewStore();
    view.getState().selectConnector("a>b");
    view.getState().hideConnector("a>b");
    view.getState().hideConnector("a>b");
    view.getState().hideConnector("b>c");
    expect(view.getState().hiddenConnectors).toEqual(["a>b", "b>c"]);
    expect(view.getState().selectedConnector).toBeNull();
    view.getState().showHiddenConnectors();
    expect(view.getState().hiddenConnectors).toEqual([]);
  });

  it("a dragged frame's place re-routes its connectors before the document has the move", () => {
    const view = createViewStore();
    const arrows = [{ from: "a", to: "b" }];
    const before = layoutConnectors(frames, arrows)[0]!.d;
    view.getState().setDragging({ id: "b", x: 560, y: 400 });
    const d = view.getState().dragging!;
    const placed = frames.map((f) => (f.id === d.id ? { ...f, x: d.x, y: d.y } : f));
    expect(layoutConnectors(placed, arrows)[0]!.d).not.toBe(before);
    const state = view.getState();
    view.getState().setDragging(null);
    view.getState().setDragging(null);
    expect(view.getState().dragging).toBeNull();
    expect(state.dragging).not.toBeNull();
  });
});
