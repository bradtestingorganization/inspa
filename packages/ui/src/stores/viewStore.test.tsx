import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { createViewStore, useView, useViewApi, useViewEffect, VIEW_DEFAULTS, ViewScope, ViewSlice, type ViewStore } from "./viewStore.js";

describe("createViewStore", () => {
  it("starts on the editor's defaults: layers on the left, Design on the right, nothing open", () => {
    const s = createViewStore().getState();
    expect(s.camera).toBeNull();
    expect(s.leftTab).toBe("layers");
    expect(s.rightTab).toBe("inspector");
    expect(s.leftCollapsed).toBe(false);
    expect(s.menu).toBeNull();
    expect(s.hover).toBeNull();
    // The canvas's transient state (#15): no marquee, rename, Link, Present or Report.
    expect([s.marquee, s.renaming, s.linkFrom, s.presenting, s.reportFor]).toEqual([null, null, null, null, null]);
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

  it("holds the editor's stop question, tour demo and auto-fit zoom (#15): asked no, closed, fitting", () => {
    const store = createViewStore();
    expect(store.getState()).toMatchObject({ stopAsk: false, tourDemo: false, zoomAuto: true });
    store.getState().setStopAsk(true);
    store.getState().setTourDemo((o) => !o);
    store.getState().setZoomAuto(false);
    expect(store.getState()).toMatchObject({ stopAsk: true, tourDemo: true, zoomAuto: false });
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

describe("ViewSlice", () => {
  it("renders its children with the slice; only it renders again, not the component that built it", () => {
    const store = createViewStore();
    let outer = 0;
    function Editor() {
      outer++;
      return <ViewSlice select={(s) => s.activityOpen}>{(open) => <p data-testid="pane">{open ? "open" : "closed"}</p>}</ViewSlice>;
    }
    render(
      <ViewScope store={store}>
        <Editor />
      </ViewScope>,
    );
    expect(screen.getByTestId("pane").textContent).toBe("closed");
    act(() => store.getState().setActivityOpen(true));
    expect(screen.getByTestId("pane").textContent).toBe("open");
    act(() => store.getState().setMenu("palette"));
    expect(outer).toBe(1);
  });
});

describe("useViewEffect", () => {
  it("runs while the condition holds and cleans up when it stops, without rendering the caller", () => {
    const store = createViewStore();
    const log: string[] = [];
    let renders = 0;
    function Loader() {
      renders++;
      useViewEffect(
        (s) => s.menu === "palette",
        () => {
          log.push("run");
          return () => log.push("cleanup");
        },
        [],
      );
      return null;
    }
    const { unmount } = render(
      <ViewScope store={store}>
        <Loader />
      </ViewScope>,
    );
    expect(log).toEqual([]);
    act(() => store.getState().setMenu("palette"));
    act(() => store.getState().setHover("n1"));
    expect(log).toEqual(["run"]);
    act(() => store.getState().setMenu("cheatsheet"));
    expect(log).toEqual(["run", "cleanup"]);
    act(() => store.getState().setMenu("palette"));
    unmount();
    expect(log).toEqual(["run", "cleanup", "run", "cleanup"]);
    expect(renders).toBe(1);
  });

  it("starts at once when the condition already holds, and again with fresh values when deps change", () => {
    const store = createViewStore({ menu: "palette" });
    const log: string[] = [];
    let bump: () => void = () => {};
    function Loader() {
      const [n, setN] = useState(0);
      bump = () => setN((x) => x + 1);
      useViewEffect(
        (s) => s.menu === "palette" && n < 2,
        () => {
          log.push(`run ${n}`);
          return () => log.push(`cleanup ${n}`);
        },
        [n],
      );
      return null;
    }
    render(
      <ViewScope store={store}>
        <Loader />
      </ViewScope>,
    );
    expect(log).toEqual(["run 0"]);
    act(() => bump());
    expect(log).toEqual(["run 0", "cleanup 0", "run 1"]);
    act(() => bump());
    expect(log).toEqual(["run 0", "cleanup 0", "run 1", "cleanup 1"]);
  });
});
