import { describe, expect, it } from "vitest";
import type { LayerNode } from "./protocol.js";
import { isTreeNavShortcut, TREE_NAV_DIRS, treeNavAllowed, treeNavTarget } from "./treeNav.js";

const node = (id: string, tag: string, children: LayerNode[] = []): LayerNode => ({
  id,
  kind: "element",
  label: tag,
  component: "",
  tag,
  src: `src/Table.tsx:${id.slice(1)}:5`,
  children,
});

// table > tbody > (tr r1 > td c1, td c2, td c3) (tr r2 > td c4); plus a lone <p> with one <b>.
const TREE: LayerNode[] = [
  node("t", "table", [
    node("b", "tbody", [node("r1", "tr", [node("c1", "td"), node("c2", "td"), node("c3", "td")]), node("r2", "tr", [node("c4", "td")])]),
  ]),
  node("p", "p", [node("x", "b")]),
];

describe("treeNavTarget (#504)", () => {
  it("selects the first child, or hints when there is none", () => {
    expect(treeNavTarget(TREE, "r1", "first-child")).toEqual({ id: "c1" });
    expect(treeNavTarget(TREE, "t", "first-child")).toEqual({ id: "b" });
    expect(treeNavTarget(TREE, "c2", "first-child")).toEqual({ hint: "<td> has no children" });
  });
  it("selects the parent and stops at the page root", () => {
    expect(treeNavTarget(TREE, "c2", "parent")).toEqual({ id: "r1" });
    expect(treeNavTarget(TREE, "r1", "parent")).toEqual({ id: "b" });
    expect(treeNavTarget(TREE, "t", "parent")).toEqual({ hint: "<table> is already at the top of the page" });
  });
  it("steps through siblings and wraps around", () => {
    expect(treeNavTarget(TREE, "c1", "next-sibling")).toEqual({ id: "c2" });
    expect(treeNavTarget(TREE, "c3", "next-sibling")).toEqual({ id: "c1" });
    expect(treeNavTarget(TREE, "c1", "prev-sibling")).toEqual({ id: "c3" });
    expect(treeNavTarget(TREE, "c2", "prev-sibling")).toEqual({ id: "c1" });
    // Top-level nodes are siblings of each other.
    expect(treeNavTarget(TREE, "p", "next-sibling")).toEqual({ id: "t" });
  });
  it("hints for a single child (no siblings to move to)", () => {
    expect(treeNavTarget(TREE, "c4", "next-sibling")).toEqual({ hint: "<td> has no siblings" });
    expect(treeNavTarget(TREE, "x", "prev-sibling")).toEqual({ hint: "<b> has no siblings" });
  });
  it("needs a selected node that is in the tree", () => {
    expect(treeNavTarget(TREE, null, "parent")).toEqual({ hint: "Select an element first" });
    expect(treeNavTarget(TREE, "nope", "next-sibling")).toEqual({ hint: "Select an element first" });
  });
  it("names a component by its component name", () => {
    const tree = [{ ...node("k", "div"), kind: "component" as const, component: "StatusPill" }];
    expect(treeNavTarget(tree, "k", "first-child")).toEqual({ hint: "<StatusPill> has no children" });
  });
});

describe("treeNavAllowed (#504): the text-field guard", () => {
  it("never navigates while typing", () => {
    for (const key of ["Enter", "Tab", "\\"]) {
      expect(treeNavAllowed({ tagName: "INPUT" }, key)).toBe(false);
      expect(treeNavAllowed({ tagName: "TEXTAREA" }, key)).toBe(false);
      expect(treeNavAllowed({ tagName: "SELECT" }, key)).toBe(false);
      expect(treeNavAllowed({ tagName: "DIV", isContentEditable: true }, key)).toBe(false);
    }
  });
  it("lets Enter / Tab keep their meaning on a focused control, but not \\", () => {
    expect(treeNavAllowed({ tagName: "BUTTON" }, "Enter")).toBe(false);
    expect(treeNavAllowed({ tagName: "A" }, "Tab")).toBe(false);
    expect(treeNavAllowed({ tagName: "BUTTON" }, "\\")).toBe(true);
  });
  it("navigates from the page, the canvas frame, or a forwarded key", () => {
    expect(treeNavAllowed({ tagName: "BODY" }, "Tab")).toBe(true);
    expect(treeNavAllowed({ tagName: "IFRAME" }, "Enter")).toBe(true);
    expect(treeNavAllowed(null, "Tab")).toBe(true);
    expect(treeNavAllowed(undefined, "Enter")).toBe(true);
  });
});

describe("TREE_NAV_DIRS", () => {
  it("maps each shortcut to a direction", () => {
    expect(TREE_NAV_DIRS["select-parent"]).toBe("parent");
    expect(isTreeNavShortcut("select-next")).toBe(true);
    expect(isTreeNavShortcut("undo")).toBe(false);
  });
});
