import { describe, expect, it } from "vitest";
import type { MarkBox } from "@inspa/protocol";
import { buildTree, childOf, chipPlacement, hasHandles, hitTest, isBlank, nameOf, parentOf, refOf, sameSource, siblingOf } from "./hit.js";

const box = (src: string, x: number, y: number, width: number, height: number, extra: Partial<MarkBox> = {}): MarkBox => ({
  src,
  tag: "div",
  x,
  y,
  width,
  height,
  ...extra,
});

// A table with two rows; each row has a StatusPill instance (a span) with a text node <b> inside.
const BOXES: MarkBox[] = [
  box("Table.tsx:1:1", 0, 0, 400, 200, { tag: "table", component: "InvoiceTable" }),
  box("Table.tsx:5:3", 0, 0, 400, 100, { tag: "tr", component: "InvoiceTable" }),
  box("StatusPill.tsx:3:10", 300, 40, 60, 20, { tag: "span", component: "StatusPill", usage: "Table.tsx:9:7" }),
  box("StatusPill.tsx:4:12", 305, 44, 30, 12, { tag: "b", component: "StatusPill" }),
  box("Table.tsx:5:3", 0, 100, 400, 100, { tag: "tr", component: "InvoiceTable" }),
  box("StatusPill.tsx:3:10", 300, 140, 60, 20, { tag: "span", component: "StatusPill", usage: "Table.tsx:9:7" }),
];

describe("buildTree", () => {
  it("nests a pre-order box list by containment", () => {
    const t = buildTree(BOXES);
    expect(t.roots).toEqual([0]);
    expect(t.nodes[0]!.children).toEqual([1, 4]);
    expect(t.nodes[1]!.children).toEqual([2]);
    expect(t.nodes[2]!.children).toEqual([3]);
    expect(t.nodes[5]!.parent).toBe(4);
  });
});

describe("hitTest", () => {
  const t = buildTree(BOXES);
  it("outlines the component instance, not the text inside it", () => {
    expect(hitTest(t, 310, 48)?.i).toBe(2);
  });
  it("reaches the deepest element with ⌘", () => {
    expect(hitTest(t, 310, 48, true)?.i).toBe(3);
  });
  it("over a plain element, outlines the innermost instance round it; ⌘ gives the element", () => {
    expect(hitTest(t, 10, 150)?.i).toBe(0);
    expect(hitTest(t, 10, 150, true)?.i).toBe(4);
  });
  it("takes the outermost element written in a component as its instance, with no usage stamp", () => {
    const plain = buildTree(BOXES.map(({ usage: _u, ...b }) => b));
    expect(hitTest(plain, 310, 48)?.i).toBe(2);
    expect(hitTest(plain, 310, 48, true)?.i).toBe(3);
  });
  it("misses outside every box", () => {
    expect(hitTest(t, 500, 500)).toBeNull();
  });
});

