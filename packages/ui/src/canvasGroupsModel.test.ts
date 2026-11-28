import { describe, expect, it } from "vitest";
import { addToScratch, groupByKind, groupSub, sectionKind, sectionMembers } from "./canvasGroupsModel.js";
import { type ComponentNode, moveSection, parseDoc, type Screen, type Section, SECTION_PAD, sectionsOf, TITLE_BAR, type WorkspaceDoc } from "./canvasModel.js";
import { tidyCanvas } from "./canvasAutoLayout.js";
import type { ScratchItem } from "./scratchModel.js";

const scr = (id: string, route: string, x: number, y = 0, over: Partial<Screen> = {}): Screen => ({ id, route, viewport: "desktop", x, y, w: 1280, h: 800, ...over });
const doc = (screens: Screen[], more: Partial<WorkspaceDoc> = {}): WorkspaceDoc => ({ schemaVersion: 2, screens, ...more });
const node = (id: string, x: number, y: number): ComponentNode => ({ id, name: `C${id}`, file: `src/${id}.tsx`, x, y, w: 600, h: 300 });
const note = (id: string, x: number, y: number): ScratchItem => ({ id, kind: "note", x, y, w: 320, h: 220, text: "" });
const routes = [
  { path: "/invoices", dynamic: false },
  { path: "/invoices/new", dynamic: false },
  { path: "/customers", dynamic: false },
];

