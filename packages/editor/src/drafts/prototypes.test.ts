import { describe, expect, it } from "vitest";
import type { LayerNode, MarkBox } from "@inspa/protocol";
import { linkBoxes, linkHint, prototypeOfChat, prototypeOfFiles, stepFrameId, stepOfFrame, type Prototype } from "./prototypes.js";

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
const box = (src: string, y: number) => ({ src, tag: "span", x: 0, y, width: 10, height: 10 }) as MarkBox;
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
    const boxes = [box("a.tsx:4:2#r.m", 0), box("a.tsx:4:2#r.m", 20), box("a.tsx:9:1", 40)];
    const tree = [node("a.tsx:4:2", "Due"), node("a.tsx:4:2", "Overdue")];
    const ys = (l: Parameters<typeof linkBoxes>[0]) => linkBoxes(l, boxes, tree).map((b) => b.y);
    expect(ys({ src: "a.tsx:4", text: "Overdue" })).toEqual([20]);
    expect(ys({ src: "a.tsx:4", nth: 0 })).toEqual([0]);
    expect(ys({ src: "a.tsx:4" })).toEqual([0, 20]);
    expect(ys({})).toEqual([]);
  });

  it("says how to follow a link", () => {
    const l = { from: "a", to: "b", when: "click", motion: "none", ms: 220, feel: "soft" } as const;
    expect(linkHint({ ...l, src: "a.tsx:4", text: "Overdue" })).toBe("Click Overdue");
    expect(linkHint({ ...l, when: "key", key: "Enter" })).toBe("Press Enter");
    expect(linkHint(l)).toBe("Go on with the arrow");
  });
});