describe("what a click means, on real pages", () => {
  const card = "ui/card.tsx";
  const page = "pages/Tasks.tsx";
  const t = buildTree([
    box("ui/main.tsx:1:1", 0, 0, 1000, 800, { tag: "main", component: "Main", usage: `${page}:5:1` }),
    box(`${page}:6:1`, 0, 0, 1000, 60, { component: "Tasks" }),
    box(`${page}:7:1`, 0, 0, 200, 40, { tag: "h1", component: "Tasks" }),
    box("ui/button.tsx:1:1", 800, 0, 100, 40, { tag: "button", component: "Button", usage: `${page}:8:1` }),
    box(`${page}:9:1`, 810, 10, 60, 20, { tag: "span", component: "Tasks" }),
    box("ui/tooltip.tsx:1:1", 300, 0, 200, 40, { tag: "a", component: "TooltipTrigger" }),
    box("nav.tsx:3:1", 310, 10, 20, 20, { tag: "svg", component: "ListTodo" }),
    box("nav.tsx:4:1", 340, 10, 60, 20, { tag: "span", component: "NavLink" }),
    box(`${card}:1:1`, 0, 100, 300, 200, { component: "Card", usage: `${page}:12:1` }),
    box(`${page}:13:1`, 10, 110, 100, 40, { component: "Tasks" }),
    box(`${page}:14:1`, 150, 110, 20, 20, { tag: "svg", component: "Tasks" }),
    box(`${page}:15:1`, 152, 112, 10, 10, { tag: "path", component: "Tasks" }),
    box("Table.tsx:1:1", 0, 400, 400, 40, { tag: "td", component: "Table" }),
    box("Pill.tsx:1:1", 0, 410, 80, 20, { component: "Pill" }),
    box("Pill.tsx:2:1", 10, 412, 50, 16, { tag: "span", component: "Pill" }),
    box("columns.tsx:1:1", 0, 500, 100, 20, { component: "cell" }),
  ]);
  const at = (x: number, y: number) => {
    const { name, label, isComponent } = refOf("f", t, hitTest(t, x, y)!.i);
    return [label ?? name, isComponent];
  };
  it("a heading is the heading, not its row; the row's empty space is the row", () => {
    expect(at(20, 20)).toEqual(["h1", false]);
    expect(at(700, 20)).toEqual(["div", false]);
  });
  it("a button's words are the button", () => expect(at(820, 20)).toEqual(["Button", true]));
  it("a link's words and icon are the link, by its plain name", () => {
    expect(at(350, 20)).toEqual(["Link", true]);
    expect(at(315, 20)).toEqual(["Link", true]);
  });
  it("words in a card are themselves, an icon is the whole icon, a pill is the pill", () => {
    expect(at(20, 120)).toEqual(["div", false]);
    expect(at(200, 200)).toEqual(["Card", true]);
    expect(at(155, 115)).toEqual(["svg", false]);
    expect(at(20, 420)).toEqual(["Pill", true]);
    expect(at(200, 420)).toEqual(["Table", true]);
  });
  it("a table column's cell function is not a component", () => {
    expect(at(20, 510)).toEqual(["div", false]);
  });
});

describe("a click on what is selected goes into it, as in Figma", () => {
  const page = "pages/Home.tsx";
  // Card (component) > Row (component) > Button (component) > icon and label; and a plain wrapper with words in the Card.
  const t = buildTree([
    box("Card.tsx:1:1", 0, 0, 400, 300, { component: "Card", usage: `${page}:3:1` }),
    box("Card.tsx:2:1", 10, 10, 380, 200, { component: "Card" }),
    box("Row.tsx:1:1", 20, 20, 300, 60, { component: "Row", usage: "Card.tsx:3:1" }),
    box("Row.tsx:2:1", 24, 24, 290, 50, { component: "Row" }),
    box("Button.tsx:1:1", 30, 30, 120, 30, { tag: "button", component: "Button", usage: "Row.tsx:3:1" }),
    box("Icon.tsx:1:1", 34, 36, 16, 16, { tag: "svg", component: "Icon", usage: "Row.tsx:4:1" }),
    box("Icon.tsx:2:1", 36, 38, 10, 10, { tag: "path", component: "Icon" }),
    box("Button.tsx:2:1", 60, 36, 60, 16, { tag: "span", component: "Button" }),
    box("Card.tsx:9:1", 20, 120, 200, 40, { component: "Card" }),
    box("Card.tsx:10:1", 30, 124, 60, 16, { tag: "p", component: "Card" }),
  ]);
  /** Clicks the same point `n` times, each with what the last one selected. */
  const clicks = (x: number, y: number, n: number, from: number | null = null) => {
    const out: number[] = [];
    for (let k = 0; k < n; k++) out.push((from = hitTest(t, x, y, false, from)!.i));
    return out;
  };
  it("reaches the label of a button, then stays there", () => expect(clicks(70, 40, 3)).toEqual([4, 7, 7]));
  it("an icon is the last stop, never its path", () => expect(clicks(40, 42, 3)).toEqual([4, 5, 5]));
  it("goes through components nested in components, whatever the depth", () => {
    // From the Card: over the Row's empty space, the Row, then the box inside it.
    expect(clicks(250, 40, 4, 0)).toEqual([2, 3, 3, 3]);
    // Straight to the button when that is what is clicked.
    expect(clicks(70, 40, 2, 0)).toEqual([4, 7]);
  });
  it("with the label selected, a click on the icon beside it picks the icon, and one on the button's edge the button", () => {
    expect(hitTest(t, 40, 42, false, 7)!.i).toBe(5);
    expect(hitTest(t, 145, 55, false, 7)!.i).toBe(4);
  });
  it("a selection somewhere else changes nothing", () => expect(hitTest(t, 70, 40, false, 9)!.i).toBe(4));
  it("⌘ still reaches the deepest one at once", () => expect(hitTest(t, 40, 42, true, 0)!.i).toBe(6));
  it("knows furniture's blank area from its links and words", () => {
    const n = (tag: string, height: number, children: number[] = []) => ({ i: 0, parent: null, children, box: box("App.tsx:1:1", 0, 0, 200, height, { tag }) });
    expect([n("aside", 800, [1]), n("main", 800), n("div", 60, [1])].map(isBlank)).toEqual([true, true, true]);
    expect([n("a", 60, [1]), n("h2", 60, [1]), n("span", 20), n("svg", 60, [1])].map(isBlank)).toEqual([false, false, false, false]);
  });
});

