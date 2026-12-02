// T-SF-05 (master doc › V3-11 Surfaces, SF-2 menus): type-ahead jumps to the first row starting with the typed letters
// (a 500 ms buffer), ↑ ↓ wrap, and rows that can't act are skipped.
import { describe, expect, it } from "vitest";
import { submenuItems, stepEnabled, TYPE_AHEAD_MS, typeAhead } from "./menu.js";

const ROWS = ["Focus screen", "Spread states", "Reload", "Remove from canvas", "Rename"];

describe("T-SF-05: menu keys (V3-11 SF-2)", () => {
  it("type-ahead: 'R' then 'e' within 500 ms finds Reload; a pause starts over", () => {
    expect(TYPE_AHEAD_MS).toBe(500);
    let s = typeAhead(ROWS, { buffer: "", at: 0 }, "r", 1000, 0);
    expect(s.index).toBe(2);
    s = typeAhead(ROWS, s, "e", 1200, s.index);
    expect(s).toMatchObject({ index: 2, buffer: "re" });
    s = typeAhead(ROWS, s, "n", 1300, s.index);
    expect(s).toMatchObject({ index: 4, buffer: "ren" });
    // 600 ms later the buffer is gone: "s" alone finds Spread states.
    s = typeAhead(ROWS, s, "s", 1900, s.index);
    expect(s).toMatchObject({ index: 1, buffer: "s" });
  });

  it("type-ahead: a repeated single letter cycles through the rows that start with it", () => {
    let s = typeAhead(ROWS, { buffer: "", at: 0 }, "r", 1000, 0);
    expect(s.index).toBe(2);
    s = typeAhead(ROWS, s, "r", 1100, s.index);
    expect(s.index).toBe(3);
    s = typeAhead(ROWS, s, "r", 1200, s.index);
    expect(s.index).toBe(4);
    s = typeAhead(ROWS, s, "r", 1300, s.index);
    expect(s.index).toBe(2);
  });

  it("type-ahead finds nothing: the highlight stays", () => {
    expect(typeAhead(ROWS, { buffer: "", at: 0 }, "z", 1000, 3).index).toBe(3);
  });

  it("↑ ↓ wrap and skip rows that can't act", () => {
    const enabled = [true, false, true, false, true];
    expect(stepEnabled(enabled, 0, 1)).toBe(2);
    expect(stepEnabled(enabled, 2, 1)).toBe(4);
    expect(stepEnabled(enabled, 4, 1)).toBe(0);
    expect(stepEnabled(enabled, 0, -1)).toBe(4);
    expect(stepEnabled(enabled, -1, 1)).toBe(0);
    expect(stepEnabled([false, false], 0, 1)).toBe(-1);
  });

  it("MO-SF-3: returns submenu items when a parent row defines runnable children", () => {
    const parent = {
      id: "align",
      label: "Align",
      children: [
        { id: "left", label: "Left", run: () => undefined },
        { id: "missing", label: "Disabled" },
      ],
    };
    expect(submenuItems(parent).map((x) => x.id)).toEqual(["left"]);
  });
});
