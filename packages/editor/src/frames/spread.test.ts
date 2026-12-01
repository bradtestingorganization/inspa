import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { collapseLabel, isSpreadOf, spreadLabel, spreadRows } from "./spread.js";

const frame = (id: string, x: number, extra: Partial<Frame> = {}): Frame => ({ id, name: id, route: "/", x, y: 100, w: 400, h: 300, src: null, ...extra });

describe("Spread's bracket (FR-7)", () => {
  it("spans the screen and its spread state frames, and counts the screen's state and each spread one, not pins", () => {
    const frames = [
      frame("inv", 0, { name: "Invoices" }),
      frame("inv~state-loading", 460, { stateOf: "inv" }),
      frame("inv~state-empty", 920, { stateOf: "inv" }),
      frame("inv~state-error", 1380, { stateOf: "inv", y: 120 }),
      frame("inv~pin-p1", 1840, { stateOf: "inv" }),
      frame("cust", 3000),
    ];
    expect(spreadRows(frames)).toEqual([{ screen: "inv", name: "Invoices", count: 4, x: 0, y: 100, w: 1780 }]);
  });

  it("draws no bracket for a screen with only pinned states, or none", () => {
    expect(spreadRows([frame("inv", 0), frame("inv~pin-p1", 460, { stateOf: "inv" })])).toEqual([]);
    expect(spreadRows([frame("inv", 0)])).toEqual([]);
  });

  it("keeps one bracket per spread screen, in the doc's order", () => {
    const frames = [frame("a", 0), frame("a~state-x", 460, { stateOf: "a" }), frame("b", 2000), frame("b~state-y", 2460, { stateOf: "b" })];
    expect(spreadRows(frames).map((r) => r.screen)).toEqual(["a", "b"]);
  });

  it("tells a spread state from a pinned one", () => {
    expect(isSpreadOf({ id: "inv~state-empty", stateOf: "inv" }, "inv")).toBe(true);
    expect(isSpreadOf({ id: "inv~pin-p1", stateOf: "inv" }, "inv")).toBe(false);
    expect(isSpreadOf({ id: "inv~state-empty", stateOf: "other" }, "other")).toBe(false);
  });

  it("spans and counts a size and theme row too, and labels what it spreads", () => {
    const frames = [
      frame("inv", 0, { name: "Invoices" }),
      frame("inv~state-empty", 460, { stateOf: "inv" }),
      frame("inv~size-640", 940, { stateOf: "inv", w: 640 }),
      frame("inv~size-768", 1660, { stateOf: "inv", w: 768 }),
      frame("inv~theme-dark", 2508, { stateOf: "inv" }),
    ];
    const [row] = spreadRows(frames);
    expect(row).toEqual({ screen: "inv", name: "Invoices", count: 2, sizes: 2, themes: 1, x: 0, y: 100, w: 2908 });
    expect(spreadLabel(row!, false)).toBe("Spread · Invoices · 2 states · 2 sizes · 1 theme");
    const sizesOnly = spreadRows([frame("inv", 0, { name: "Invoices" }), frame("inv~size-640", 480, { stateOf: "inv" })])[0]!;
    expect(spreadLabel(sizesOnly, false)).toBe("Spread · Invoices · 1 size");
    expect(spreadLabel({ name: "Invoices", count: 1, themes: 2 }, false)).toBe("Spread · Invoices · 2 themes");
    expect(spreadLabel(sizesOnly, true)).toBe("All looks · Invoices");
    expect(isSpreadOf({ id: "inv~size-640", stateOf: "inv" }, "inv")).toBe(true);
    expect(isSpreadOf({ id: "inv~theme-dark", stateOf: "inv" }, "inv")).toBe(true);
  });

  it("labels the bracket, plainly in Simple (SY-3)", () => {
    expect(spreadLabel({ name: "Invoices", count: 4 }, false)).toBe("Spread · Invoices · 4 states");
    expect(spreadLabel({ name: "Invoices", count: 1 }, false)).toBe("Spread · Invoices · 1 state");
    expect(spreadLabel({ name: "Invoices", count: 4 }, true)).toBe("All looks · Invoices");
    expect(collapseLabel(false)).toBe("Collapse");
    expect(collapseLabel(true)).toBe("Fold back");
  });
});
