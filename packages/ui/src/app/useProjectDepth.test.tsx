import { render, renderHook, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { InspaApi } from "../api.js";
import type { CatalogComponent } from "../components.js";
import { Activity } from "../Activity.js";
import { createDepthStore, depthStore } from "../modes/index.js";
import { useProjectDepth } from "./useProjectDepth.js";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const api = (components: CatalogComponent[] | null) =>
  (components ? { getComponents: async () => components } : {}) as unknown as Pick<InspaApi, "getComponents">;

describe("useProjectDepth (#53)", () => {
  it("opens a repo with a component library in Pro", async () => {
    const store = createDepthStore(memory());
    store.setProjectDefault("simple");
    renderHook(() => useProjectDepth(api([{ name: "StatCard" } as CatalogComponent]), store));
    await waitFor(() => expect(store.get()).toBe("pro"));
  });

  it("opens a project with no components (HTML/CSS, new) in Simple; a client without a catalog stays Pro", async () => {
    const empty = createDepthStore(memory());
    renderHook(() => useProjectDepth(api([]), empty));
    await waitFor(() => expect(empty.get()).toBe("simple"));
    const unknown = createDepthStore(memory());
    renderHook(() => useProjectDepth(api(null), unknown));
    await act(async () => undefined);
    expect(unknown.get()).toBe("pro");
  });

  it("never overrides the person's own choice, and a failed catalog read changes nothing", async () => {
    const store = createDepthStore(memory());
    store.set("pro");
    renderHook(() => useProjectDepth(api([]), store));
    await waitFor(() => expect(store.chosen()).toBe("pro"));
    expect(store.get()).toBe("pro");
    const failing = createDepthStore(memory());
    const bad = { getComponents: () => Promise.reject(new Error("down")) } as unknown as Pick<InspaApi, "getComponents">;
    renderHook(() => useProjectDepth(bad, failing));
    await act(async () => undefined);
    expect(failing.get()).toBe("pro");
  });
});

describe("the activity pane reads the terminal flag (#53)", () => {
  it("shows in Pro and hides in Simple", () => {
    const props = { entries: [], agent: "fake", onClose: () => undefined, onSend: () => undefined, blocked: null };
    act(() => depthStore.set("pro"));
    const { rerender } = render(<Activity {...props} />);
    expect(screen.getByTestId("activity")).toBeTruthy();
    act(() => depthStore.set("simple"));
    rerender(<Activity {...props} />);
    expect(screen.queryByTestId("activity")).toBeNull();
    act(() => depthStore.set("pro"));
  });
});