describe("refOf", () => {
  const t = buildTree(BOXES);
  it("names the instance as the code does and counts which of its source's elements it is", () => {
    const second = refOf("f1", t, hitTest(t, 310, 148)!.i);
    expect(second).toEqual({
      frameId: "f1",
      src: "StatusPill.tsx:3:10",
      nth: 1,
      box: { x: 300, y: 140, width: 60, height: 20 },
      name: "StatusPill",
      isComponent: true,
      usage: "Table.tsx:9:7",
    });
    expect(refOf("f1", t, 0)).toMatchObject({ name: "InvoiceTable", nth: 0, isComponent: true });
    expect(refOf("f1", t, 0)).not.toHaveProperty("usage");
  });
});

describe("tree walking", () => {
  const t = buildTree(BOXES);
  it("↵ goes to the first child, ⇧↵ to the parent", () => {
    expect(childOf(t, 1)).toBe(2);
    expect(childOf(t, 3)).toBeNull();
    expect(parentOf(t, 2)).toBe(1);
    expect(parentOf(t, 0)).toBeNull();
  });
  it("Tab and ⇧Tab walk the siblings, wrapping round", () => {
    expect(siblingOf(t, 1, 1)).toBe(4);
    expect(siblingOf(t, 4, 1)).toBe(1);
    expect(siblingOf(t, 1, -1)).toBe(4);
    expect(siblingOf(t, 2, 1)).toBeNull();
  });
  it("finds every element written at the same place", () => {
    expect(sameSource(t, 2)).toEqual([2, 5]);
  });
});

