import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createStore } from "./store.js";
import { createViewStore, useView, useViewApi, VIEW_DEFAULTS, ViewScope } from "./viewStore.js";

describe("createStore", () => {
  it("merges a partial or an updater's result, and tells subscribers the state and the one before", () => {
    const store = createStore<{ a: number; b: string }>(() => ({ a: 1, b: "x" }));
    const seen: [number, number][] = [];
    store.subscribe((s, prev) => seen.push([s.a, prev.a]));
    store.setState({ a: 2 });
    store.setState((s) => ({ a: s.a + 1 }));
    expect(store.getState()).toEqual({ a: 3, b: "x" });
    expect(seen).toEqual([
      [2, 1],
      [3, 2],
    ]);
    expect(store.getInitialState()).toEqual({ a: 1, b: "x" });
  });

  it("an updater that returns the state itself changes nothing and tells no one", () => {
    const store = createStore<{ a: number }>(() => ({ a: 1 }));
    let calls = 0;
    store.subscribe(() => calls++);
    const before = store.getState();
    store.setState((s) => s);
    expect(store.getState()).toBe(before);
    expect(calls).toBe(0);
  });

  it("stops telling a listener once it unsubscribes", () => {
    const store = createStore<{ a: number }>(() => ({ a: 1 }));
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.setState({ a: 2 });
    off();
    store.setState({ a: 3 });
    expect(calls).toBe(1);
  });
});

describe("createViewStore", () => {
  it("starts on the editor's defaults: layers on the left, Design on the right, nothing open", () => {
    const s = createViewStore().getState();
    expect(s.camera).toBeNull();
    expect(s.leftTab).toBe("layers");
    expect(s.rightTab).toBe("inspector");
    expect(s.leftCollapsed).toBe(false);
    expect(s.menu).toBeNull();
    expect(s.hover).toBeNull();
    expect(s.leftWidth).toBe(VIEW_DEFAULTS.leftWidth);
  });

  it("its setters take a value or an updater, like useState's", () => {
    const store = createViewStore();
    store.getState().setRightTab("prompt");
    store.getState().setRightTab((t) => (t === "prompt" ? "history" : t));
    store.getState().setLeftCollapsed((c) => !c);
    expect(store.getState().rightTab).toBe("history");
    expect(store.getState().leftCollapsed).toBe(true);
    store.getState().setCamera({ x: 1, y: 2, zoom: 0.5 });
    store.getState().setCamera((c) => (c ? { ...c, zoom: 1 } : c));
    expect(store.getState().camera).toEqual({ x: 1, y: 2, zoom: 1 });
  });

  it("setting the same value tells no one, as useState bails out", () => {
    const store = createViewStore();
    let calls = 0;
    store.subscribe(() => calls++);
    store.getState().setRightTab("inspector");
    store.getState().setMenu(null);
    store.getState().setHover((h) => h);
    expect(calls).toBe(0);
  });

  it("the palette toggle opens the palette and closes only the palette", () => {
    const store = createViewStore();
    const { setPaletteOpen, setMenu } = store.getState();
    setPaletteOpen((p) => !p);
    expect(store.getState().menu).toBe("palette");
    setPaletteOpen((p) => !p);
    expect(store.getState().menu).toBeNull();
    setMenu("cheatsheet");
    setPaletteOpen(false);
    expect(store.getState().menu).toBe("cheatsheet");
  });

  it("takes initial values", () => {
    expect(createViewStore({ rightTab: "review", camera: { x: 0, y: 0, zoom: 2 } }).getState()).toMatchObject({ rightTab: "review", camera: { zoom: 2 } });
  });
});

describe("ViewScope and useView", () => {
  it("a component renders again only when the slice it reads changes", () => {
    const store = createViewStore();
    const renders = { tab: 0, hover: 0 };
    function Tab() {
      renders.tab++;
      return <p data-testid="tab">{useView((s) => s.rightTab)}</p>;
    }
    function Hover() {
      renders.hover++;
      return <p data-testid="hover">{useView((s) => s.hover) ?? "none"}</p>;
    }
    render(
      <ViewScope store={store}>
        <Tab />
        <Hover />
      </ViewScope>,
    );
    expect(renders).toEqual({ tab: 1, hover: 1 });
    act(() => store.getState().setHover("n1"));
    act(() => store.getState().setHover("n2"));
    expect(screen.getByTestId("hover").textContent).toBe("n2");
    expect(renders).toEqual({ tab: 1, hover: 3 });
    act(() => store.getState().setRightTab("prompt"));
    expect(screen.getByTestId("tab").textContent).toBe("prompt");
    expect(renders).toEqual({ tab: 2, hover: 3 });
  });

  it("each scope has its own store, and the nearest one wins", () => {
    const outer = createViewStore({ rightTab: "review" });
    function Tab({ id }: { id: string }) {
      return <p data-testid={id}>{useView((s) => s.rightTab)}</p>;
    }
    let inner: ReturnType<typeof useViewApi> | null = null;
    function Grab() {
      inner = useViewApi();
      return null;
    }
    render(
      <ViewScope store={outer}>
        <Tab id="outer" />
        <ViewScope>
          <Grab />
          <Tab id="inner" />
        </ViewScope>
      </ViewScope>,
    );
    expect(screen.getByTestId("outer").textContent).toBe("review");
    expect(screen.getByTestId("inner").textContent).toBe("inspector");
    expect(inner).not.toBe(outer);
  });

  it("a scope's own store is made once and kept across renders", () => {
    const stores: unknown[] = [];
    function Grab() {
      stores.push(useViewApi());
      return null;
    }
    const { rerender } = render(
      <ViewScope>
        <Grab />
      </ViewScope>,
    );
    rerender(
      <ViewScope>
        <Grab />
      </ViewScope>,
    );
    expect(stores.length).toBe(2);
    expect(stores[0]).toBe(stores[1]);
  });

  it("useView outside a scope says so", () => {
    function Lost() {
      useView((s) => s.menu);
      return null;
    }
    const err = console.error;
    console.error = () => undefined;
    try {
      expect(() => render(<Lost />)).toThrow(/no <ViewScope>/);
    } finally {
      console.error = err;
    }
  });
});
