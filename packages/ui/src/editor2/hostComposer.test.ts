// The composer's host (#609): what the agent reads after the prompt, CM-6's sketch marks as words.
import { describe, expect, it } from "vitest";
import type { SketchMark } from "@inspa/editor";
import { markLine, promptContext } from "./hostComposer.js";

const ring: SketchMark = {
  id: "m1",
  kind: "ring",
  frameId: "s2",
  points: [{ x: 1, y: 1 }],
  target: { src: "src/StatusPill.tsx:12:5", nth: 0, name: "StatusPill" },
};
const word: SketchMark = { id: "m2", kind: "word", frameId: "s2", points: [{ x: 3, y: 4 }], target: null, text: "louder" };

describe("promptContext", () => {
  it("names the screen and the mentions", () => {
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [{ kind: "token", id: "color.brand", label: "color.brand" }])).toBe(
      "Screen: Invoices (/invoices)\nContext: token color.brand",
    );
  });

  it("adds one line per sketch mark: what it is, what it is on and where that is written (CM-6)", () => {
    expect(markLine(ring)).toBe("Sketch: a ring on StatusPill (src/StatusPill.tsx:12:5)");
    expect(markLine(word)).toBe('Sketch: the word "louder"');
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [], [ring, word])).toBe(
      'Screen: Invoices (/invoices)\nSketch: a ring on StatusPill (src/StatusPill.tsx:12:5)\nSketch: the word "louder"',
    );
  });
});
