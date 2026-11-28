/** Scratch on the canvas (Ink v8): notes, drafts, blocks and the Build prompt. */
import { describe, expect, it } from "vitest";
import { addBlock, addDraft, addNote, draftPrompt, parseScratch, removeBlock, removeItem, updateBlock, updateItem, withScratch } from "./scratchModel.js";

describe("scratchModel", () => {
  it("adds a note and a draft centred on a point, blocks stack top to bottom, and the prompt names them in order", () => {
    const n = addNote([], { x: 500, y: 300 });
    expect(n.items[0]).toMatchObject({ kind: "note", x: 340, y: 190, text: "" });
    const d = addDraft(n.items, { x: 0, y: 0 }, "Settings");
    let items = addBlock(addBlock(d.items, d.id, "Profile form"), d.id, "Save button");
    const blocks = items.find((i) => i.id === d.id)!.blocks!;
    expect(blocks[1]!.y).toBeGreaterThan(blocks[0]!.y);
    expect(draftPrompt(items.find((i) => i.id === d.id)!)).toBe("Settings: a new screen with, from top to bottom: Profile form; Save button. Use the app's existing components and tokens.");
    items = updateBlock(items, d.id, blocks[0]!.id, "Account form");
    items = removeBlock(items, d.id, blocks[1]!.id);
    items = updateItem(items, n.id, { text: "Finance wants the total first" });
    expect(draftPrompt(items.find((i) => i.id === d.id)!)).toContain("Account form.");
    expect(parseScratch(JSON.parse(JSON.stringify(items)))).toEqual(items);
    expect(removeItem(items, n.id)).toHaveLength(1);
    expect(withScratch({ schemaVersion: 2, screens: [], scratch: items }, [])).toEqual({ schemaVersion: 2, screens: [] });
  });

  it("drops what isn't a note, a draft, an image or a sketch", () => {
    expect(parseScratch([{ id: "a", kind: "doodle", x: 0, y: 0, w: 1, h: 1 }, null, { id: "b", kind: "note", x: 0, y: 0, w: 1 }])).toEqual([]);
  });

  it("reads a sketch (H3) with its well-formed marks; an older layout without marks reads as an empty sketch", () => {
    const [s, t] = parseScratch([
      {
        id: "k1",
        kind: "sketch",
        x: 10,
        y: 20,
        w: 1200,
        h: 760,
        name: "Settings",
        marks: [
          { kind: "box", x: 40, y: 40, w: 300, h: 100 },
          { kind: "pen", points: [{ x: 1, y: 1 }] },
          { kind: "note", at: { x: 50, y: 50 }, text: "  table " },
          { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: "x" } },
          { kind: "note", at: { x: 1, y: 1 }, text: "" },
        ],
      },
      { id: "k2", kind: "sketch", x: 0, y: 0, w: 1200, h: 760 },
    ]);
    expect(s).toEqual({ id: "k1", kind: "sketch", x: 10, y: 20, w: 1200, h: 760, name: "Settings", marks: [{ kind: "box", x: 40, y: 40, w: 300, h: 100 }, { kind: "note", at: { x: 50, y: 50 }, text: "table" }] });
    expect(t).toEqual({ id: "k2", kind: "sketch", x: 0, y: 0, w: 1200, h: 760, name: "Sketch", marks: [] });
  });
});
