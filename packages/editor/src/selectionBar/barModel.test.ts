import { describe, expect, it } from "vitest";
import {
  alignBoxes,
  controlsFor,
  isParentKey,
  kindOfElement,
  kindOfLayer,
  linkError,
  parentLabel,
  placeBar,
  placeTag,
  tabFrom,
  tagPlacement,
  textControl,
} from "./barModel.js";

const win = { w: 1000, h: 700 };
const bar = { w: 400, h: 36 };

describe("placeBar", () => {
  // V3-03 T-SEL-01: below by default; above only when below would cross the safe area's bottom; never on the header.
  it("T-SEL-01: sits 8px below the selection by default, centred", () => {
    const p = placeBar({ x: 300, y: 200, w: 200, h: 100 }, bar, win, 1);
    expect(p).toMatchObject({ x: 200, y: 308, below: true, clamped: false, visible: true });
    // At the window's top too (a frame's root under its header).
    expect(placeBar({ x: 300, y: 10, w: 200, h: 100 }, bar, win, 1)).toMatchObject({ y: 118, below: true });
  });
  it("T-SEL-01: goes above only when below would cross the safe area's bottom (and above fits)", () => {
    const safe = { top: 80, left: 76, right: 1364, bottom: 706 };
    const big = { w: 1440, h: 900 };
    expect(placeBar({ x: 300, y: 500, w: 200, h: 100 }, bar, big, 1, { safe })).toMatchObject({ y: 608, below: true });
    expect(placeBar({ x: 300, y: 600, w: 200, h: 100 }, bar, big, 1, { safe })).toMatchObject({ y: 556, below: false });
    // Without a safe area, the window less its edge is the limit.
    expect(placeBar({ x: 300, y: 600, w: 200, h: 80 }, bar, win, 1)).toMatchObject({ y: 556, below: false });
  });
  it("is centred and clamped inside the frame's visible box and the safe area", () => {
    const safe = { top: 80, left: 76, right: 1364, bottom: 806 };
    const big = { w: 1440, h: 900 };
    const frame = { x: 400, y: 120, w: 600, h: 400 };
    expect(placeBar({ x: 380, y: 200, w: 40, h: 20 }, bar, big, 1, { safe, frame })).toMatchObject({ x: 400, clamped: true });
    expect(placeBar({ x: 990, y: 200, w: 40, h: 20 }, bar, big, 1, { safe, frame })).toMatchObject({ x: 600, clamped: true });
    expect(placeBar({ x: 600, y: 200, w: 200, h: 20 }, bar, big, 1, { safe, frame })).toMatchObject({ x: 500, clamped: false });
    expect(placeBar({ x: 40, y: 200, w: 40, h: 20 }, bar, big, 1, { safe }).x).toBe(76);
  });
  it("T-SEL-01: never lands on the frame's header lane, even where it must go above", () => {
    const big = { w: 1000, h: 800 };
    const header = { x: 100, y: 152, w: 400, h: 24 };
    // A tall selection at the frame's top (180): below crosses the safe bottom, above (136 to 172) would cover the
    // header, so it stays on the selection's lower part, inside the safe area.
    const safe = { top: 80, left: 0, right: 1000, bottom: 500 };
    const q = placeBar({ x: 150, y: 180, w: 200, h: 380 }, bar, big, 1, { safe, header });
    expect(q.y + bar.h <= header.y || q.y >= header.y + header.h).toBe(true);
    expect(q.y + bar.h).toBeLessThanOrEqual(500);
  });
  it("slides in from the window edge instead of leaving it", () => {
    expect(placeBar({ x: -50, y: 300, w: 100, h: 50 }, bar, win, 1)).toMatchObject({ x: 8, clamped: true });
    expect(placeBar({ x: 950, y: 300, w: 100, h: 50 }, bar, win, 1)).toMatchObject({ x: 592, clamped: true });
  });
  it("stays on screen when there is no room below or above", () => {
    expect(placeBar({ x: 300, y: 10, w: 200, h: 900 }, bar, win, 1).y).toBe(656);
  });
  it("hides under 15% zoom", () => {
    expect(placeBar({ x: 0, y: 100, w: 10, h: 10 }, bar, win, 0.14).visible).toBe(false);
    expect(placeBar({ x: 0, y: 100, w: 10, h: 10 }, bar, win, 0.15).visible).toBe(true);
  });
  // V3-03 T-SEL-02: the name tab is fused to the ring's top-left, outside above it; inside (4 px down) when the ring's
  // top is within 26 px of its frame's top, so the header lane stays clear.
  it("T-SEL-02: the tab sits above the ring's top-left, and tucks inside near the frame's top", () => {
    expect(tagPlacement({ x: 5, y: 100, w: 10, h: 10 }, { h: 18 })).toEqual({ x: 5, y: 82, inside: false });
    expect(tagPlacement({ x: 5, y: 100, w: 10, h: 10 }, { h: 18 }, 60)).toEqual({ x: 5, y: 82, inside: false });
    expect(tagPlacement({ x: 5, y: 100, w: 10, h: 10 }, { h: 18 }, 75)).toEqual({ x: 5, y: 104, inside: true });
    expect(tagPlacement({ x: 5, y: 100, w: 10, h: 10 }, { h: 18 }, 100)).toEqual({ x: 5, y: 104, inside: true });
  });
});

