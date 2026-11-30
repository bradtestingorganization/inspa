import type { LayerNode, MarkBox } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { elementBoxFor, elementOnCanvas, leadOf, parseSrc, sameFile } from "./lead.js";

const box = (src: string, x: number, extra: Partial<MarkBox> = {}): MarkBox => ({ src, tag: "a", x, y: 10, width: 80, height: 20, ...extra });
const node = (src: string, text: string | undefined, children: LayerNode[] = [], extra: Partial<LayerNode> = {}): LayerNode => ({
  id: `${src}-${text}-${children.length}-${extra.tag ?? "a"}`,
  kind: "element",
  label: text ?? src,
  component: "Sidebar",
  tag: "a",
  src,
  ...(text !== undefined ? { text } : {}),
  children,
  ...extra,
});

describe("parseSrc and sameFile", () => {
  it("reads file and line, with or without a column", () => {
    expect(parseSrc("src/a/B.tsx:31:7")).toEqual({ file: "src/a/B.tsx", line: 31 });
    expect(parseSrc("src/a/B.tsx:31")).toEqual({ file: "src/a/B.tsx", line: 31 });
    expect(parseSrc("src/a/B.tsx")).toBeNull();
  });
  it("matches a file written from further up the tree, never a different file with the same name's tail", () => {
    expect(sameFile("src/layout/Sidebar.tsx", "/abs/app/src/layout/Sidebar.tsx")).toBe(true);
    expect(sameFile("./src/layout/Sidebar.tsx", "src/layout/Sidebar.tsx")).toBe(true);
    expect(sameFile("src/layout/Sidebar.tsx", "src/layout/MySidebar.tsx")).toBe(false);
  });
});

describe("elementBoxFor", () => {
  const source = { file: "src/InvoiceTable.tsx", line: 31 };

  it("takes the one box written at the link's line, by its src or its call site, any column", () => {
    const row = box("src/InvoiceTable.tsx:31:9", 0);
    expect(elementBoxFor([box("src/InvoiceTable.tsx:20:3", 0), row], source)).toBe(row);
    const viaUsage = box("node_modules/router/Link.js:5:1", 0, { usage: "src/InvoiceTable.tsx:31:5" });
    expect(elementBoxFor([viaUsage], source)).toBe(viaUsage);
  });

  it("draws nothing when several elements share the line and nothing says which", () => {
    expect(elementBoxFor([box("src/InvoiceTable.tsx:31:9", 0), box("src/InvoiceTable.tsx:31:9", 100)], source)).toBeNull();
    expect(elementBoxFor([], source, "Globex")).toBeNull();
  });

  // Ledgerly's nav: `{ href: "/customers", label: "Customers" }` at line 13, rendered by one <a> at line 34 per item.
  const nav = { file: "src/layout/Sidebar.tsx", line: 13 };
  const A = "src/layout/Sidebar.tsx:34:17";
  const LI = "src/layout/Sidebar.tsx:33:15";
  const items = ["Dashboard", "Invoices", "Customers", "Settings"];
  const tree = [
    node(
      "src/layout/Sidebar.tsx:26:5",
      "Ledgerly Dashboard Invoices",
      items.map((t) => node(LI, t, [node(A, t)], { tag: "li" })),
      { tag: "aside" },
    ),
  ];
  const boxes = [box("src/layout/Sidebar.tsx:26:5", 0), ...items.flatMap((_, i) => [box(LI, i * 10, { tag: "li" }), box(A, i * 100)])];

  it("a nav list's item: the innermost element in the file with the link's text, the nth of its source", () => {
    const hit = elementBoxFor(boxes, nav, "Customers", tree);
    expect(hit).toEqual(box(A, 200));
  });

  it("no tree, an unknown text, or a text two elements have: no lead", () => {
    expect(elementBoxFor(boxes, nav, "Customers")).toBeNull();
    expect(elementBoxFor(boxes, nav, "Reports", tree)).toBeNull();
    const twice = [...tree, node("src/layout/Sidebar.tsx:60:3", "Customers")];
    expect(elementBoxFor(boxes, nav, "Customers", twice)).toBeNull();
  });

  it("hidden rows don't count, and rows and boxes that disagree in number draw nothing", () => {
    const withHidden = [node("src/layout/Sidebar.tsx:26:5", "x", [node(A, "Gone", [], { hidden: true }), ...items.map((t) => node(A, t))])];
    const flat = items.map((_, i) => box(A, i * 100));
    expect(elementBoxFor(flat, nav, "Customers", withHidden)).toEqual(box(A, 200));
    // One item scrolled out of view sends no box: the nth row is no longer the nth box.
    expect(elementBoxFor(flat.slice(1), nav, "Customers", withHidden)).toBeNull();
  });

  it("a long text matches the tree's first 40 characters", () => {
    const long = "Send a reminder to every customer who is overdue this month";
    const t = [node(A, long.slice(0, 40))];
    expect(elementBoxFor([box(A, 5)], nav, long, t)).toEqual(box(A, 5));
  });
});

describe("elementOnCanvas and leadOf", () => {
  const frame = { x: 1000, y: 500, w: 1280, h: 800 };
  it("places the element by the frame's corner, clipped to the frame", () => {
    expect(elementOnCanvas(frame, { x: 16, y: 120, width: 200, height: 36 })).toEqual({ x: 1016, y: 620, w: 200, h: 36 });
    expect(elementOnCanvas(frame, { x: 1200, y: -10, width: 200, height: 30 })).toEqual({ x: 2200, y: 500, w: 80, h: 20 });
  });
  it("draws nothing for an element scrolled out of the frame", () => {
    expect(elementOnCanvas(frame, { x: 16, y: 900, width: 200, height: 36 })).toBeNull();
    expect(elementOnCanvas(frame, { x: 16, y: -60, width: 200, height: 36 })).toBeNull();
  });
  it("runs from the dot to the nearest point of the element's box", () => {
    const el = { x: 1016, y: 620, w: 200, h: 36 };
    expect(leadOf({ x: 2280, y: 900 }, el)).toEqual({ from: { x: 2280, y: 900 }, to: { x: 1216, y: 656 } });
    expect(leadOf({ x: 1000, y: 630 }, el).to).toEqual({ x: 1016, y: 630 });
  });
});
