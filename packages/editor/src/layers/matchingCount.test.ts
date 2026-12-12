import { describe, expect, it } from "vitest";
import type { LayerNode } from "@inspa/protocol";
import { likeThisCount, matchingComponent, matchingCount, matchingText, plainName } from "./matchingCount.js";

const PILL = "src/components/StatusPill.tsx:7:5";
const pill = (id: string, usage: string): LayerNode => ({
  id,
  kind: "component",
  label: "StatusPill",
  component: "StatusPill",
  tag: "span",
  src: PILL,
  usage,
  children: [],
});
const row = (id: string, kids: LayerNode[]): LayerNode => ({
  id,
  kind: "element",
  label: "tr",
  component: "InvoiceTable",
  tag: "tr",
  src: "src/InvoiceTable.tsx:20:9",
  children: kids,
});
const btn = (id: string): LayerNode => ({
  id,
  kind: "element",
  label: "button",
  component: "Toolbar",
  tag: "button",
  src: "src/Toolbar.tsx:4:3",
  children: [],
});

// Three rows of one `.map` (one call site), and one pill from another call site; two toolbar buttons from one line.
const TREE: LayerNode[] = [
  row("r1", [pill("a", "src/InvoiceTable.tsx:22:11")]),
  row("r2", [pill("b", "src/InvoiceTable.tsx:22:11")]),
  row("r3", [pill("c", "src/InvoiceTable.tsx:22:11")]),
  {
    id: "h",
    kind: "element",
    label: "header",
    component: "Page",
    tag: "header",
    src: "src/Page.tsx:3:1",
    children: [pill("d", "src/Page.tsx:5:7"), btn("x"), btn("y")],
  },
];

describe("matchingCount (#279)", () => {
  it("counts the selection's source line and call site on this screen, and every instance of the component", () => {
    expect(matchingCount(TREE, "b")).toEqual({ onScreen: 3, component: 4, isComponent: true, name: "StatusPill" });
    expect(matchingCount(TREE, "d")).toMatchObject({ onScreen: 1, component: 4 });
  });

  it("takes across-the-app from the component's uses; unknown is left out, never guessed", () => {
    expect(matchingCount(TREE, "a", { uses: 11 })?.acrossApp).toBe(11);
    expect(matchingCount(TREE, "a")).not.toHaveProperty("acrossApp");
    // Known even when the instance has no call-site attribute (the demo's pills, #286): the count is the component's.
    const bare: LayerNode = { id: "z", kind: "component", label: "StatusPill", component: "StatusPill", tag: "span", src: PILL, children: [] };
    expect(matchingCount([bare], "z", { uses: 1 })?.acrossApp).toBe(1);
    // A plain element isn't a component: the uses count says nothing about it.
    expect(matchingCount(TREE, "x", { uses: 11 })).toEqual({ onScreen: 2, component: 2, isComponent: false, name: "button" });
  });

  it("names the selected component row for its uses count, not a plain element's enclosing component", () => {
    expect(matchingComponent(TREE, "b")).toBe("StatusPill");
    expect(matchingComponent(TREE, "x")).toBeNull();
    expect(matchingComponent(TREE, null)).toBeNull();
    expect(matchingComponent(null, "b")).toBeNull();
  });

  it("is null with nothing selected, a node not in the tree, or a truncated tree", () => {
    expect(matchingCount(TREE, null)).toBeNull();
    expect(matchingCount(null, "a")).toBeNull();
    expect(matchingCount(TREE, "nope")).toBeNull();
    expect(matchingCount(TREE, "a", { truncated: true })).toBeNull();
  });

  it("reads as C04: component, plain element, singular, and Simple's plain name", () => {
    expect(matchingText(matchingCount(TREE, "a", { uses: 11 })!)).toBe("3 StatusPills on this screen, 11 across the app");
    expect(matchingText(matchingCount(TREE, "a")!)).toBe("3 StatusPills on this screen");
    expect(matchingText(matchingCount(TREE, "d", { uses: 1 })!)).toBe("1 StatusPill on this screen, 1 across the app");
    expect(matchingText(matchingCount(TREE, "x")!)).toBe("2 matching <button>s on this screen");
    expect(matchingText(matchingCount(TREE, "a", { uses: 11 })!, false)).toBe("3 Status pills on this screen, 11 across the app");
    expect(matchingText(matchingCount(TREE, "x")!, false)).toBe("2 matching buttons on this screen");
  });
});

describe("plainName (mirrors @inspa/ui)", () => {
  it("splits camel case into Simple's plain name and keeps acronyms and tags", () => {
    expect(plainName("StatusPill")).toBe("Status pill");
    expect(plainName("HTMLPreview")).toBe("HTML preview");
    expect(plainName("button")).toBe("button");
  });
});

describe("likeThisCount (#1191: one like-this count for the bar and the inspector)", () => {
  const tree = { nodes: TREE, truncated: false };
  it("counts every instance with the selection's source and call site, the selection included", () => {
    expect(likeThisCount(tree, { src: PILL, usage: "src/InvoiceTable.tsx:22:11" })).toBe(3);
    expect(likeThisCount(tree, { src: PILL, usage: "src/Page.tsx:5:7" })).toBe(1);
    expect(likeThisCount(tree, { src: "src/Toolbar.tsx:4:3" })).toBe(2);
  });

  it("takes the call site from the selection's row when the selection carries none (the nth with its source)", () => {
    expect(likeThisCount(tree, { src: PILL, nth: 1 })).toBe(3);
    expect(likeThisCount(tree, { src: PILL, nth: 3 })).toBe(1);
  });

  it("agrees with the layers panel's on-this-screen count", () => {
    for (const id of ["a", "b", "c", "d", "x"]) {
      const c = matchingCount(TREE, id)!;
      const n = TREE.flatMap(function all(x: LayerNode): LayerNode[] {
        return [x, ...x.children.flatMap(all)];
      }).find((x) => x.id === id)!;
      expect(likeThisCount(tree, { src: n.src!, ...(n.usage ? { usage: n.usage } : {}) })).toBe(c.onScreen);
    }
  });

  it("is null when it isn't known: no tree, a truncated tree, or the selection not in it", () => {
    expect(likeThisCount(null, { src: PILL })).toBeNull();
    expect(likeThisCount({ nodes: TREE, truncated: true }, { src: PILL, nth: 0 })).toBeNull();
    expect(likeThisCount(tree, { src: "src/Other.tsx:1:1" })).toBeNull();
  });
});