describe("controlsFor", () => {
  it("gives what is on a page Ask, Comment, Lock and more: its style is the Design tab's", () => {
    expect(controlsFor("text", { hasParent: true, live: true })).toEqual(["ask", "comment", "lock", "more"]);
    expect(controlsFor("multi", { live: true })).toEqual(["count", "ask", "comment", "lock", "more"]);
  });
  it("gives a drawn layer its parent, never its own name, and ends Ask, Comment, Lock, more", () => {
    for (const k of ["text", "box", "component", "shape", "path"] as const) {
      const c = controlsFor(k, { hasParent: true });
      expect(c).toContain("parent");
      expect(c.slice(-4)).toEqual(["ask", "comment", "lock", "more"]);
      expect(c).not.toContain("name" as never);
    }
  });
  it("gives only text a type-style picker so non-text kinds never repeat the element's name", () => {
    expect(controlsFor("text")).toEqual(["style", "textColor", "bold", "italic", "underline", "link", "list", "align", "ask", "comment", "lock", "more"]);
    for (const k of ["box", "component", "shape", "path"] as const) {
      expect(controlsFor(k)).not.toContain("style");
    }
  });
  it("has no Select parent at the top level", () => {
    expect(controlsFor("box", { hasParent: false })).not.toContain("parent");
  });
  it("gives a box layout, radius and padding, and a component its variant instead of fill and layout", () => {
    expect(controlsFor("box")).toEqual(expect.arrayContaining(["fill", "layout", "radius", "padding"]));
    const c = controlsFor("component");
    expect(c).toContain("variant");
    expect(c).not.toContain("fill");
    expect(c).not.toContain("layout");
  });
  it("gives a shape fill, stroke and weight, radius for rectangles only, and a path boolean", () => {
    expect(controlsFor("shape")).not.toContain("radius");
    expect(controlsFor("shape", { hasParent: false, rectangle: true })).toContain("radius");
    expect(controlsFor("path")).toContain("boolean");
  });
  it("gives a group the count, Align, Stack and Wrap in frame, and no style picker", () => {
    expect(controlsFor("multi")).toEqual(["count", "alignMany", "stack", "wrap", "ask", "comment", "lock", "more"]);
  });
  it("gives all-like-this the count and Just this one, and text-editing Bold, Italic, Style and Done", () => {
    expect(controlsFor("component", { allLike: true })).toEqual(["likeCount", "justThisOne"]);
    expect(controlsFor("text", { editingText: true })).toEqual(["bold", "italic", "style", "done"]);
  });
});

