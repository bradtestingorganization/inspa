/** The section model (canvasModel.ts, the Canvas grouping docs page): drop to join, drag out to leave, hug or grow, resize, move. */
import { describe, expect, it } from "vitest";
import { removeSectionAndScreens } from "./canvasAutoLayout.js";
import {
  createSection,
  drawSection,
  dropTargets,
  fitSection,
  layoutSections,
  MIN_SECTION,
  moveItems,
  moveScreens,
  moveSection,
  parseDoc,
  putInSection,
  removeSection,
  resizeSection,
  type Screen,
  type Section,
  SECTION_PAD,
  sectionOf,
  sectionsOf,
  scratchSectionOf,
  TITLE_BAR,
  type WorkspaceDoc,
} from "./canvasModel.js";
import type { ScratchItem } from "./scratchModel.js";

const scr = (id: string, x: number, y = 0): Screen => ({ id, route: `/${id}`, viewport: "desktop", x, y, w: 1000, h: 600 });
const note = (id: string, x: number, y: number): ScratchItem => ({ id, kind: "note", x, y, w: 300, h: 200, text: "" });
const sec = (id: string): ((d: WorkspaceDoc) => Section) => (d) => sectionsOf(d).find((s) => s.id === id)!;
/** a and b side by side, c far to the right. */
const base = (): WorkspaceDoc => ({ schemaVersion: 2, screens: [scr("a", 0), scr("b", 1200), scr("c", 6000)] });

