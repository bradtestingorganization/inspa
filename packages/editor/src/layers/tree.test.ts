import type { LayerNode } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { flatten, markParts, nodeOfRef, pathTo, refOfNode, rowName, rowText, searchTree } from "./tree.js";

function node(id: string, over: Partial<LayerNode> = {}, children: LayerNode[] = []): LayerNode {
  return { id, kind: "element", label: id, component: "", tag: "div", src: `src/${id}.tsx:1:1`, children, ...over };
}

const pill = (id: string) => node(id, { kind: "component", component: "StatusPill", label: "StatusPill", src: "src/Row.tsx:9:5" });
// AppShell > main > InvoiceTable > Row(×2) > [td "Globex", StatusPill]
const tree: LayerNode[] = [
  node("shell", { kind: "component", component: "AppShell" }, [
    node("main", { tag: "main" }, [
      node("table", { kind: "component", component: "InvoiceTable" }, [
        node("row1", { kind: "component", component: "Row", src: "src/Table.tsx:4:3" }, [
          node("td1", { tag: "td", text: "Globex Corporation", src: "src/Row.tsx:5:5" }),
          pill("pill1"),
        ]),
        node("row2", { kind: "component", component: "Row", src: "src/Table.tsx:4:3" }, [
          node("td2", { tag: "td", text: "Acme", src: "src/Row.tsx:5:5" }),
          pill("pill2"),
        ]),
      ]),
    ]),
  ]),
];

describe("layers tree", () => {
  it("names a component by its name, an element by its tag, and quotes text", () => {
    expect(rowName(tree[0]!)).toBe("AppShell");
    expect(rowName(tree[0]!.children[0]!)).toBe("main");
    expect(rowText(node("t", { text: "Globex" }))).toBe('"Globex"');
    expect(rowText(tree[0]!)).toBeNull();
  });

  it("flattens only what is open, with depths and parents", () => {
    const rows = flatten(tree, new Set(["shell", "main"]));
    expect(rows.map((r) => [r.node.id, r.depth, r.open])).toEqual([
      ["shell", 0, true],
      ["main", 1, true],
      ["table", 2, false],
    ]);
    expect(rows[2]!.parentId).toBe("main");
    expect(rows[2]!.parent).toBe(true);
    const all = flatten(tree, new Set(["shell", "main", "table", "row1"]));
    expect(all.map((r) => r.node.id)).toEqual(["shell", "main", "table", "row1", "td1", "pill1", "row2"]);
    expect(all.find((r) => r.node.id === "pill1")!.depth).toBe(4);
  });

  it("searches: keeps the matches and their ancestors, all open, and marks the hits", () => {
    const s = searchTree(tree, "acme")!;
    expect([...s.hits]).toEqual(["td2"]);
    const rows = flatten(tree, new Set(), s);
    expect(rows.map((r) => r.node.id)).toEqual(["shell", "main", "table", "row2", "td2"]);
    expect(rows.filter((r) => r.hit).map((r) => r.node.id)).toEqual(["td2"]);
    expect(searchTree(tree, "  ")).toBeNull();
    expect(flatten(tree, new Set(), searchTree(tree, "nothing-here")!)).toEqual([]);
  });

  it("opens to the selection: the ancestors of a node", () => {
    expect(pathTo(tree, "pill2")).toEqual(["shell", "main", "table", "row2"]);
    expect(pathTo(tree, "shell")).toEqual([]);
    expect(pathTo(tree, "gone")).toBeNull();
  });

  it("joins rows to the canvas selection by source and nth, both ways", () => {
    expect(refOfNode(tree, "pill2")).toEqual({ src: "src/Row.tsx:9:5", nth: 1 });
    expect(refOfNode(tree, "td1")).toEqual({ src: "src/Row.tsx:5:5", nth: 0 });
    expect(nodeOfRef(tree, "src/Row.tsx:9:5", 1)!.id).toBe("pill2");
    expect(nodeOfRef(tree, "src/Row.tsx:9:5", 2)).toBeNull();
    for (const id of ["shell", "row2", "td2", "pill1"]) {
      const r = refOfNode(tree, id)!;
      expect(nodeOfRef(tree, r.src, r.nth)!.id).toBe(id);
    }
  });

  it("splits a hit for marking", () => {
    expect(markParts("StatusPill", "pill")).toEqual([
      { text: "Status", hit: false },
      { text: "Pill", hit: true },
    ]);
    expect(markParts("Row", "x")).toEqual([{ text: "Row", hit: false }]);
  });
});
