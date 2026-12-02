import { describe, expect, it } from "vitest";
import { optionName } from "./HistoryPanel.js";

describe("a pick in the timeline shows options by name", () => {
  it("uses a short summary as the name, else the letter; long text never becomes a name", () => {
    expect(optionName({ letter: "B", summary: "Compact table" })).toBe("Compact table");
    expect(optionName({ letter: "C", summary: "Tighter rows with the amount column right-aligned and a sticky header for long lists" })).toBe("Option C");
    expect(optionName({ letter: "A", summary: "  " })).toBe("Option A");
  });
});