describe("sections: wrap, hug and the drop rule", () => {
  it("Wrap in section hugs the selection with SECTION_PAD and takes in what no section holds inside it", () => {
    const d: WorkspaceDoc = { ...base(), screens: [...base().screens, scr("m", 600, 1000)], scratch: [note("n1", 500, 300)] };
    const { doc, id } = createSection(d, ["a", "b"], "Pair");
    const s = sec(id)(doc);
    expect(s).toMatchObject({ name: "Pair", hug: true, screens: ["a", "b"], scratch: ["n1"] });
    expect(s).toMatchObject({ x: -SECTION_PAD, y: -TITLE_BAR - SECTION_PAD, w: 2200 + SECTION_PAD * 2, h: 600 + TITLE_BAR + SECTION_PAD * 2 });
    // m's centre is below the box: not taken in.
    expect(sectionOf(doc, "m")).toBeUndefined();
  });

  it("a screen dropped with its centre inside joins; dragged out it leaves, and a hugging section shrinks back", () => {
    const { doc, id } = createSection(base(), ["a", "b"]);
    const before = sec(id)(doc);
    // c dropped next to b, inside the box: it joins and the section grows to hold it.
    const joined = moveScreens(doc, ["c"], 1600 - 6000, 0);
    expect(sectionOf(joined, "c")?.id).toBe(id);
    expect(sec(id)(joined).w).toBe(1600 + 1000 + SECTION_PAD * 2);
    // b dragged far away: it leaves, the section hugs a and c only.
    const out = moveScreens(joined, ["b"], 0, 5000);
    expect(sectionOf(out, "b")).toBeUndefined();
    expect(sec(id)(out).screens).toEqual(["a", "c"]);
    expect(sec(id)(out).h).toBe(before.h);
  });

  it("while dragging inside, a hugging box follows the item; once its centre crosses the box's edge it is out", () => {
    const { doc, id } = createSection(base(), ["a", "b"]);
    const box = sec(id)(doc);
    // b dragged 400px right: its centre (2100) is still inside the box (to 2280): it stays, the box grows with it.
    const nudged = moveScreens(doc, ["b"], 400, 0);
    expect(sectionOf(nudged, "b")?.id).toBe(id);
    expect(sec(id)(nudged).x + sec(id)(nudged).w).toBe(box.x + box.w + 400);
    // 700px right: its centre (2400) is past the edge: it is out, and the box hugs a alone.
    const out = moveScreens(doc, ["b"], 700, 0);
    expect(sectionOf(out, "b")).toBeUndefined();
    expect(sec(id)(out).w).toBe(1000 + SECTION_PAD * 2);
    // Both moved a little: both stay.
    const both = moveScreens(doc, ["a", "b"], 50, 20);
    expect(sec(id)(both).screens).toEqual(["a", "b"]);
    expect(sec(id)(both).x).toBe(50 - SECTION_PAD);
  });

  it("a section that is not hugging keeps its size and only grows", () => {
    const drawn = drawSection(base(), { x: -200, y: -200, w: 3000, h: 1200 });
    const s = sec(drawn.id)(drawn.doc);
    expect(s.hug).toBeUndefined();
    // a and b were inside: they joined. c was not.
    expect(s.screens).toEqual(["a", "b"]);
    expect([s.x, s.y, s.w, s.h]).toEqual([-200, -200, 3000, 1200]);
    // b leaves: the box stays as drawn.
    const out = moveScreens(drawn.doc, ["b"], 0, 4000);
    expect([sec(drawn.id)(out).w, sec(drawn.id)(out).h]).toEqual([3000, 1200]);
    // a dragged to the edge (centre still inside): the box grows to hold it with its padding.
    const edge = moveScreens(drawn.doc, ["a"], 2000, 0);
    expect(sectionOf(edge, "a")?.id).toBe(drawn.id);
    expect(sec(drawn.id)(edge).w).toBe(2000 + 1000 + SECTION_PAD + 200);
    // Fit to content: it hugs again.
    const fit = fitSection(out, drawn.id);
    expect(sec(drawn.id)(fit)).toMatchObject({ hug: true, x: -SECTION_PAD, w: 1000 + SECTION_PAD * 2 });
  });

  it("the Section tool's click makes at least MIN_SECTION, drawn from any corner", () => {
    const r = drawSection(base(), { x: 9000, y: 9000, w: -10, h: -10 });
    expect(sec(r.id)(r.doc)).toMatchObject({ x: 8990, y: 8990, w: MIN_SECTION.w, h: MIN_SECTION.h, screens: [] });
  });

  it("resizing never goes smaller than what it holds, stops hugging, and takes in what it now covers", () => {
    const { doc, id } = createSection(base(), ["a"]);
    const s = sec(id)(doc);
    // Dragged far inside from the right: clamped to a's box plus padding.
    const small = resizeSection(doc, id, { ...s, w: 10 });
    expect(sec(id)(small)).toMatchObject({ x: s.x, w: s.w });
    expect(sec(id)(small).hug).toBeUndefined();
    // Dragged out to cover b's centre: b joins.
    const big = resizeSection(doc, id, { ...s, w: 2000 });
    expect(sec(id)(big).screens).toEqual(["a", "b"]);
    // b's box then sticks out of 2000: the section grew to hold it.
    expect(sec(id)(big).x + sec(id)(big).w).toBe(2200 + SECTION_PAD);
  });

  it("moving a section moves everything it holds, and nothing else", () => {
    const d: WorkspaceDoc = { ...base(), scratch: [note("n1", 300, 200), note("n2", 9000, 9000)] };
    const { doc, id } = createSection(d, ["a", "b"]);
    const moved = moveSection(doc, id, 100.4, -50);
    expect(moved.screens.map((s) => [s.id, s.x, s.y])).toEqual([
      ["a", 100, -50],
      ["b", 1300, -50],
      ["c", 6000, 0],
    ]);
    expect(moved.scratch!.map((i) => [i.x, i.y])).toEqual([
      [400, 150],
      [9000, 9000],
    ]);
    expect(sec(id)(moved).x).toBe(sec(id)(doc).x + 100);
    expect(moveSection(doc, id, 0.2, 0)).toBe(doc);
  });

  it("notes follow the same rule: dropped in they join (any kind of section), dragged out they leave, the box hugs them live", () => {
    const d: WorkspaceDoc = { schemaVersion: 2, screens: [], scratch: [note("n1", 0, 0), note("n2", 400, 0), note("n3", 3000, 0)], sections: [{ id: "S", name: "Scratch", kind: "scratch", hug: true, x: 0, y: 0, w: 1, h: 1, screens: [], scratch: ["n1", "n2"] }] };
    const laid = layoutSections(d);
    expect(sec("S")(laid)).toMatchObject({ x: -SECTION_PAD, y: -SECTION_PAD, w: 700 + SECTION_PAD * 2, h: 200 + SECTION_PAD * 2 });
    // n2 dragged well to the right, its centre past the box's edge: it leaves, and the box hugs n1 alone.
    const far = moveItems(laid, { scratch: ["n2"] }, 2000, 0);
    expect(scratchSectionOf(far, "n2")).toBeUndefined();
    expect(sec("S")(far).w).toBe(300 + SECTION_PAD * 2);
    // n3 dropped onto n1: it joins, the box grows around it.
    const back = moveItems(far, { scratch: ["n3"] }, -3000 + 20, 100);
    expect(scratchSectionOf(back, "n3")?.id).toBe("S");
    expect(sec("S")(back).h).toBe(300 + SECTION_PAD * 2);
    // A note dropped in a screens section joins that one.
    const screens = createSection({ ...back, screens: [scr("a", 5000, 0)] }, ["a"]);
    const inPage = moveItems(screens.doc, { scratch: ["n2"] }, 5100 - 2400, 100);
    expect(scratchSectionOf(inPage, "n2")?.id).toBe(screens.id);
    expect(dropTargets(inPage, { scratch: ["n2"] })).toEqual([screens.id]);
  });

  it("the sidebar's drop puts screens in a section (beside what it holds) or takes them out (beside it)", () => {
    const { doc, id } = createSection(base(), ["a"]);
    const into = putInSection(doc, ["c"], id);
    expect(sectionOf(into, "c")?.id).toBe(id);
    const c = into.screens.find((s) => s.id === "c")!;
    expect([c.x, c.y]).toEqual([1000 + 120, 0]);
    const out = putInSection(into, ["c"], null);
    expect(sectionOf(out, "c")).toBeUndefined();
    const s = sec(id)(out);
    const c2 = out.screens.find((x) => x.id === "c")!;
    // Outside the section's box, which hugs a again.
    expect(c2.x >= s.x + s.w || c2.y - TITLE_BAR >= s.y + s.h || c2.x + c2.w <= s.x).toBe(true);
    expect(s.w).toBe(1000 + SECTION_PAD * 2);
    expect(putInSection(out, ["c"], null)).toBe(out);
  });

  it("Ungroup keeps what a section held; Delete removes it all", () => {
    const d: WorkspaceDoc = { ...base(), scratch: [note("n1", 300, 200)] };
    const { doc, id } = createSection(d, ["a", "b"]);
    const un = removeSection(doc, id);
    expect(un.screens).toHaveLength(3);
    expect(un.scratch).toHaveLength(1);
    const del = removeSectionAndScreens(doc, id);
    expect(del.screens.map((s) => s.id)).toEqual(["c"]);
    expect(del.scratch).toBeUndefined();
    expect(del.sections).toBeUndefined();
  });

  it("saved sections read back with their notes and hug, and stale or doubled ids are dropped", () => {
    const d = parseDoc({
      screens: [scr("a", 0)],
      scratch: [note("n1", 0, 0)],
      sections: [
        { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: ["a"], scratch: ["n1", "gone"], hug: true },
        { id: "s2", name: "Two", x: 0, y: 0, w: 10, h: 10, screens: ["a"], scratch: ["n1"], hug: "yes" },
      ],
    });
    expect(sectionsOf(d).map((s) => [s.screens, s.scratch, s.hug])).toEqual([
      [["a"], ["n1"], true],
      [[], undefined, undefined],
    ]);
  });
});
