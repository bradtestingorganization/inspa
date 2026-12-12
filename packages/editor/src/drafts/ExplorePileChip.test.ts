import { describe, expect, it } from "vitest";
import { explorePileStore, pileLabel, setExplorePiles } from "./ExplorePileChip.js";

describe("explore pile chip (DX-8, #1313)", () => {
  it("names its count in plain words", () => {
    expect(pileLabel(1)).toBe("1 explore draft");
    expect(pileLabel(2)).toBe("2 explore drafts");
  });

  it("an unfolded pile that empties folds; one that stays stays open", () => {
    setExplorePiles({ f1: ["explore:a", "explore:c"] });
    explorePileStore.setState({ open: "f1" });
    setExplorePiles({ f1: ["explore:a"] });
    expect(explorePileStore.getState().open).toBe("f1");
    setExplorePiles({});
    expect(explorePileStore.getState()).toEqual({ piles: {}, open: null });
  });
});
