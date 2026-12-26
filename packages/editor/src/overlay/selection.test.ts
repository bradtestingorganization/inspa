import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { announceText, chipText, createOverlayStore, driftOf, forgetLanded, landedPath, type ElementRef } from "./selection.js";

const el = (frameId: string, nth = 0, extra: Partial<ElementRef> = {}): ElementRef => ({
  frameId,
  src: "StatusPill.tsx:3:10",
  nth,
  box: { x: 0, y: 0, width: 10, height: 10 },
  name: "StatusPill",
  isComponent: true,
  ...extra,
});

describe("the overlay store", () => {
  it("selecting an element selects its frame in the view", () => {
    const view = createViewStore();
    const o = createOverlayStore(view);
    o.getState().select(el("s2"));
    expect(view.getState().selected).toBe("s2");
    expect(o.getState().selection).toHaveLength(1);
  });

  it("⇧-click adds, and removes what is already selected; on another frame it starts again", () => {
    const o = createOverlayStore(createViewStore());
    o.getState().select(el("s2", 0));
    o.getState().select(el("s2", 1), true);
    expect(o.getState().selection.map((e) => e.nth)).toEqual([0, 1]);
    o.getState().select(el("s2", 0), true);
    expect(o.getState().selection.map((e) => e.nth)).toEqual([1]);
    o.getState().select(el("s3", 0), true);
    expect(o.getState().selection.map((e) => e.frameId)).toEqual(["s3"]);
  });

  it("clears when the view's frame selection moves away", () => {
    const view = createViewStore();
    const o = createOverlayStore(view);
    o.getState().select(el("s2"));
    view.getState().select(null);
    expect(o.getState().selection).toEqual([]);
  });

  it("Interact mode is per store and drops the hover", () => {
    const o = createOverlayStore(createViewStore());
    o.getState().setHover(el("s2"));
    o.getState().setInteract(true);
    expect(o.getState().interact).toBe(true);
    expect(o.getState().hover).toBeNull();
  });
});

describe("chipText and announceText", () => {
  it("names a component, an element in plain words, several with the count", () => {
    expect(chipText([el("s2")])).toBe("StatusPill");
    // SR-4: a shell element reached by ⌘-click says it is drawn on every screen.
    expect(chipText([{ ...el("s2"), shared: true }])).toBe("StatusPill · on every screen");
    expect(chipText([{ ...el("s2", 0, { name: "main", isComponent: false }), shared: true }])).toBe("Main area · on every screen");
    expect(chipText([el("s2", 0, { name: "td", isComponent: false })])).toBe("Table cell");
    expect(chipText([el("s2", 0), el("s2", 1)])).toBe("2 elements");
  });
  it("announces the selection", () => {
    expect(announceText([el("s2")], "Invoices")).toBe("StatusPill, component, on Invoices");
    expect(announceText([], "Invoices")).toBe("Selection cleared");
    // SY-2: "3 like this", said only when there are others written at the same place.
    expect(announceText([el("s2")], "Invoices", 3)).toBe("StatusPill, component, on Invoices. 3 like this.");
    expect(announceText([el("s2")], "Invoices", 1)).toBe("StatusPill, component, on Invoices");
    expect(announceText([el("s2"), el("s2", 1)], "Invoices", 3)).toBe("2 selected: StatusPill, component, on Invoices. 3 like this.");
  });
});

// SR-3 (#1140): where a frame landed, and when that is a drift from its screen's route.
describe("landed route", () => {
  it("reads the path a frame reports and says when it drifted", () => {
    expect(landedPath("http://127.0.0.1:5173/customers?state=empty")).toBe("/customers?state=empty");
    expect(landedPath(42)).toBeNull();
    expect(driftOf("/invoices", "/customers")).toBe("/customers");
    expect(driftOf("/invoices", "/invoices/")).toBeNull();
    expect(driftOf("/invoices", "/invoices?state=empty")).toBeNull();
    expect(driftOf("/invoices", undefined)).toBeNull();
    expect(createOverlayStore(createViewStore()).getState().landed).toEqual({});
  });

  it("forgets where a frame landed once its page changes (a fresh canvas's Home / frame becomes /customers)", () => {
    // "/" normalizes to /invoices in Ledgerly: that landing must not outlive the frame's move to /customers.
    const landed = { s1: "/invoices", s2: "/dashboard" };
    const after = forgetLanded(landed, "s1");
    expect(after).toEqual({ s2: "/dashboard" });
    expect(driftOf("/customers", after.s1)).toBeNull();
    expect(landed).toEqual({ s1: "/invoices", s2: "/dashboard" });
    expect(forgetLanded(landed, "s9")).toBe(landed);
  });
});
