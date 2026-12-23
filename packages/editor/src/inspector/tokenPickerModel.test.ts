// IN-14 Token picker's logic (#547): search by name, value and nearness, groups, the suggestion for an off-token
// value, the raw and Propose rows, and the keyboard's moves.
import { describe, expect, it } from "vitest";
import { MIXED, type Token } from "./fieldModel.js";
import {
  colourDistance,
  isOwnValue,
  moveRow,
  moveSwatch,
  pickerModel,
  rowValue,
  searchTokens,
  startRow,
  suggestFor,
  swatchAt,
  swatchGrid,
} from "./tokenPickerModel.js";

const COLOUR: Token[] = [
  { name: "--color-danger", value: "#b42318", group: "Colour", uses: 3 },
  { name: "--color-danger-bg", value: "#fdeceb", group: "Colour", uses: 1 },
  { name: "--color-ok", value: "#1e7a4a", group: "Colour" },
  { name: "--surface", value: "#fbfaf6" },
];
const SPACE: Token[] = [
  { name: "--space-1", value: "4px" },
  { name: "--space-2", value: "8px" },
  { name: "--space-3", value: "12px" },
];

describe("searchTokens", () => {
  it("matches by name without the dashes, and by value", () => {
    expect(searchTokens(COLOUR, "dang").map((t) => t.name)).toEqual(["--color-danger", "--color-danger-bg"]);
    expect(searchTokens(COLOUR, "--color-ok").map((t) => t.name)).toEqual(["--color-ok"]);
    expect(searchTokens(COLOUR, "1e7a").map((t) => t.name)).toEqual(["--color-ok"]);
    expect(searchTokens(COLOUR, "")).toHaveLength(4);
  });
  it("orders by nearness for a length or a colour", () => {
    expect(searchTokens(SPACE, "9").map((t) => t.name)).toEqual(["--space-2", "--space-3", "--space-1"]);
    expect(searchTokens(SPACE, "11px")[0]!.name).toBe("--space-3");
    expect(searchTokens(COLOUR, "#b52418")[0]!.name).toBe("--color-danger");
  });
});

describe("suggestFor", () => {
  it("suggests the nearest token for an off-token value only", () => {
    expect(suggestFor({ raw: "9px" }, SPACE)?.name).toBe("--space-2");
    expect(suggestFor({ raw: "#b32218" }, COLOUR)?.name).toBe("--color-danger");
    expect(suggestFor({ raw: "8px" }, SPACE)).toBeNull();
    expect(suggestFor({ token: SPACE[0]! }, SPACE)).toBeNull();
    expect(suggestFor(MIXED, SPACE)).toBeNull();
    // Zero and transparent aren't off-token, so nothing is suggested for them.
    expect(suggestFor({ raw: "0px" }, SPACE)).toBeNull();
    expect(suggestFor({ raw: "rgba(0, 0, 0, 0)" }, COLOUR)).toBeNull();
  });
  it("measures colour distance", () => {
    expect(colourDistance("#000", "rgb(0, 0, 0)")).toBe(0);
    expect(colourDistance("#000", "red")).toBeNull();
  });
});

describe("pickerModel", () => {
  it("groups tokens, a token without one under the field's kind", () => {
    const m = pickerModel(COLOUR, { token: COLOUR[0]! }, "", "Surface");
    expect(m.groups.map((g) => [g.name, g.tokens.length])).toEqual([
      ["Colour", 3],
      ["Surface", 1],
    ]);
    expect(m.suggested).toBeNull();
    expect(m.raw).toBeNull();
    expect(m.rows.at(-1)).toEqual({ kind: "propose" });
  });
  it("an off-token value: Suggested first, its raw value to keep", () => {
    const m = pickerModel(SPACE, { raw: "9px" }, "", "Space");
    expect(m.rows[0]).toMatchObject({ kind: "token", suggested: true, token: { name: "--space-2" } });
    expect(m.raw).toBe("9px");
    expect(m.rows.at(-2)).toEqual({ kind: "raw", value: "9px" });
  });
  it("a typed value is the raw value (a bare number in px)", () => {
    expect(pickerModel(SPACE, { token: SPACE[0]! }, "10", "Space").raw).toBe("10px");
    expect(pickerModel(COLOUR, { token: COLOUR[0]! }, "#123456", "Colour").raw).toBe("#123456");
  });
  it("a typed value is taken as typed, unless a token has it", () => {
    expect(isOwnValue(COLOUR, "#cc0000")).toBe(true);
    expect(isOwnValue(COLOUR, COLOUR[0]!.value)).toBe(false);
    expect(isOwnValue(SPACE, "9")).toBe(true);
    expect(isOwnValue(SPACE, "8")).toBe(false);
    expect(isOwnValue(COLOUR, "dang")).toBe(false);
  });
});

