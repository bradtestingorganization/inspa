import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import { createViewStore, ViewScope } from "../stores/viewStore.js";
import { useLayers } from "./useLayers.js";

function setup() {
  const store = createViewStore();
  const send = vi.fn<(msg: UiToOverlayMessage) => void>();
  const wrapper = ({ children }: { children: ReactNode }) => <ViewScope store={store}>{children}</ViewScope>;
  const { result, unmount } = renderHook(
    () => useLayers({ send, selection: null, multi: [], showLeft: () => {}, setStructureNote: () => {} }),
    { wrapper },
  );
  const hovers = () => send.mock.calls.map(([m]) => m).filter((m) => m.type === "inspa:hover-node");
  return { store, send, result, unmount, hovers };
}

describe("useLayers hover (#15): the frame's outline is driven from the view store's hover", () => {
  it("a Layers row hover sets the store, and the overlay is told the new id", () => {
    const { store, result, hovers } = setup();
    act(() => result.current.hoverNode("n1"));
    expect(store.getState().hover).toBe("n1");
    act(() => result.current.hoverNode(null));
    expect(store.getState().hover).toBeNull();
    expect(hovers()).toEqual([
      { type: "inspa:hover-node", version: PROTOCOL_VERSION, id: "n1" },
      { type: "inspa:hover-node", version: PROTOCOL_VERSION, id: null },
    ]);
  });

  it("follows the store when anything else sets hover, and sends nothing for an unchanged hover or other state", () => {
    const { store, result, hovers } = setup();
    act(() => store.getState().setHover("n2"));
    act(() => result.current.hoverNode("n2"));
    act(() => store.getState().setRightTab("prompt"));
    expect(hovers()).toEqual([{ type: "inspa:hover-node", version: PROTOCOL_VERSION, id: "n2" }]);
  });

  it("stops telling the overlay once unmounted", () => {
    const { store, unmount, hovers } = setup();
    unmount();
    store.getState().setHover("n3");
    expect(hovers()).toEqual([]);
  });
});
