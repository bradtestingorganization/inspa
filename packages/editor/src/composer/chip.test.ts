// T-CM-03 (master doc › V3-08 Composer, Anatomy › Selection chip): the chip names what the prompt targets: a component
// and its count ("StatusPill · 3"), a frame by its name (a frame root is the frame, never "App" or a tag), "1 mark" for
// sketches. Its glyph (◇ component, ▢ frame, ✎ marks) is its kind, drawn by CSS, so the words are only the name.
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { chipFor, chipsFor, isFrameRoot } from "./chip.js";
import type { PromptTarget } from "./Composer.js";

const INV = { id: "inv", name: "Invoices", w: 1280, h: 800 } as Frame;
const FRAMES = [INV];
const el = (name: string, isComponent: boolean, box = { x: 900, y: 200, width: 60, height: 20 }, src = `src/${name}.tsx:4:3`): PromptTarget => ({
  frameId: "inv",
  name,
  element: { src, name, isComponent, box },
});

describe("T-CM-03 the selection chip", () => {
  it("a component reads its name, several of one read its count", () => {
    expect(chipFor([el("StatusPill", true)], FRAMES)).toEqual({ label: "StatusPill", kind: "component" });
    const three = [el("StatusPill", true), el("StatusPill", true), el("StatusPill", true)];
    expect(chipFor(three, FRAMES)).toEqual({ label: "StatusPill · 3", kind: "component" });
  });

  it("a frame root is the frame, never App or a tag", () => {
    const root = el("App", true, { x: 0, y: 0, width: 1280, height: 800 });
    expect(isFrameRoot(root, INV)).toBe(true);
    expect(chipFor([root], FRAMES)).toEqual({ label: "Invoices", kind: "frame" });
    const body = el("div", false, { x: 0, y: 0, width: 1280, height: 1600 });
    expect(chipFor([body], FRAMES)).toEqual({ label: "Invoices", kind: "frame" });
    expect(chipFor([{ frameId: "inv", name: "Invoices" }], FRAMES)).toEqual({ label: "Invoices", kind: "frame" });
  });

  it("a plain element is never named by its tag: it reads as its screen", () => {
    expect(chipFor([el("td", false)], FRAMES)).toEqual({ label: "Invoices", kind: "frame" });
  });

  it("sketched marks read their count", () => {
    expect(chipFor([], FRAMES, 1)).toEqual({ label: "1 mark", kind: "marks" });
    expect(chipFor([], FRAMES, 3)).toEqual({ label: "3 marks", kind: "marks" });
    expect(chipFor([], FRAMES)).toBeNull();
  });

  it("mixed targets read how many there are; up to four keep a chip each", () => {
    expect(chipFor([el("StatusPill", true), el("Button", true)], FRAMES)).toEqual({ label: "2 elements", kind: "component" });
    expect(chipsFor([el("StatusPill", true), el("Button", true)], FRAMES).map((c) => c.label)).toEqual(["StatusPill", "Button"]);
    expect(chipsFor([el("StatusPill", true), el("StatusPill", true)], FRAMES).map((c) => c.label)).toEqual(["StatusPill · 2"]);
    expect(chipsFor([el("App", true, { x: 0, y: 0, width: 1280, height: 800 })], FRAMES).map((c) => c.label)).toEqual(["Invoices"]);
  });
});