describe("groups with kinds (B2), on sections", () => {
  it("a section's kind is optional and saved; older layouts read as route areas", () => {
    const d = parseDoc({
      screens: [scr("a", "/", 0)],
      sections: [
        { id: "s1", name: "Scratch", kind: "scratch", x: 0, y: 0, w: 10, h: 10, screens: [] },
        { id: "s2", name: "Old", x: 0, y: 0, w: 10, h: 10, screens: ["a"] },
        { id: "s3", name: "Bad", kind: "weird", x: 0, y: 0, w: 10, h: 10, screens: [] },
      ],
    });
    expect(sectionsOf(d).map((s) => s.kind)).toEqual(["scratch", undefined, undefined]);
    expect(sectionsOf(d).map(sectionKind)).toEqual(["scratch", "pages", "pages"]);
  });

  it("counts what a group holds by kind, as the prototype's labels do", () => {
    const d = doc([scr("a", "/invoices", 0, 0, { states: ["empty", "loading"] }), scr("b", "/invoices/new", 1400), scr("c", "/x", 3000)], {
      scratch: [note("n1", 0, 2000), note("n2", 400, 2000), { id: "k1", kind: "sketch", x: 900, y: 2000, w: 1200, h: 760, marks: [] }],
    });
    expect(groupSub(d, "pages", { screens: ["a", "b"], components: [], scratch: [] })).toBe("2 screens · 2 states");
    expect(groupSub(d, "pages", { screens: ["c"], components: [], scratch: [] })).toBe("1 screen");
    expect(groupSub(d, "system", { screens: [], components: ["c1"], scratch: [] })).toBe("1 component · from your code");
    expect(groupSub(d, "scratch", { screens: [], components: [], scratch: ["n1", "n2", "k1"] })).toBe("2 notes · 1 sketch");
    expect(groupSub(d, "pages", { screens: [], components: [], scratch: [] })).toBe("empty");
  });

  it("an older Scratch section's notes are the ones inside its box (migration); they move with it, and Tidy keeps it", () => {
    const d = parseDoc(doc([scr("a", "/", 0)], { sections: [{ id: "s1", name: "Scratch", kind: "scratch", x: 0, y: 1000, w: 1000, h: 500, screens: [] }], scratch: [note("n1", 100, 1100), note("n2", 5000, 5000)] }));
    const sec = sectionsOf(d)[0]!;
    expect(sec.scratch).toEqual(["n1"]);
    expect(sectionMembers(d, sec)).toEqual({ screens: [], components: [], scratch: ["n1"] });
    const moved = moveSection(d, "s1", 50, 50);
    expect(moved.scratch!.map((i) => [i.x, i.y])).toEqual([
      [150, 1150],
      [5000, 5000],
    ]);
    expect(sectionsOf(tidyCanvas(d, routes)).map((s) => s.id)).toContain("s1");
  });

  it("a note added from the tools goes in the Scratch section: made around it, then beside its notes, hugging them", () => {
    const one = addToScratch(doc([scr("a", "/", 0)], { scratch: [note("n1", 2000, 0)] }), "n1");
    const sec = sectionsOf(one)[0]!;
    expect(sec).toMatchObject({ name: "Scratch", kind: "scratch", hug: true, scratch: ["n1"], x: 2000 - SECTION_PAD, y: -SECTION_PAD, w: 320 + SECTION_PAD * 2, h: 220 + SECTION_PAD * 2 });
    const two = addToScratch({ ...one, scratch: [...one.scratch!, note("n2", 9000, 9000)] }, "n2");
    const n2 = two.scratch!.find((i) => i.id === "n2")!;
    // To the right of n1, top-aligned, inside the section, which grew to hold it.
    expect(n2.y).toBe(0);
    expect(n2.x).toBeGreaterThan(2000 + 320);
    const grown = sectionsOf(two)[0]!;
    expect(grown.scratch).toEqual(["n1", "n2"]);
    expect(grown.x + grown.w).toBe(n2.x + n2.w + SECTION_PAD);
    // Already in a section: nothing to do.
    expect(addToScratch(two, "n2")).toBe(two);
  });

  it("Group by kind makes every group a real section and lays them out: route areas in route order, System, then Scratch underneath", () => {
    const d = doc([scr("c", "/customers", 0), scr("b", "/invoices/new", 0, 2000), scr("a", "/invoices", 5000, 5000)], {
      components: [node("c1", -3000, 0)],
      scratch: [note("n1", -4000, -4000), { id: "k1", kind: "sketch", x: 9000, y: 9000, w: 1200, h: 760, name: "Sketch 1", marks: [] }],
    });
    const next = groupByKind(d, routes);
    const secs = sectionsOf(next);
    expect(secs.map((s) => [s.name, s.kind, s.screens, s.components ?? [], s.scratch ?? []])).toEqual([
      ["Invoices", "pages", ["b", "a"], [], []],
      ["Customers", "pages", ["c"], [], []],
      ["System", "system", [], ["c1"], []],
      ["Scratch", "scratch", [], [], ["n1", "k1"]],
    ]);
    // Invoices' screens are lined up in route order, side by side.
    const at = (id: string) => next.screens.find((s) => s.id === id)!;
    expect(at("a").y).toBe(at("b").y);
    expect(at("b").x).toBeGreaterThan(at("a").x);
    // Scratch sits under everything else, and its section hugs its items.
    const bottom = Math.max(...secs.filter((s) => s.kind !== "scratch").map((s) => s.y + s.h));
    expect(Math.min(...next.scratch!.map((i) => i.y - TITLE_BAR))).toBeGreaterThan(bottom);
    const scratchSec = secs.find((s) => s.kind === "scratch")!;
    expect(scratchSec.hug).toBe(true);
    expect(scratchSec.y).toBe(Math.min(...next.scratch!.map((i) => (i.kind === "sketch" ? i.y - TITLE_BAR : i.y))) - SECTION_PAD);
    // Running it again changes nothing.
    expect(groupByKind(next, routes)).toEqual(next);
  });

  it("Group by kind keeps a section the designer made, and puts a loose screen of its route area in it", () => {
    const d = doc([scr("a", "/invoices", 0), scr("b", "/invoices/new", 5000)], {
      sections: [{ id: "sec9", name: "Invoices", x: -80, y: -120, w: 1440, h: 960, screens: ["a"] } satisfies Section],
    });
    const next = groupByKind(d, routes);
    expect(sectionsOf(next).map((s) => [s.id, s.screens, s.kind])).toEqual([["sec9", ["a", "b"], undefined]]);
  });
});