describe("the chip", () => {
  it("names an instance by its component and anything else by its tag", () => {
    const t = buildTree(BOXES);
    expect(nameOf(t, t.nodes[2]!)).toBe("StatusPill");
    expect(nameOf(t, t.nodes[3]!)).toBe("b");
  });
  it("sits above the box, and flips below when there is no room", () => {
    expect(chipPlacement({ y: 100, height: 20 }, 20)).toEqual({ y: 76, below: false });
    expect(chipPlacement({ y: 10, height: 20 }, 20)).toEqual({ y: 34, below: true });
    expect(chipPlacement({ y: 30, height: 20 }, 20, 10)).toEqual({ y: 54, below: true });
  });
  it("T-SEL-04: corner handles only on boxes that can size: a box, a component, a shape, the frame's root; none on text or table cells", () => {
    const block = { display: "block" };
    expect(hasHandles({ name: "div", isComponent: false }, block)).toBe(true);
    expect(hasHandles({ name: "StatusPill", isComponent: true }, { display: "inline-flex" })).toBe(true);
    expect(hasHandles({ name: "img", isComponent: false }, { display: "inline" })).toBe(true);
    expect(hasHandles({ name: "App", isComponent: true }, block)).toBe(true);
    for (const tag of ["h1", "p", "span", "a", "label", "li"]) expect(hasHandles({ name: tag, isComponent: false }, block), tag).toBe(false);
    for (const tag of ["td", "th"]) expect(hasHandles({ name: tag, isComponent: false }, { display: "table-cell" }), tag).toBe(false);
    // An element whose size can't be set at all keeps none either (OV-2).
    expect(hasHandles({ name: "div", isComponent: false }, { display: "contents" })).toBe(false);
  });
  it("tucks inside the box when it is within 26 px of its frame's top, off the header lane (V3-02 T-CV-06)", () => {
    expect(chipPlacement({ y: 120, height: 40 }, 20, 0, 4, 100)).toEqual({ y: 124, below: false, inside: true });
    expect(chipPlacement({ y: 125, height: 40 }, 20, 0, 4, 100)).toEqual({ y: 129, below: false, inside: true });
    expect(chipPlacement({ y: 126, height: 40 }, 20, 0, 4, 100)).toEqual({ y: 102, below: false });
  });
  it("OV-9 (#1502): while typing it never sits inside the box; with no room above it goes below the box and the bar", () => {
    const bar = { barBelow: true, barHeight: 36 };
    // Near the frame's top (where the name chip tucks inside): below the box, under the bar (8 px gap, 36 px bar).
    expect(chipPlacement({ y: 120, height: 40 }, 18, 0, 4, 100, bar)).toEqual({ y: 120 + 40 + 8 + 36 + 4, below: true });
    // The bar above (no room under the box): just below the box.
    expect(chipPlacement({ y: 120, height: 40 }, 18, 0, 4, 100, { barBelow: false, barHeight: 36 })).toEqual({ y: 164, below: true });
    // No room above inside the canvas: below the bar too.
    expect(chipPlacement({ y: 10, height: 20 }, 18, 0, 4, undefined, bar)).toEqual({ y: 78, below: true });
    // Room above, off the header lane: above the box, as for any selection.
    expect(chipPlacement({ y: 200, height: 40 }, 18, 0, 4, 100, bar)).toEqual({ y: 178, below: false });
  });
  it("OV-9 (#1502): a title near the frame's top keeps its chip off the text at every zoom from 40% to 400%", () => {
    const chipH = 18;
    // A 32 px tall title 24 px under the frame's top, the frame's top 60 px down the canvas.
    for (let zoom = 0.4; zoom <= 4.0001; zoom += 0.05) {
      const box = { y: 60 + 24 * zoom, height: 32 * zoom };
      const p = chipPlacement(box, chipH, 0, 4, 60, { barBelow: true, barHeight: 36 });
      expect(p.inside, `zoom ${zoom}`).toBeUndefined();
      const clear = p.y + chipH <= box.y || p.y >= box.y + box.height;
      expect(clear, `zoom ${zoom}: chip ${p.y}..${p.y + chipH} vs box ${box.y}..${box.y + box.height}`).toBe(true);
      // And never on the bar (8 px under the box, 36 px tall) nor in the header lane above the frame's top + 26.
      if (p.below) expect(p.y, `zoom ${zoom}`).toBeGreaterThanOrEqual(box.y + box.height + 8 + 36);
      else expect(box.y - 60, `zoom ${zoom}`).toBeGreaterThanOrEqual(26);
    }
  });
});
