/**
 * Crit deck entry points on the canvas (P1-6): a screen's ⋯ menu (the whole selection when the screen is in it) and
 * ⌘K "Make a crit deck from N screens"; with nothing selected, ⌘K offers each flow, its screens in flow order.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { ViewScope } from "./stores/viewStore.js";

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Dashboard" },
    { id: "b", route: "/invoices", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800, label: "Invoices" },
    { id: "c", route: "/settings", viewport: "desktop", x: 2800, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Billing", screens: ["c", "a"] }],
};

function renderCanvas(onCritDeck?: (ids: string[], title?: string) => void) {
  return render(
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.3 } }}>
      <Canvas appUrl="http://localhost:5173/" doc={DOC} onChange={() => {}} routes={[]} onOpen={() => {}} {...(onCritDeck ? { onCritDeck } : {})} />
    </ViewScope>,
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

const screenEl = (id: string) => document.querySelector(`[data-testid="canvas-screen"][data-screen="${id}"]`) as HTMLElement;
const palette = () => within(screen.getByTestId("command-palette"));
const openPalette = () => fireEvent.keyDown(window, { key: "k", metaKey: true });

describe("Crit deck on the canvas (P1-6)", () => {
  it("⋯ › Crit deck on a screen in a selection of three makes the deck of all three, in canvas order", () => {
    const onCritDeck = vi.fn();
    renderCanvas(onCritDeck);
    fireEvent.pointerDown(screenEl("c"));
    fireEvent.pointerDown(screenEl("a"), { shiftKey: true });
    fireEvent.pointerDown(screenEl("b"), { shiftKey: true });
    const item = within(screenEl("b")).getByTestId("canvas-crit-deck");
    expect(item.getAttribute("aria-label")).toBe("Crit deck of the selected screens");
    fireEvent.click(item);
    expect(onCritDeck).toHaveBeenCalledWith(["a", "b", "c"], undefined);
  });

  it("⋯ › Crit deck on a screen outside the selection makes the deck of that screen", () => {
    const onCritDeck = vi.fn();
    renderCanvas(onCritDeck);
    fireEvent.pointerDown(screenEl("a"));
    fireEvent.pointerDown(screenEl("b"), { shiftKey: true });
    fireEvent.click(within(screenEl("c")).getByTestId("canvas-crit-deck"));
    expect(onCritDeck).toHaveBeenCalledWith(["c"], undefined);
  });

  it("⌘K offers it for the selection, and with nothing selected for each flow in flow order", () => {
    const onCritDeck = vi.fn();
    renderCanvas(onCritDeck);
    openPalette();
    expect(palette().queryByText(/^Make a crit deck from \d/)).toBeNull();
    fireEvent.click(palette().getByText("Make a crit deck from Billing"));
    expect(onCritDeck).toHaveBeenLastCalledWith(["c", "a"], "Billing");
    expect(screen.queryByTestId("command-palette")).toBeNull();

    fireEvent.pointerDown(screenEl("b"));
    fireEvent.pointerDown(screenEl("a"), { shiftKey: true });
    openPalette();
    expect(palette().queryByText("Make a crit deck from Billing")).toBeNull();
    fireEvent.click(palette().getByText("Make a crit deck from 2 screens"));
    expect(onCritDeck).toHaveBeenLastCalledWith(["a", "b"], undefined);
  });

  it("⌘K does not open the palette over an open sheet (E12 SF-1: one at a time), and still closes the palette", () => {
    renderCanvas(vi.fn());
    const sheet = document.createElement("section");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("data-testid", "crit-deck");
    document.body.appendChild(sheet);
    try {
      openPalette();
      expect(screen.queryByTestId("command-palette")).toBeNull();
    } finally {
      sheet.remove();
    }
    openPalette();
    expect(screen.getByTestId("command-palette")).toBeTruthy();
    openPalette();
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });

  it("Enter on the focused ⋯ › Crit deck item is the item's (it runs), not the canvas's open-the-screen", () => {
    const onOpen = vi.fn();
    render(
      <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.3 } }}>
        <Canvas appUrl="http://localhost:5173/" doc={DOC} onChange={() => {}} routes={[]} onOpen={onOpen} onCritDeck={vi.fn()} />
      </ViewScope>,
    );
    fireEvent.pointerDown(screenEl("b"));
    const item = within(screenEl("b")).getByTestId("canvas-crit-deck");
    item.focus();
    // Not prevented: the browser's own Enter-to-click on the button goes ahead.
    expect(fireEvent.keyDown(item, { key: "Enter" })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
    // On the canvas itself, Enter still opens the selected screen.
    fireEvent.keyDown(screen.getByTestId("canvas-space"), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
  });

  it("is not there when the canvas is given no crit deck", () => {
    renderCanvas();
    expect(within(screenEl("a")).queryByTestId("canvas-crit-deck")).toBeNull();
    openPalette();
    expect(palette().queryByText(/crit deck/i)).toBeNull();
  });
});
