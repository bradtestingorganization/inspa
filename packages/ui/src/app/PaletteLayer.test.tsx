import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Command } from "../commands.js";
import { createViewStore, ViewScope } from "../stores/viewStore.js";
import { PaletteLayer } from "./PaletteLayer.js";

// The registry is checked in palette/index.test.ts; here it only counts how often the commands are built.
const built = { n: 0 };
const commands = (): Command[] => {
  built.n++;
  return [{ id: "say-hi", title: "Say hi", group: "Help", run: () => {} }];
};

afterEach(() => {
  cleanup();
  built.n = 0;
});

function setup() {
  const store = createViewStore();
  const onClosed = vi.fn();
  const tree = () => (
    <ViewScope store={store}>
      <PaletteLayer commands={commands} onClosed={onClosed} />
    </ViewScope>
  );
  const { rerender } = render(tree());
  return { store, onClosed, rerender: () => rerender(tree()) };
}

describe("PaletteLayer (#15)", () => {
  it("shows nothing and builds no commands while the palette is closed", () => {
    const { store, rerender } = setup();
    rerender();
    act(() => store.getState().setMenu("cheatsheet"));
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(built.n).toBe(0);
  });

  it("opens with the view store's menu and lists the commands built for it", () => {
    const { store } = setup();
    act(() => store.getState().setMenu("palette"));
    expect(screen.getByTestId("command-palette")).toBeTruthy();
    expect(screen.getByText("Say hi")).toBeTruthy();
    expect(built.n).toBeGreaterThan(0);
  });

  it("Esc closes the menu, then tells the editor", () => {
    const { store, onClosed } = setup();
    act(() => store.getState().setMenu("palette"));
    let menuAtClose: unknown = "unset";
    onClosed.mockImplementation(() => (menuAtClose = store.getState().menu));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(menuAtClose).toBeNull();
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });
});