describe("kinds", () => {
  it("reads a live element's kind", () => {
    expect(kindOfElement({ name: "h1", isComponent: false })).toBe("text");
    expect(kindOfElement({ name: "div", isComponent: false })).toBe("box");
    expect(kindOfElement({ name: "img", isComponent: false })).toBe("shape");
    expect(kindOfElement({ name: "Card", isComponent: true })).toBe("component");
    expect(kindOfElement({ name: "div", isComponent: false }, 3)).toBe("multi");
  });
  it("reads a drawn layer's kind", () => {
    expect(kindOfLayer({ kind: "text" })).toBe("text");
    expect(kindOfLayer({ kind: "frame" })).toBe("box");
    expect(kindOfLayer({ kind: "rect" })).toBe("shape");
    expect(kindOfLayer({ kind: "pencil" })).toBe("path");
    expect(kindOfLayer({ kind: "rect" }, 2)).toBe("multi");
  });
});

describe("text controls", () => {
  const ids = ["bold", "italic", "underline", "align", "link", "list"] as const;
  it("are all on for a drawn text layer, all off for a note", () => {
    for (const id of ids) {
      expect(textControl(id, { live: false, canWrite: true, layerKind: "text" }).enabled, id).toBe(true);
      expect(textControl(id, { live: false, canWrite: true, layerKind: "note" }).enabled, id).toBe(false);
    }
  });
  it("on a live element keep the inspector's write; Link and List say Edit in code", () => {
    for (const id of ["bold", "italic", "underline", "align"] as const) expect(textControl(id, { live: true, canWrite: true }).enabled).toBe(true);
    expect(textControl("bold", { live: true, canWrite: false }).enabled).toBe(false);
    for (const id of ["link", "list"] as const) expect(textControl(id, { live: true, canWrite: true })).toEqual({ enabled: false, why: "Edit in code" });
  });
  it("validates a link target; empty removes the link", () => {
    expect(linkError("")).toBeNull();
    expect(linkError("https://inspa.dev/a")).toBeNull();
    expect(linkError("mailto:a@b.co")).toBeNull();
    expect(linkError("/pricing")).toBeNull();
    expect(linkError("javascript:alert(1)")).not.toBeNull();
    expect(linkError("inspa.dev")).not.toBeNull();
  });
});

describe("keys and words", () => {
  it("⇧↑ is the parent key, nothing else is", () => {
    const k = { key: "ArrowUp", metaKey: false, ctrlKey: false, altKey: false, shiftKey: true };
    expect(isParentKey(k)).toBe(true);
    expect(isParentKey({ ...k, shiftKey: false })).toBe(false);
    expect(isParentKey({ ...k, metaKey: true })).toBe(false);
  });
  it("labels the parent button", () => expect(parentLabel("Card")).toBe("↑ Card"));
  it("Tab walks the bar and leaves at its ends", () => {
    expect(tabFrom(0, 3, false)).toBe(1);
    expect(tabFrom(2, 3, false)).toBeNull();
    expect(tabFrom(0, 3, true)).toBeNull();
  });
  it("aligns a group inside its bounds", () => {
    const b = [
      { id: "a", x: 0, y: 0, w: 10, h: 10 },
      { id: "b", x: 20, y: 30, w: 40, h: 10 },
    ];
    expect(alignBoxes(b, "right").get("a")).toEqual({ x: 50, y: 0 });
    expect(alignBoxes(b, "vcenter").get("a")).toEqual({ x: 0, y: 15 });
    expect(alignBoxes(b.slice(0, 1), "left").size).toBe(0);
  });
});

