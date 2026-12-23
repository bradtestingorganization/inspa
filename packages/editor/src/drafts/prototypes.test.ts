import { describe, expect, it } from "vitest";
import type { LayerNode, MarkBox } from "@inspa/protocol";
import { linkBoxes, linkHint, prototypeOfChat, prototypeOfFiles, rowOf, stepFrameId, stepOfFrame, type Prototype } from "./prototypes.js";

const proto: Prototype = {
  slug: "remind",
  doc: {
    title: "Remind",
    chat: "c1",
    steps: [
      { id: "start", name: "Invoices", route: "/invoices" },
      { id: "write", name: "Write", screen: "remind-write", over: "/invoices" },
    ],
    links: [],
    pretend: [],
  },
};
const box = (src: string, y: number, copy?: number) => ({ src, copy, tag: "span", x: 0, y, width: 10, height: 10 }) as MarkBox;
const node = (src: string, text: string) => ({ src, tag: "span", text, children: [] }) as unknown as LayerNode;

describe("prototypes", () => {
  it("tells the step a frame shows", () => {
    expect(stepOfFrame([proto], stepFrameId("remind", "write"))).toMatchObject({ n: 2, step: { name: "Write" } });
    expect(stepOfFrame([proto], "s1")).toBeNull();
  });

  it("finds a prototype by its chat, and by any of its screens' files", () => {
    expect(prototypeOfChat([proto], "c1")).toBe(proto);
    expect(prototypeOfChat([proto], null)).toBeUndefined();
    expect(prototypeOfFiles([proto], ["inspa/drafts/remind-write/A.tsx"])).toBe(proto);
    expect(prototypeOfFiles([proto], ["src/App.tsx"])).toBeUndefined();
  });

  it("starts a link from the rows with its words, from one row, or from every one", () => {
    const boxes = [box("a.tsx:4:2#r.m", 0), box("a.tsx:4:2#r.m", 20, 1), box("a.tsx:9:1", 40)];
    // The third row is scrolled out of sight.
    const tree = [node("a.tsx:4:2", "Due"), node("a.tsx:4:2", "Overdue"), node("a.tsx:4:2", "Overdue")];
    const ys = (l: Parameters<typeof linkBoxes>[0]) => linkBoxes(l, boxes, tree).map((b) => b.y);
    expect(ys({ src: "a.tsx:4", text: "Overdue" })).toEqual([20]);
    expect(ys({ src: "a.tsx:4", nth: 0 })).toEqual([0]);
    expect(ys({ src: "a.tsx:4" })).toEqual([0, 20]);
    expect(ys({})).toEqual([]);
  });

  it("brings along what the clicked row says, by its columns' names", () => {
    const el = (tag: string, src: string, kids: LayerNode[] | string) =>
      ({ tag, src, ...(typeof kids === "string" ? { text: kids, children: [] } : { children: kids }) }) as unknown as LayerNode;
    const head = el("thead", "t.tsx:2", [el("tr", "t.tsx:3", [el("th", "t.tsx:4", "Customer"), el("th", "t.tsx:5", "Status"), el("th", "t.tsx:6", "")])]);
    const row = (who: string, how: string) =>
      el("tr", "t.tsx:9", [
        { ...el("td", "t.tsx:10", [el("b", "t.tsx:10", who), el("i", "t.tsx:10", "INV-1")]), text: `${who}INV-1` },
        el("td", "t.tsx:11", [el("span", "p.tsx:4", how)]),
        el("td", "t.tsx:12", "…"),
      ]);
    const tree = [el("table", "t.tsx:1", [head, el("tbody", "t.tsx:8", [row("Globex", "Due"), row("Stark", "Overdue")])])];
    for (const r of tree[0]!.children[1]!.children) r.children[1]!.text = r.children[1]!.children[0]!.text;
    expect(rowOf(box("p.tsx:4", 20, 1), tree)).toEqual({ Customer: "Stark", Status: "Overdue" });
    expect(rowOf(undefined, tree)).toEqual({});
    expect(rowOf(box("b.tsx:1", 0), [el("button", "b.tsx:1", "New invoice")])).toEqual({});
  });

  it("says how to follow a link", () => {
    const l = { from: "a", to: "b", when: "click", motion: "none", ms: 220, feel: "soft" } as const;
    expect(linkHint({ ...l, src: "a.tsx:4", text: "Overdue" })).toBe("Click Overdue");
    expect(linkHint({ ...l, when: "key", key: "Enter" })).toBe("Press Enter");
    expect(linkHint(l)).toBe("Go on with the arrow");
  });
});
