import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DRAFT_FILTERS, createDraftFilterStore, draftFilterView, isDraftFilter, useDraftFilter } from "./draftFilter.js";
import * as modes from "./index.js";

describe("draftFilter: all | drafts | screens (#1935, FR-19)", () => {
  it("screens hides explore drafts only; drafts dims real screens only; all shows everything", () => {
    const screen = { explore: false, draft: false };
    const exploreDraft = { explore: true, draft: true };
    const screenDraft = { explore: false, draft: true };
    expect(DRAFT_FILTERS.map((f) => [draftFilterView(f, screen), draftFilterView(f, exploreDraft), draftFilterView(f, screenDraft)])).toEqual([
      ["shown", "shown", "shown"],
      ["dim", "shown", "shown"],
      ["shown", "hidden", "shown"],
    ]);
  });

  it("a store keeps one filter, refuses anything else, and tells its listeners once per change", () => {
    const store = createDraftFilterStore();
    const heard = vi.fn();
    store.subscribe(heard);
    expect(store.get()).toBe("all");
    store.set("screens");
    store.set("screens");
    store.set("nope" as never);
    expect(store.get()).toBe("screens");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(isDraftFilter("drafts")).toBe(true);
    expect(isDraftFilter("Drafts")).toBe(false);
  });

  it("useDraftFilter re-renders on a change; the modes index exposes the hook and its setter", () => {
    const store = createDraftFilterStore();
    const { result } = renderHook(() => useDraftFilter(store));
    expect(result.current).toBe("all");
    act(() => store.set("drafts"));
    expect(result.current).toBe("drafts");
    expect(typeof modes.setDraftFilter).toBe("function");
    expect(typeof modes.useDraftFilter).toBe("function");
    expect(modes.draftFilterStore.get()).toBe("all");
    act(() => void window.dispatchEvent(new CustomEvent(modes.DRAFT_FILTER_EVENT, { detail: "screens" })));
    expect(modes.draftFilterStore.get()).toBe("screens");
    act(() => void window.dispatchEvent(new CustomEvent(modes.DRAFT_FILTER_EVENT, { detail: "bogus" })));
    expect(modes.draftFilterStore.get()).toBe("screens");
    act(() => modes.setDraftFilter("all"));
  });
});
