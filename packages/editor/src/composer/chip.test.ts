// T-CM-03 (master doc › V3-08 Composer, Anatomy › Selection chip): the chip names what the prompt targets: a component
// and its count ("StatusPill · 3"), a frame by its name (a frame root is the frame, never "App" or a tag), "1 mark" for
// sketches. Its glyph (◇ component, ▢ frame, ✎ marks) is its kind, drawn by CSS, so the words are only the name.
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { chipFor, chipsFor, focusLabel, isFrameRoot } from "./chip.js";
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

  it("one component selected reads the like-this count the selection bar shows (#1310, AU-2/AU-6)", () => {
    expect(chipsFor([el("StatusPill", true)], FRAMES, null, undefined, 3)).toEqual([{ label: "StatusPill · 3", kind: "component", indexes: [0] }]);
    expect(chipsFor([el("StatusPill", true)], FRAMES, null, undefined, 57)[0]!.label).toBe("StatusPill · 40+");
    // One of its kind, unknown, a plain element or a frame: no count.
    expect(chipsFor([el("StatusPill", true)], FRAMES, null, undefined, 1)[0]!.label).toBe("StatusPill");
    expect(chipsFor([el("StatusPill", true)], FRAMES)[0]!.label).toBe("StatusPill");
    expect(chipsFor([el("td", false)], FRAMES, null, undefined, 4)[0]!.label).toBe("Invoices");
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

// SR-3 (#1140): Focus = scope. The focused screen, as a whole-screen target, reads its route.
describe("focused screen chip", () => {
  const frames = [
    { id: "s2", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800 },
    { id: "d1", name: "Idea", route: "", draft: true, x: 0, y: 0, w: 400, h: 300 },
  ] as never;
  it("reads Name · /route only while that screen is focused", () => {
    expect(chipsFor([{ frameId: "s2", name: "Invoices" }], frames, "s2")[0]!.label).toBe("Invoices · /invoices");
    expect(chipsFor([{ frameId: "s2", name: "Invoices" }], frames, null)[0]!.label).toBe("Invoices");
    expect(focusLabel({ frameId: "d1", name: "Idea" }, frames, "d1")).toBeNull();
    // An element inside the focused screen keeps its own chip.
    const el = {
      frameId: "s2",
      name: "StatusPill",
      element: { src: "a.tsx:1:1", name: "StatusPill", isComponent: true, box: { x: 40, y: 40, width: 20, height: 10 } },
    };
    expect(chipsFor([el], frames, "s2")[0]!.label).toBe("StatusPill");
  });
});

describe("a shared section's chip (#1413, C07)", () => {
  it("reads the section, not its frame, though the header spans the frame's top", () => {
    const frames = [{ id: "p", name: "Pricing", route: "/pricing.html", x: 0, y: 0, w: 1280, h: 800, src: "x" }];
    const t = {
      frameId: "p",
      name: "site-header",
      section: "site-header",
      element: { src: "components/site-header.html:2:1", name: "header", isComponent: false, box: { x: 0, y: 0, width: 1280, height: 64 } },
    };
    expect(chipFor([t], frames)).toEqual({ label: "site-header", kind: "component" });
  });
});
