import { describe, expect, it } from "vitest";
import { onlyAddsClass, undoWords } from "./undo-words.js";

describe("undoWords: one hand edit undone under later ones", () => {
  it("takes one class out of a line a later edit also changed", () => {
    const [a, b, c] = ['<div className="p-4 bg-brand">', '<div className="p-4 bg-ink">', '<div className="p-4 bg-ink rounded-full">'];
    expect(undoWords(a, b, c)).toEqual({ text: '<div className="p-4 bg-brand rounded-full">', kept: false });
    expect(undoWords(b, c, c.replace("p-4", "p-6"))).toEqual({ text: '<div className="p-6 bg-ink">', kept: false });
  });

  it("keeps the class list an edit made while a later edit is in it", () => {
    expect(undoWords("<Button>", '<Button className="bg-ink">', '<Button className="bg-ink rounded-full">')).toEqual({
      text: '<Button className="rounded-full">',
      kept: true,
    });
  });

  it("keeps the rule an edit made while a later declaration is in it", () => {
    const rule = (d: string) => `.a {\n  gap: 4px;\n}\n\n.btn.b {\n${d}\n}\n`;
    expect(undoWords(".a {\n  gap: 4px;\n}\n", rule("  background: red;"), rule("  background: red;\n  border-radius: 8px;"))).toEqual({
      text: rule("  border-radius: 8px;"),
      kept: true,
    });
    expect(onlyAddsClass("<Button>Go</Button>", '<Button className="b">Go</Button>')).toBe(true);
    expect(onlyAddsClass("<Button>Go</Button>", '<Button className="b">Now</Button>')).toBe(false);
  });

  it("refuses when a later edit changed the same words", () => {
    expect(undoWords('className="bg-a"', 'className="bg-b"', 'className="bg-c"')).toBeNull();
  });
});
