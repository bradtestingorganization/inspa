import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createViewStore, useView, useViewApi, VIEW_DEFAULTS, ViewScope, type ViewStore } from "./viewStore.js";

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

  it("a scope's own store starts from `init`, read once", () => {
    const stores: ViewStore[] = [];
    function Grab() {
      stores.push(useViewApi());
      return null;
    }
    const { rerender } = render(
      <ViewScope init={{ camera: { x: 1, y: 2, zoom: 0.5 }, rightTab: "review" }}>
        <Grab />
      </ViewScope>,
    );
    expect(stores[0]!.getState().camera).toEqual({ x: 1, y: 2, zoom: 0.5 });
    expect(stores[0]!.getState().rightTab).toBe("review");
    rerender(
      <ViewScope init={{ camera: null }}>
        <Grab />
      </ViewScope>,
    );
    expect(stores[1]).toBe(stores[0]);
    expect(stores[1]!.getState().camera).toEqual({ x: 1, y: 2, zoom: 0.5 });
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
