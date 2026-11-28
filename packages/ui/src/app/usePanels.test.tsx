import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createViewStore, ViewScope } from "../stores/viewStore.js";
import { usePanels } from "./usePanels.js";

describe("usePanels", () => {
  it("subscribes to nothing: a tab change, a resize or a collapse does not render its caller (App) again", () => {
    const store = createViewStore();
    let renders = 0;
    function Caller() {
      usePanels();
      renders++;
      return null;
    }
    render(
      <ViewScope store={store}>
        <Caller />
      </ViewScope>,
    );
    expect(renders).toBe(1);
    act(() => {
      const s = store.getState();
      s.setLeftTab("components");
      s.setRightTab("history");
      s.setLeftWidth(300);
      s.setRightWidth(320);
      s.setLeftCollapsed(true);
      s.setRightCollapsed(true);
    });
    expect(store.getState()).toMatchObject({ leftTab: "components", rightTab: "history", leftCollapsed: true, rightCollapsed: true });
    expect(renders).toBe(1);
  });

  it("showLeft / showRight and the palette's tab commands open the tab and uncollapse its panel", () => {
    const store = createViewStore({ leftCollapsed: true, rightCollapsed: true });
    let panels: ReturnType<typeof usePanels> | null = null;
    function Caller() {
      panels = usePanels();
      return null;
    }
    render(
      <ViewScope store={store}>
        <Caller />
      </ViewScope>,
    );
    act(() => panels!.showRight("review"));
    expect(store.getState()).toMatchObject({ rightTab: "review", rightCollapsed: false, leftCollapsed: true });
    act(() => panels!.commands.leftTabs.find((t) => t.id === "components")!.show());
    expect(store.getState()).toMatchObject({ leftTab: "components", leftCollapsed: false });
  });
});
