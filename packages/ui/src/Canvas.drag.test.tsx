import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import { shownLayout } from "./CanvasDragged.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { createViewStore, ViewScope, type ViewStore } from "./stores/viewStore.js";

// A move on the canvas is the view store's `drag`, which only `CanvasDragged` reads (#15): dragging draws the moved
// layout without rendering the whole canvas. Canvas calls its `restingBar` once per render, in its own tool bar
// (outside `CanvasDragged`), so counting its calls counts Canvas's renders. (No vi.mock: the ui project shares one
// module registry per worker, `isolate: false`, so a mock would not apply.)
const restingBar = vi.fn(() => null);
const renders = () => restingBar.mock.calls.length;

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "b", route: "/settings", viewport: "phone", x: 1500, y: 300, w: 390, h: 844 },
  ],
  scratch: [{ id: "n1", kind: "note", x: 100, y: 100, w: 320, h: 220, text: "Totals first" }],
  sections: [{ id: "s1", name: "Invoices", x: -100, y: -200, w: 2200, h: 1500, screens: ["a", "b"], scratch: ["n1"] }],
};

function Harness({ store, onSave }: { store: ViewStore; onSave: (d: WorkspaceDoc) => void }) {
  const [doc, setDoc] = useState(DOC);
  return (
    <ViewScope store={store}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={[]}
        onOpen={vi.fn()}
        mainUrl={null}
        restingBar={restingBar}
      />
    </ViewScope>
  );
}

afterEach(cleanup);

// jsdom has no PointerEvent, so Testing Library would fire plain Events without clientX.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}
const hadPointerEvent = "PointerEvent" in window;
beforeAll(() => {
  if (!hadPointerEvent) (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

const space = () => screen.getByTestId("canvas-space");
const screenEl = (id: string) => screen.getAllByTestId("canvas-screen").find((s) => s.dataset.screen === id)!;
const title = (id: string) => screenEl(id).querySelector<HTMLElement>("[data-testid=canvas-screen-title]")!;
const section = () => screen.getByTestId("canvas-section");
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.lastCall![0] as WorkspaceDoc;

describe("a canvas drag in the view store (#15)", () => {
  it("moving a screen draws it (and its Focus button) moved from the store, without rendering the canvas; the drop saves it", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    const onSave = vi.fn();
    render(<Harness store={store} onSave={onSave} />);
    fireEvent.pointerDown(title("b"), { button: 0, clientX: 0, clientY: 0 });
    const floatAt = parseFloat(screen.getByTestId("canvas-focus-float").style.left);
    const before = renders();

    // Zoom 0.5: a 50px pointer move is 100 canvas px.
    fireEvent.pointerMove(space(), { clientX: 50, clientY: 25 });
    expect(store.getState().drag).toEqual({ ids: ["b"], dx: 100, dy: 50 });
    expect(screenEl("b").style.left).toBe("1600px");
    expect(screenEl("a").style.left).toBe("0px");
    expect(parseFloat(screen.getByTestId("canvas-focus-float").style.left)).toBe(floatAt + 50);
    fireEvent.pointerMove(space(), { clientX: 100, clientY: 25 });
    expect(screenEl("b").style.left).toBe("1700px");
    expect(renders()).toBe(before);
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.pointerUp(space());
    expect(store.getState().drag).toBeNull();
    // The drop is a layout change: that one renders the canvas (and shows the counter counts).
    expect(renders()).toBeGreaterThan(before);
    expect(last(onSave).screens.find((s) => s.id === "b")).toMatchObject({ x: 1700, y: 350 });
    expect(screenEl("b").style.left).toBe("1700px");
  });

  it("moving a section by its name tag moves what it holds, notes included, without rendering the canvas", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    const onSave = vi.fn();
    render(<Harness store={store} onSave={onSave} />);
    fireEvent.pointerDown(within(section()).getByTestId("canvas-section-label"), { button: 0, clientX: 10, clientY: 10 });
    const before = renders();
    fireEvent.pointerMove(space(), { clientX: 60, clientY: 110 });
    expect(store.getState().drag).toEqual({ ids: ["a", "b"], section: "s1", dx: 100, dy: 200 });
    expect(section().style.left).toBe("0px");
    expect(screen.getByTestId("scratch-note").style.left).toBe("200px");
    expect(screenEl("a").style.left).toBe("100px");
    expect(renders()).toBe(before);

    fireEvent.pointerUp(space());
    expect(store.getState().drag).toBeNull();
    expect(last(onSave).scratch![0]).toMatchObject({ x: 200, y: 300 });
  });

  it("a click on a title bar (no move) saves nothing", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    const onSave = vi.fn();
    render(<Harness store={store} onSave={onSave} />);
    fireEvent.pointerDown(title("a"), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(space());
    expect(onSave).not.toHaveBeenCalled();
    expect(store.getState().drag).toBeNull();
  });
});

describe("shownLayout", () => {
  it("is the doc itself with nothing moving, and the drop's own model function otherwise", () => {
    expect(shownLayout(DOC, null, null)).toBe(DOC);
    expect(shownLayout(DOC, { ids: ["a"], dx: 10, dy: 20 }, null).screens[0]).toMatchObject({ x: 10, y: 20 });
    expect(shownLayout(DOC, { ids: [], scratch: ["n1"], dx: 5, dy: 0 }, null).scratch![0]).toMatchObject({ x: 105, y: 100 });
    const moved = shownLayout(DOC, { ids: ["a", "b"], section: "s1", dx: 100, dy: 0 }, null);
    expect(moved.sections![0]).toMatchObject({ x: 0 });
    expect(moved.screens.map((s) => s.x)).toEqual([100, 1600]);
    // A resize wins over a drag (one gesture at a time).
    expect(shownLayout(DOC, { ids: ["a"], dx: 10, dy: 0 }, { id: "s1", box: { x: -100, y: -200, w: 3000, h: 1500 } }).sections![0]).toMatchObject({ w: 3000 });
  });
});
