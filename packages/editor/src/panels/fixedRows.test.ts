import { describe, expect, it } from "vitest";
import { withHeld, type Held } from "./fixedRows.js";

// V3-06 MO-LS-12: a fixed Checks row stays where it was until its exit has played, even once the audit drops it.
describe("withHeld", () => {
  const key = (r: string) => r;
  const held = (entries: [string, number][]): Map<string, Held<string>> =>
    new Map(entries.map(([row, index]) => [row, { row, index, phase: "fixed" as const }]));

  it("draws today's rows when nothing is held", () => {
    expect(withHeld(["a", "b"], key, new Map())).toEqual(["a", "b"]);
  });
  it("keeps a held row the audit still lists where the audit has it", () => {
    expect(withHeld(["a", "b", "c"], key, held([["b", 1]]))).toEqual(["a", "b", "c"]);
  });
  it("puts a held row the audit dropped back at its old index", () => {
    expect(withHeld(["a", "c"], key, held([["b", 1]]))).toEqual(["a", "b", "c"]);
  });
  it("puts several back in order, and clamps past the end", () => {
    expect(
      withHeld(
        ["c"],
        key,
        held([
          ["a", 0],
          ["b", 1],
          ["z", 9],
        ]),
      ),
    ).toEqual(["a", "b", "c", "z"]);
  });
});
