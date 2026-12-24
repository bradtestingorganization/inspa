import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { detailOf, markSegments, matchesPage, offCanvas } from "./screens.js";

const frame = (extra: Partial<Frame> = {}): Frame => ({ id: "f", name: "Invoices", route: "/billing", x: 0, y: 0, w: 100, h: 80, src: null, ...extra });

describe("a row of the Pages list", () => {
  it("says its address, or why it has none", () => {
    expect(detailOf(frame())).toEqual({ detail: "/billing", problem: false });
    expect(detailOf(frame({ crashed: true }))).toEqual({ detail: "won't load", problem: true });
    expect(detailOf(frame({ draft: { file: "a.tsx" } } as unknown as Partial<Frame>)).detail).toBe("prototype");
  });

  it("is found by its name or its address, any case", () => {
    expect(["", "  INV ", "/bill", "zzz"].map((q) => matchesPage(frame(), q))).toEqual([true, true, true, false]);
  });
});

describe("pages that are not on the canvas", () => {
  it("are found by name or address", () => {
    const names = { "/settings/billing": "Billing", "/team": "Team" };
    expect(offCanvas(["/settings/billing", "/team"], names, "SETT")).toEqual([{ route: "/settings/billing", name: "Billing" }]);
    expect(offCanvas(["/team", "/new"], names).map((p) => p.name)).toEqual(["Team", "/new"]);
  });
});

describe("search marks", () => {
  it("cuts the text round every hit, keeping its case", () => {
    expect(markSegments("Invoice detail", "in")).toEqual([
      { text: "In", hit: true },
      { text: "voice detail", hit: false },
    ]);
    expect(markSegments("Invoices", "voice")).toEqual([
      { text: "In", hit: false },
      { text: "voice", hit: true },
      { text: "s", hit: false },
    ]);
    expect(markSegments("aXaXa", "x")).toEqual([
      { text: "a", hit: false },
      { text: "X", hit: true },
      { text: "a", hit: false },
      { text: "X", hit: true },
      { text: "a", hit: false },
    ]);
    expect(markSegments("Invoices", "")).toEqual([{ text: "Invoices", hit: false }]);
    expect(markSegments("", "x")).toEqual([]);
  });
});
