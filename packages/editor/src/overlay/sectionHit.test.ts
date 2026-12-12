import type { MarkBox } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import type { SharedSection } from "../doc.js";
import { buildTree, hitTest, refOf } from "./hit.js";
import { sectionHit, sectionRootIn } from "./sectionHit.js";
import { chipText } from "./selection.js";

const box = (src: string, x: number, y: number, width: number, height: number, tag = "div"): MarkBox => ({ src, tag, x, y, width, height });
const sec = (name: string, pages = ["index.html", "pricing.html"]): SharedSection => ({
  name,
  file: `components/${name}.html`,
  pages,
  label: `${pages.length} pages`,
});

// pricing.html: <body> holds the included header (its <header>, nav, a link, and a nested button partial), then the page's own main.
const PRICING: MarkBox[] = [
  box("pricing.html:5:1", 0, 0, 1000, 800, "body"),
  box("components/site-header.html:1:1", 0, 0, 1000, 64, "header"),
  box("components/site-header.html:3:3", 20, 10, 400, 40, "nav"),
  box("components/site-header.html:4:5", 30, 15, 80, 30, "a"),
  box("components/button.html:1:1", 800, 12, 120, 40, "a"),
  box("pricing.html:9:3", 0, 64, 1000, 700, "main"),
];
const SECTIONS = [sec("site-header"), sec("button", ["index.html"])];

describe("selecting a shared section (#1413, C07)", () => {
  const tree = buildTree(PRICING);

  it("resolves a press inside an included partial to the section's root", () => {
    const hit = hitTest(tree, 40, 20)!;
    expect(hit.box.tag).toBe("a");
    const r = sectionHit(tree, hit.i, SECTIONS)!;
    expect(r.section.name).toBe("site-header");
    expect(tree.nodes[r.i]!.box.tag).toBe("header");
  });

  it("a nested partial is its own section", () => {
    const hit = hitTest(tree, 850, 20)!;
    const r = sectionHit(tree, hit.i, SECTIONS)!;
    expect(r.section.name).toBe("button");
    expect(tree.nodes[r.i]!.box.src).toBe("components/button.html:1:1");
  });

  it("leaves the page's own markup alone, and a project with no sections", () => {
    expect(sectionHit(tree, hitTest(tree, 500, 400)!.i, SECTIONS)).toBeNull();
    expect(sectionHit(tree, hitTest(tree, 40, 20)!.i, undefined)).toBeNull();
    expect(sectionHit(tree, hitTest(tree, 40, 20)!.i, [])).toBeNull();
  });

  it("the chip reads <site-header>", () => {
    const r = sectionHit(tree, hitTest(tree, 40, 20)!.i, SECTIONS)!;
    expect(chipText([{ ...refOf("pricing", tree, r.i), section: r.section.name }])).toBe("<site-header>");
  });

  it("finds the root of a section's first use on the page, for a Screens row's click", () => {
    expect(sectionRootIn(tree, sec("site-header"))).toBe(1);
    expect(sectionRootIn(tree, sec("button", ["index.html"]))).toBe(4);
    expect(sectionRootIn(tree, sec("site-footer"))).toBeNull();
    // Used twice: the first use, in page order.
    const twice = buildTree([
      box("index.html:1:1", 0, 0, 1000, 800, "body"),
      box("components/card.html:1:1", 0, 100, 300, 200),
      box("components/card.html:2:3", 10, 110, 200, 30, "h3"),
      box("components/card.html:1:1", 320, 100, 300, 200),
    ]);
    expect(sectionRootIn(twice, sec("card", ["index.html"]))).toBe(1);
    expect(sectionRootIn(buildTree([]), sec("card"))).toBeNull();
  });
});