describe("keyboard", () => {
  const m = pickerModel(SPACE, { token: SPACE[1]! }, "", "Space");
  it("starts on the current token", () => {
    expect(startRow(m.rows, { token: SPACE[1]! })).toBe(1);
    expect(startRow(m.rows, MIXED)).toBe(0);
  });
  it("moves, holds at the ends and never lands on Propose", () => {
    expect(moveRow(m.rows, 0, -1)).toBe(0);
    expect(moveRow(m.rows, 1, 1)).toBe(2);
    expect(moveRow(m.rows, 2, 1)).toBe(2);
  });
  it("applies a token or a raw value, never Propose", () => {
    expect(rowValue(m.rows[0]!)).toEqual({ token: SPACE[0] });
    expect(rowValue({ kind: "raw", value: "9px" })).toEqual({ raw: "9px" });
    expect(rowValue({ kind: "propose" })).toBeNull();
  });
});

// T-INS-03 (master doc › V3-07 Inspector › Token picker): a colour field's tokens as swatches, 8 to a row; ← → move
// by 1, ↑ ↓ by a row of 8 (holding at the ends); a search filters the grid; ↵ gives the focused token.
describe("T-INS-03 swatch grid", () => {
  const MANY: Token[] = [
    ...["danger", "danger-bg", "danger-subtle"].map((n, i) => ({ name: `--color-${n}`, value: `#b4231${i}` })),
    ...Array.from({ length: 15 }, (_, i) => ({ name: `--color-ink-${i}`, value: `#1010${(10 + i).toString(16)}` })),
  ];
  it("lays the swatches out 8 to a row", () => {
    const g = swatchGrid(MANY, "");
    expect(g.rows.map((r) => r.length)).toEqual([8, 8, 2]);
    expect(g.flat).toHaveLength(18);
  });
  it("arrows move by 1 and by 8, and hold at the ends", () => {
    const n = 18;
    expect(moveSwatch(0, "ArrowRight", n)).toBe(1);
    expect(moveSwatch(1, "ArrowLeft", n)).toBe(0);
    expect(moveSwatch(0, "ArrowLeft", n)).toBe(0);
    expect(moveSwatch(2, "ArrowDown", n)).toBe(10);
    expect(moveSwatch(10, "ArrowUp", n)).toBe(2);
    expect(moveSwatch(2, "ArrowUp", n)).toBe(2);
    expect(moveSwatch(12, "ArrowDown", n)).toBe(17);
    expect(moveSwatch(17, "ArrowRight", n)).toBe(17);
    expect(moveSwatch(3, "Tab", n)).toBe(3);
  });
  it("filtering 'dang' keeps the danger tokens", () => {
    expect(swatchGrid(MANY, "dang").flat.map((t) => t.name)).toEqual(["--color-danger", "--color-danger-bg", "--color-danger-subtle"]);
  });
  it("↵ returns the focused token", () => {
    const g = swatchGrid(MANY, "dang");
    expect(swatchAt(g, moveSwatch(0, "ArrowRight", g.flat.length))?.name).toBe("--color-danger-bg");
    expect(swatchAt(g, 99)).toBeNull();
  });
});
