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
  tabFrom,
  tagPlacement,
  textControl,
} from "./barModel.js";

const win = { w: 1000, h: 700 };
const bar = { w: 400, h: 36 };

describe("placeBar", () => {
  it("sits 8px above the selection, centred", () => {
    const p = placeBar({ x: 300, y: 200, w: 200, h: 100 }, bar, win, 1);
    expect(p).toMatchObject({ x: 200, y: 156, below: false, clamped: false, visible: true });
  });
  it("flips below when there are fewer than 44px above", () => {
    expect(placeBar({ x: 300, y: 43, w: 200, h: 100 }, bar, win, 1)).toMatchObject({ y: 151, below: true });
    expect(placeBar({ x: 300, y: 44, w: 200, h: 100 }, bar, win, 1).below).toBe(false);
  });
  it("slides in from the window edge instead of leaving it", () => {
    expect(placeBar({ x: -50, y: 300, w: 100, h: 50 }, bar, win, 1)).toMatchObject({ x: 8, clamped: true });
    expect(placeBar({ x: 950, y: 300, w: 100, h: 50 }, bar, win, 1)).toMatchObject({ x: 592, clamped: true });
  });
  it("stays on screen when there is no room below either", () => {
    expect(placeBar({ x: 300, y: 10, w: 200, h: 900 }, bar, win, 1).y).toBe(656);
  });
  it("hides under 15% zoom", () => {
    expect(placeBar({ x: 0, y: 100, w: 10, h: 10 }, bar, win, 0.14).visible).toBe(false);
    expect(placeBar({ x: 0, y: 100, w: 10, h: 10 }, bar, win, 0.15).visible).toBe(true);
  });
  it("puts the name tag under the bar's side: on the edge, or above the selection when the bar is below", () => {
    expect(tagPlacement({ x: 5, y: 100, w: 10, h: 10 }, { h: 20 }, false)).toEqual({ x: 5, y: 100 });
    expect(tagPlacement({ x: 5, y: 100, w: 10, h: 10 }, { h: 20 }, true)).toEqual({ x: 5, y: 78 });
  });
});

describe("controlsFor", () => {
  it("starts with the style picker, then Select parent, and ends Lock, Comment, more; never Ask", () => {
    for (const k of ["text", "box", "component", "shape", "path"] as const) {
      const c = controlsFor(k, { hasParent: true });
      expect(c.slice(0, 2)).toEqual(["style", "parent"]);
      expect(c.slice(-3)).toEqual(["lock", "comment", "more"]);
      expect(c).not.toContain("ask" as never);
    }
  });
  it("has no Select parent at the top level", () => {
    expect(controlsFor("box", { hasParent: false })).not.toContain("parent");
  });
  it("gives text its type controls", () => {
    expect(controlsFor("text")).toEqual(["style", "textColor", "bold", "italic", "underline", "link", "list", "align", "lock", "comment", "more"]);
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
    expect(controlsFor("multi")).toEqual(["count", "alignMany", "stack", "wrap", "lock", "comment", "more"]);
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
