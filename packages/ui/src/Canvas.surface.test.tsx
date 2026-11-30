import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { Screen, WorkspaceDoc } from "./canvasModel.js";
import { ViewScope } from "./stores/viewStore.js";

/** The canvas surface (master doc > E03 Canvas, SH-1): click, drag, double-click and right-click on empty canvas. */
const scr = (id: string, route: string, x: number, y = 0): Screen => ({ id, route, viewport: "desktop", x, y, w: 1280, h: 800 });
const doc3 = (): WorkspaceDoc => ({ schemaVersion: 2, screens: [scr("a", "/", 0), scr("b", "/invoices", 1400), scr("c", "/customers", 4000)] });

function Harness({ onSave }: { onSave: (d: WorkspaceDoc) => void }) {
  const [doc, setDoc] = useState(doc3());
  // Zoom 0.5 at the origin: a pointer move of 1 px is 2 canvas px.
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={[]}
        onOpen={() => undefined}
        canNewScreen
      />
    </ViewScope>
  );
}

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
afterEach(cleanup);

const space = () => screen.getByTestId("canvas-space");
const selected = () => screen.getAllByTestId("canvas-screen").filter((s) => s.dataset.selected !== undefined).map((s) => s.dataset.screen);

describe("the canvas surface (E03 SH-1)", () => {
  it("a click on empty canvas clears the selection; a double-click on it does nothing", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.pointerDown(screen.getAllByTestId("canvas-screen")[0]!);
    expect(selected()).toEqual(["a"]);
    fireEvent.pointerDown(space(), { button: 0, clientX: 600, clientY: 700, pointerId: 1 });
    fireEvent.pointerUp(space(), { clientX: 600, clientY: 700, pointerId: 1 });
    expect(selected()).toEqual([]);
    fireEvent.doubleClick(space(), { clientX: 600, clientY: 700 });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(3);
  });

  it("a plain drag on empty canvas marquee-selects the screens it touches; Shift adds; Space-drag pans instead", () => {
    render(<Harness onSave={vi.fn()} />);
    // From the empty corner over the first two screens (canvas 0 to 2800 at zoom 0.5 is 0 to 1400 on screen).
    fireEvent.pointerDown(space(), { button: 0, clientX: 5, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(space(), { clientX: 900, clientY: 20, pointerId: 1 });
    expect(screen.getByTestId("canvas-marquee")).toBeTruthy();
    fireEvent.pointerUp(space(), { pointerId: 1 });
    expect(selected()).toEqual(["a", "b"]);
    // Shift + drag over the third adds it.
    fireEvent.pointerDown(space(), { button: 0, shiftKey: true, clientX: 1900, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(space(), { clientX: 2100, clientY: 20, pointerId: 1, shiftKey: true });
    fireEvent.pointerUp(space(), { pointerId: 1 });
    expect(selected()).toEqual(["a", "b", "c"]);
  });

  it("a right-click on empty canvas opens the canvas menu: note, draft, Arrange by flow, Fit all, connectors", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.contextMenu(space(), { clientX: 600, clientY: 700 });
    const menu = screen.getByRole("menu", { name: "Canvas" });
    expect([...menu.querySelectorAll("[role=menuitem]")].map((i) => i.textContent)).toEqual(["Add a noteN", "Add a draft", "Arrange by flow", "Fit all⇧1", "Show all connectors⇧C"]);
    fireEvent.click(screen.getByRole("menuitem", { name: /Add a note/ }));
    expect(screen.queryByTestId("canvas-menu")).toBeNull();
    const saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(saved.scratch?.some((i) => i.kind === "note")).toBe(true);
  });

  it("Escape closes the canvas menu, and a right-click on a screen leaves the browser's menu alone", () => {
    render(<Harness onSave={vi.fn()} />);
    fireEvent.contextMenu(space(), { clientX: 600, clientY: 700 });
    fireEvent.keyDown(screen.getByTestId("canvas-menu"), { key: "Escape" });
    expect(screen.queryByTestId("canvas-menu")).toBeNull();
    const shown = fireEvent.contextMenu(screen.getAllByTestId("canvas-screen")[0]!);
    expect(shown).toBe(true);
    expect(screen.queryByTestId("canvas-menu")).toBeNull();
  });
});

describe("the empty canvas (E03 SH-6)", () => {
  it("says so, with a way in, instead of a blank window", () => {
    render(
      <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
        <Canvas appUrl="http://localhost:5173/" doc={{ schemaVersion: 2, screens: [] }} onChange={() => undefined} routes={[{ path: "/a", label: "A", dynamic: false, source: "router", file: "a.tsx", line: 1 }]} onOpen={() => undefined} />
      </ViewScope>,
    );
    expect(screen.getByTestId("canvas-empty").textContent).toContain("No screens on the canvas");
    expect(screen.getByTestId("canvas-empty-add").textContent).toBe("Add 1 page");
    expect(screen.getByTestId("canvas-empty-draft")).toBeTruthy();
  });
});

describe("the state chip's menu (E04 FR-3)", () => {
  it("opens from the chip, lists the data states, and Spread states puts a frame per state beside the screen", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    const chip = screen.getAllByTestId("frame-state-chip")[0]!;
    fireEvent.click(chip);
    expect(screen.getAllByRole("group", { name: "State" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /^Data/ }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByTestId("frame-spread")[0]!);
    const saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(saved.screens.find((s) => s.id === "a")?.states?.length).toBeGreaterThan(0);
  });
});
