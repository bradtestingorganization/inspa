import { describe, expect, it } from "vitest";
import {
  alignOf,
  barOptions,
  colourChange,
  colourChoices,
  currentColour,
  directionOf,
  elementKind,
  elementLabel,
  OVERLAY_CLEARANCE,
  placeBar,
  scaleBox,
  shortToken,
  stepChange,
  stepperValue,
  weightLabel,
  weightShort,
  type BarElement,
} from "./elementBarModel.js";

const TOKENS = [
  { name: "--space-1", value: "4px", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--radius-sm", value: "4px", file: "src/tokens.css" },
  { name: "--radius-md", value: "8px", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-danger", value: "#b42318", file: "src/tokens.css" },
  { name: "--color-alias", value: "var(--color-ink)", file: "src/tokens.css" },
  { name: "--font-size-md", value: "14px", file: "src/tokens.css" },
  { name: "--font-size-lg", value: "18px", file: "src/tokens.css" },
];

const el = (over: Partial<BarElement> = {}): BarElement => ({ tag: "div", component: "App", text: "", ...over });

describe("element kind", () => {
  it("text: a heading, a paragraph, a label, a plain button with text", () => {
    for (const tag of ["h1", "p", "label", "button", "span", "a"]) expect(elementKind(el({ tag, text: "Invoices" }), null), tag).toBe("text");
    // A text tag laid out as flex is still its text.
    expect(elementKind(el({ tag: "button", text: "Pay" }), { display: "inline-flex" })).toBe("text");
  });

  it("container: layout tags, and any flex or grid box", () => {
    for (const tag of ["div", "section", "aside", "main", "ul"]) expect(elementKind(el({ tag, text: "Lots of text inside" }), { display: "block" }), tag).toBe("container");
    expect(elementKind(el({ tag: "x-card" }), { display: "flex" })).toBe("container");
    expect(elementKind(el({ tag: "x-card" }), { display: "grid" })).toBe("container");
    expect(elementKind(el({ tag: "x-card" }), { display: "block" })).toBe("container");
    expect(elementKind(el({ tag: "x-tag", text: "New" }), { display: "inline" })).toBe("text");
    expect(elementKind(el({ tag: "p", text: " " }), null)).toBe("container");
  });

  it("image: img, svg, picture, or a url() background; before a component instance", () => {
    for (const tag of ["img", "svg", "picture", "IMG"]) expect(elementKind(el({ tag }), null), tag).toBe("image");
    expect(elementKind(el({ tag: "div" }), { "background-image": 'url("/hero.png")' })).toBe("image");
    expect(elementKind(el({ tag: "div" }), { "background-image": "linear-gradient(red, blue)" })).toBe("container");
    expect(elementKind(el({ tag: "img", usage: "src/App.tsx:9:9", component: "Avatar" }), null)).toBe("image");
  });

  it("component: an instance of a shared component (it has a call site)", () => {
    expect(elementKind(el({ tag: "button", text: "Pay", component: "Button", usage: "src/App.tsx:9:9" }), null)).toBe("component");
  });
});

describe("options per kind", () => {
  it("text: edit text (when it can), size, weight, colour, alignment", () => {
    expect(barOptions("text", null, { editText: true })).toEqual(["edit-text", "font-size", "weight", "color", "align"]);
    expect(barOptions("text", null)).toEqual(["font-size", "weight", "color", "align"]);
  });

  it("container: padding, gap only for flex or grid, radius, fill, direction only for flex", () => {
    expect(barOptions("container", { display: "block" })).toEqual(["padding", "radius", "fill"]);
    expect(barOptions("container", { display: "flex" })).toEqual(["padding", "gap", "radius", "fill", "direction"]);
    expect(barOptions("container", { display: "inline-grid" })).toEqual(["padding", "gap", "radius", "fill"]);
  });

  it("image: replace (when the picker can), fit, radius", () => {
    expect(barOptions("image", null, { replaceImage: true })).toEqual(["replace-image", "fit", "radius"]);
    expect(barOptions("image", null)).toEqual(["fit", "radius"]);
  });

  it("component: props, go to and edit component, each when it can; no Ask (the composer asks)", () => {
    expect(barOptions("component", null, { props: true, goToComponent: true, editComponent: true })).toEqual(["props", "go-to-component", "edit-component"]);
    expect(barOptions("component", null)).toEqual([]);
  });
});

describe("the changes the options make (the Design tab's)", () => {
  it("steps a token at a time from the current value, with the token named", () => {
    expect(stepChange("padding", { padding: "8px" }, TOKENS, 1)).toEqual({ prop: "padding", value: "var(--space-3)", token: "--space-3" });
    expect(stepChange("padding", { padding: "8px" }, TOKENS, -1)).toEqual({ prop: "padding", value: "var(--space-1)", token: "--space-1" });
    expect(stepChange("font-size", { "font-size": "14px" }, TOKENS, 1)).toEqual({ prop: "font-size", value: "var(--font-size-lg)", token: "--font-size-lg" });
    expect(stepChange("radius", { "border-radius": "0px" }, TOKENS, 1)).toEqual({ prop: "border-radius", value: "var(--radius-sm)", token: "--radius-sm" });
    expect(stepChange("gap", { gap: "normal" }, TOKENS, 1)).toMatchObject({ prop: "gap", token: "--space-1" });
  });

  it("is null at the end of the scale or with no tokens", () => {
    expect(stepChange("font-size", { "font-size": "18px" }, TOKENS, 1)).toBeNull();
    expect(stepChange("padding", { padding: "8px" }, [], 1)).toBeNull();
  });

  it("names the current token on a stepper, else the value", () => {
    expect(stepperValue("padding", { padding: "8px" }, TOKENS)).toBe("space-2");
    expect(stepperValue("font-size", { "font-size": "13px" }, TOKENS)).toBe("13px");
    expect(stepperValue("gap", { gap: "normal" }, TOKENS)).toBe("–");
    expect(["space-2", "font-size-lg", "radius-md", "13px", "color-ink"].map(shortToken)).toEqual(["2", "lg", "md", "13px", "color-ink"]);
  });

  it("offers the project's colour tokens (not aliases) and knows the current one", () => {
    expect(colourChoices(TOKENS).map((t) => t.name)).toEqual(["--color-ink", "--color-danger"]);
    expect(currentColour("color", { color: "rgb(14, 15, 18)" }, TOKENS)?.name).toBe("--color-ink");
    expect(colourChange("background-color", "--color-danger")).toEqual({ prop: "background-color", value: "var(--color-danger)", token: "--color-danger" });
  });

  it("reads weight, alignment and direction", () => {
    expect(weightLabel("700")).toBe("Bold");
    expect(weightLabel("normal")).toBe("Regular");
    expect(weightLabel("300")).toBe("300");
    expect(weightShort("bold")).toBe("700");
    expect(weightShort(" 600 ")).toBe("600");
    expect(weightShort(undefined)).toBe("–");
    expect(alignOf({ "text-align": "start" })).toBe("left");
    expect(alignOf({ "text-align": "center" })).toBe("center");
    expect(alignOf({ "text-align": "end" })).toBe("right");
    expect(alignOf(null)).toBeNull();
    expect(directionOf({ "flex-direction": "column-reverse" })).toBe("column");
    expect(directionOf({})).toBe("row");
  });

  it("names the element: <Component> for an instance, else the tag", () => {
    expect(elementLabel(el({ tag: "button", component: "Button", usage: "src/App.tsx:9:9" }))).toBe("<Button>");
    expect(elementLabel(el({ tag: "H1", component: "App" }))).toBe("h1");
  });
});

describe("placement", () => {
  const bar = { width: 200, height: 32 };
  const area = { width: 800, height: 600 };

  it("sits just above the element, left-aligned with it", () => {
    expect(placeBar({ x: 100, y: 200, width: 300, height: 40 }, bar, area)).toEqual({ x: 100, y: 160, side: "above" });
  });

  it("flips below when there is no room above, so it never covers the element", () => {
    const p = placeBar({ x: 100, y: 10, width: 300, height: 40 }, bar, area)!;
    expect(p.side).toBe("below");
    expect(p.y).toBe(58);
    expect(p.y).toBeGreaterThanOrEqual(10 + 40);
  });

  it("stays inside the frame horizontally", () => {
    expect(placeBar({ x: 700, y: 200, width: 80, height: 40 }, bar, area)!.x).toBe(596);
    expect(placeBar({ x: -50, y: 200, width: 80, height: 40 }, bar, area)!.x).toBe(4);
  });

  it("an element taller than the frame: the bar is clamped inside it", () => {
    const p = placeBar({ x: 0, y: 2, width: 800, height: 900 }, bar, area)!;
    expect(p.y).toBeGreaterThanOrEqual(4);
    expect(p.y + bar.height).toBeLessThanOrEqual(area.height);
  });

  it("is null when the element is out of view, and unclamped before the frame is measured", () => {
    expect(placeBar({ x: 0, y: -100, width: 100, height: 40 }, bar, area)).toBeNull();
    expect(placeBar({ x: 0, y: 700, width: 100, height: 40 }, bar, area)).toBeNull();
    expect(placeBar({ x: 1000, y: 200, width: 100, height: 40 }, bar, { width: 0, height: 0 })).toEqual({ x: 1000, y: 160, side: "above" });
  });

  it("keeps clear of the overlay's label above the element and its knobs below (never covers them)", () => {
    const clear = { above: 20, below: 12 };
    // Above: 200 − 20 (label strip) − 8 − 32.
    const p = placeBar({ x: 100, y: 200, width: 300, height: 40 }, bar, area, clear)!;
    expect(p).toEqual({ x: 100, y: 140, side: "above" });
    expect(p.y + bar.height).toBeLessThanOrEqual(200 - clear.above);
    // No room above for the label strip and the bar: below, past the knobs.
    const q = placeBar({ x: 100, y: 50, width: 300, height: 40 }, bar, area, clear)!;
    expect(q).toEqual({ x: 100, y: 110, side: "below" });
    expect(q.y).toBeGreaterThanOrEqual(50 + 40 + clear.below);
  });

  it("keeps the bar off the overlay's selection chip (20px, its top 24px above the box) at any zoom", () => {
    expect(OVERLAY_CLEARANCE.above).toBeGreaterThanOrEqual(28);
    const box = { x: 100, y: 200, width: 300, height: 40 };
    for (const zoom of [50, 100, 200]) {
      const s = zoom / 100;
      const p = placeBar(scaleBox(box, zoom), bar, area, { above: OVERLAY_CLEARANCE.above * s, below: OVERLAY_CLEARANCE.below * s })!;
      expect(p.side).toBe("above");
      // The bar's bottom is above the chip's top (24px above the box), with room to spare.
      expect(p.y + bar.height).toBeLessThanOrEqual((box.y - 24) * s - 4 * s);
    }
  });

  it("scales the element's box by the zoom", () => {
    expect(scaleBox({ x: 100, y: 50, width: 20, height: 10 }, 50)).toEqual({ x: 50, y: 25, width: 10, height: 5 });
  });
});
