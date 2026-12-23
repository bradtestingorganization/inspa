// The inspector's context choice (#545, master doc › E09 Inspector IN-15 "Ten contexts", IN-2 header words).
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import { frameOf, inspected, multiSummary, multiTitle, pageFile, plainName, sourceLabel } from "./context.js";

const FRAME: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: "http://localhost:5173/invoices" };
const OTHER: Frame = { ...FRAME, id: "cus", name: "Customers", route: "/customers" };

const el = (name: string, isComponent: boolean, nth = 0, frameId = "inv"): ElementRef => ({
  frameId,
  src: `src/components/${name}.tsx:7:3`,
  nth,
  box: { x: 10, y: 10, width: 60, height: 20 },
  name,
  isComponent,
});

describe("inspected (IN-15)", () => {
  it("nothing selected: none, and the inspector is closed unless pinned", () => {
    const what = inspected([], null, [FRAME]);
    expect(what).toEqual({ kind: "none" });
    expect(frameOf(what)).toBeNull();
  });

  it("one element that isn't a component: element, with its frame", () => {
    const td = el("td", false);
    expect(inspected([td], "inv", [FRAME])).toEqual({ kind: "element", el: td, frame: FRAME });
  });

  it("a component instance: component", () => {
    const pill = el("StatusPill", true);
    const what = inspected([pill], "inv", [FRAME, OTHER]);
    expect(what).toMatchObject({ kind: "component", el: pill, frame: FRAME });
    expect(frameOf(what)).toBe(FRAME);
  });

  it("several things: multi, whatever the first one is", () => {
    const els = [el("StatusPill", true), el("StatusPill", true, 1), el("Badge", true)];
    expect(inspected(els, "inv", [FRAME])).toEqual({ kind: "multi", els, frame: FRAME });
  });

  it("a frame with no element selected: frame; a frame gone from the document: none", () => {
    expect(inspected([], "cus", [FRAME, OTHER])).toEqual({ kind: "frame", frame: OTHER });
    expect(inspected([], "gone", [FRAME])).toEqual({ kind: "none" });
  });

  it("elements win over the frame selection", () => {
    expect(inspected([el("td", false)], "inv", [FRAME]).kind).toBe("element");
  });
});

describe("header words (IN-2, IN-15)", () => {
  it('"3 elements" and what they are, by name in selection order', () => {
    expect(multiTitle(3)).toBe("3 elements");
    expect(multiTitle(1)).toBe("1 element");
    expect(multiSummary([el("StatusPill", true), el("Badge", true), el("StatusPill", true, 1)])).toBe("StatusPill ×2 · Badge");
    expect(multiSummary([el("StatusPill", true), el("td", false)], true)).toBe("Status pill · Table cell");
  });

  it("Simple names: a component in words, a tag as what it is", () => {
    expect(plainName("StatusPill", true)).toBe("Status pill");
    expect(plainName("InvoiceTable", true)).toBe("Invoice table");
    expect(plainName("HTMLPreview", true)).toBe("HTML preview");
    expect(plainName("page_header", true)).toBe("Page header");
    expect(plainName("td", false)).toBe("Table cell");
    expect(plainName("custom-el", false)).toBe("custom-el");
  });

  it("the source is the path and line, without the column", () => {
    expect(sourceLabel("src/components/StatusPill.tsx:7:3")).toBe("src/components/StatusPill.tsx:7");
    expect(sourceLabel("src/App.tsx:12")).toBe("src/App.tsx:12");
    expect(sourceLabel("weird")).toBe("weird");
  });

  it("a page's file is the one only it draws from, named like its route", () => {
    const srcs = {
      inv: ["src/App.tsx:3:1", "src/InvoicesPage.tsx:9:3", "src/InvoiceTable.tsx:4:2"],
      cus: ["src/App.tsx:3:1", "src/CustomersPage.tsx:7:3"],
    };
    expect(pageFile({ id: "inv", name: "Invoices", route: "/invoices" }, srcs)).toBe("src/InvoicesPage.tsx");
    expect(pageFile({ id: "none", name: "Gone", route: "/gone" }, srcs)).toBeNull();
  });
});
