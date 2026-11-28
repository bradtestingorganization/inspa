import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { CANVAS_TRANSIENT, createViewStore, ViewScope, type ViewStore } from "./stores/viewStore.js";

// The canvas's transient view state (marquee, rename, Link, Present, Report) lives in the view store (#15).

const TWO: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "b", route: "/settings", viewport: "phone", x: 1500, y: 300, w: 390, h: 844 },
  ],
};

function Harness({ store, show = true }: { store: ViewStore; show?: boolean }) {
  const [doc, setDoc] = useState(TWO);
  return (
    <ViewScope store={store}>
      {show && <Canvas appUrl="http://localhost:5173/" doc={doc} onChange={setDoc} routes={[]} onOpen={vi.fn()} mainUrl={null} />}
    </ViewScope>
  );
}

afterEach(cleanup);

// jsdom has no PointerEvent, so Testing Library would fire plain Events without clientX/shiftKey.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "";
  }
}
const hadPointerEvent = "PointerEvent" in window;
beforeAll(() => {
  if (!hadPointerEvent) (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

const selected = () => screen.getAllByTestId("canvas-screen").filter((s) => s.dataset.selected !== undefined).map((s) => s.dataset.screen);

describe("Canvas view state in the view store (#15)", () => {
  it("a Shift+drag marquee is drawn from the store and selects the screens it touches on release", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    render(<Harness store={store} />);
    const space = screen.getByTestId("canvas-space");
    expect(screen.queryByTestId("canvas-marquee")).toBeNull();

    // Zoom 0.5: screen px (700, 450) → (800, 100) is canvas (1400, 900) → (1600, 200), across "b" only.
    fireEvent.pointerDown(space, { button: 0, shiftKey: true, clientX: 700, clientY: 450 });
    fireEvent.pointerMove(space, { clientX: 800, clientY: 100 });
    expect(store.getState().marquee).toEqual({ x: 1400, y: 900, w: 200, h: -700 });
    const box = screen.getByTestId("canvas-marquee");
    expect(box.style.left).toBe("1400px");
    expect(box.style.top).toBe("200px");
    expect(box.style.width).toBe("200px");
    expect(box.style.height).toBe("700px");
    expect(box.style.borderWidth).toBe("2px");

    fireEvent.pointerUp(space, { clientX: 800, clientY: 100 });
    expect(screen.queryByTestId("canvas-marquee")).toBeNull();
    expect(store.getState().marquee).toBeNull();
    expect(selected()).toEqual(["b"]);
  });

  it("renders the Link banner from the store, and Esc clears it there", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    render(<Harness store={store} />);
    expect(screen.queryByTestId("canvas-linking")).toBeNull();
    act(() => store.getState().setLinkFrom("a"));
    expect(screen.getByTestId("canvas-linking")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("canvas-space"), { key: "Escape" });
    expect(store.getState().linkFrom).toBeNull();
    expect(screen.queryByTestId("canvas-linking")).toBeNull();
  });

  it("clears its transient state when the canvas unmounts, as its useState did, and keeps the camera", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    const { rerender } = render(<Harness store={store} />);
    act(() => {
      const s = store.getState();
      s.setLinkFrom("a");
      s.setRenaming("b");
      s.setReportFor("f1");
    });
    rerender(<Harness store={store} show={false} />);
    const s = store.getState();
    for (const key of Object.keys(CANVAS_TRANSIENT) as (keyof typeof CANVAS_TRANSIENT)[]) expect(s[key]).toBeNull();
    expect(s.camera).toEqual({ x: 0, y: 0, zoom: 0.5 });
  });
});
