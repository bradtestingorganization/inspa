import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { announceText, chipText, createOverlayStore, driftOf, forgetLanded, landedPath, nextRing, type ElementRef } from "./selection.js";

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
  it("names a component with ◇, an element by its tag, several with the count", () => {
    expect(chipText([el("s2")])).toBe("◇ StatusPill");
    // SR-4: a shell element reached by ⌘-click says it is drawn on every screen.
    expect(chipText([{ ...el("s2"), shared: true }])).toBe("StatusPill · on every screen");
    expect(chipText([{ ...el("s2", 0, { name: "main", isComponent: false }), shared: true }])).toBe("main · on every screen");
    expect(chipText([el("s2", 0, { name: "td", isComponent: false })])).toBe("td");
    expect(chipText([el("s2", 0), el("s2", 1)])).toBe("2 layers");
    expect(chipText([el("s2")], true)).toBe("StatusPill");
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

describe("V3-03 T-SEL-03: one ring model", () => {
  it("selecting A then B yields one ring whose from = A's rect and to = B's rect; clearing yields closing; multi yields union + members", () => {
    const a = el("s2", 0, { box: { x: 10, y: 20, width: 60, height: 22 } });
    const b = el("s2", 1, { box: { x: 10, y: 74, width: 80, height: 24 } });
    const r1 = nextRing(null, [a]);
    expect(r1).toMatchObject({ state: "entering", from: null, to: a.box, count: 1, members: [] });

    const r2 = nextRing(r1, [b]);
    expect(r2).toMatchObject({ state: "open", from: a.box, to: b.box, count: 1, members: [] });

    const r3 = nextRing(r2, []);
    expect(r3).toMatchObject({ state: "closing", from: b.box, to: b.box });

    const multi = nextRing(r3, [a, b]);
    expect(multi).toMatchObject({
      state: "entering",
      count: 2,
      to: { x: 10, y: 20, width: 80, height: 78 },
      members: [
        { id: "s2|StatusPill.tsx:3:10|0", rect: a.box },
        { id: "s2|StatusPill.tsx:3:10|1", rect: b.box },
      ],
    });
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