describe("placeTag (#1793: the one tab rule, off the header and off the element's own text)", () => {
  const tag = { w: 90, h: 18 };
  it("sits outside above the ring away from the frame's top", () => {
    expect(placeTag({ x: 100, y: 300, w: 400, h: 60 }, tag, { frameTop: 100 })).toEqual({ x: 100, y: 278, side: "above" });
  });
  it("at the canvas's top edge, with no room above, goes below the ring", () => {
    expect(placeTag({ x: 100, y: 6, w: 400, h: 60 }, tag, { top: 0 })).toEqual({ x: 100, y: 70, side: "below" });
  });
  it("near the frame header with no text under the corner: inside the top-left, off the header lane", () => {
    const p = placeTag({ x: 100, y: 110, w: 400, h: 80 }, tag, { frameTop: 100, text: [{ x: 120, y: 150, w: 80, h: 20 }] });
    expect(p).toEqual({ x: 100, y: 114, side: "inside" });
  });
  it("never covers the element's first text line: PageHeader's 'Invoices' heading and 'New invoice' button", () => {
    const heading = { x: 112, y: 112, w: 120, h: 24 };
    const button = { x: 400, y: 112, w: 90, h: 28 };
    const p = placeTag({ x: 100, y: 100, w: 400, h: 60 }, tag, { frameTop: 100, text: [heading, button] });
    expect(p.side).toBe("below");
    expect(p.y).toBe(164);
  });
  it("prefers the top-right inside corner when only the left has text", () => {
    const p = placeTag({ x: 100, y: 100, w: 400, h: 60 }, tag, { frameTop: 100, text: [{ x: 112, y: 112, w: 120, h: 24 }] });
    expect(p).toEqual({ x: 406, y: 104, side: "inside-right" });
  });
  it("below the ring, it steps under the selection bar instead of landing on it", () => {
    const bar = { x: 120, y: 168, w: 240, h: 36 };
    const p = placeTag({ x: 100, y: 100, w: 400, h: 60 }, tag, { frameTop: 100, text: [{ x: 100, y: 100, w: 400, h: 60 }], bar });
    expect(p).toEqual({ x: 100, y: 208, side: "below" });
  });
  it("a small element too narrow for the right corner, text inside, room below: below", () => {
    const p = placeTag({ x: 100, y: 102, w: 60, h: 20 }, tag, { frameTop: 100, text: [{ x: 104, y: 104, w: 52, h: 16 }], bottom: 800 });
    expect(p).toEqual({ x: 100, y: 126, side: "below" });
  });
  it("no room below on screen: falls back inside the top-left (still off the header)", () => {
    const p = placeTag({ x: 100, y: 100, w: 400, h: 60 }, tag, { frameTop: 100, text: [{ x: 100, y: 100, w: 400, h: 60 }], bottom: 170 });
    expect(p.side).toBe("inside");
  });
  it("a frame's root keeps its tab inside the top-left (T-SEL-06)", () => {
    const p = placeTag({ x: 100, y: 100, w: 800, h: 600 }, tag, { frameTop: 100, root: true, text: [{ x: 100, y: 100, w: 200, h: 40 }] });
    expect(p).toEqual({ x: 100, y: 104, side: "inside" });
  });
  it("tagPlacement (drawn layers) shares the rule: tucked near the frame's top, off the text", () => {
    expect(tagPlacement({ x: 10, y: 50, w: 200, h: 40 }, { h: 18 })).toEqual({ x: 10, y: 32, inside: false });
    const q = tagPlacement({ x: 10, y: 50, w: 200, h: 40 }, { h: 18, w: 60 }, 40, { text: [{ x: 10, y: 50, w: 80, h: 30 }] });
    expect(q).toEqual({ x: 146, y: 54, inside: true });
  });
});

describe("placeBar keeps a drawn mark's bar off every frame's name strip (#1793)", () => {
  const win = { w: 1400, h: 900 };
  const bar = { w: 200, h: 36 };
  it("a mark just above a frame: below would land on the frame's name strip, so the bar flips above", () => {
    const mark = { x: 300, y: 300, w: 100, h: 40 };
    const strip = { x: 200, y: 350, w: 600, h: 28 };
    const p = placeBar(mark, bar, win, 1, { headers: [strip] });
    expect(p.below).toBe(false);
    expect(p.y).toBe(300 - 8 - 36);
  });
  it("a strip elsewhere changes nothing: below as usual", () => {
    const p = placeBar({ x: 300, y: 300, w: 100, h: 40 }, bar, win, 1, { headers: [{ x: 900, y: 350, w: 300, h: 28 }] });
    expect(p).toMatchObject({ below: true, y: 348 });
  });
  it("no room above either: just under the strip, never on it", () => {
    const p = placeBar({ x: 300, y: 10, w: 100, h: 40 }, bar, win, 1, { headers: [{ x: 200, y: 58, w: 600, h: 28 }] });
    expect(p.below).toBe(true);
    expect(p.y).toBe(58 + 28 + 8);
  });
});
