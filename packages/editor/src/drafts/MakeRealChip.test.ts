import { describe, expect, it } from "vitest";
import { anchorFrom, linkedText } from "./MakeRealChip.js";

// Decisions › No git words: a draft's surfaces never say these.
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;

describe("Make it real's line once a draft is linked (FR-19, #722)", () => {
  it("says what moved: parts on the repo's components, parts kept as wireframe, context files", () => {
    expect(linkedText({ name: "ledgerly", swapped: 1, kept: 0, context: 1 })).toBe("Linked to ledgerly: 1 part uses its components, 1 context file moved");
    expect(linkedText({ name: "site", swapped: 3, kept: 2, context: 0 })).toBe("Linked to site: 3 parts use its components, 2 parts stay wireframe");
    expect(linkedText({ name: "site", swapped: 0, kept: 1, context: 2 })).toBe(
      "Linked to site: 0 parts use its components, 1 part stays wireframe, 2 context files moved",
    );
  });

  it("has no git words", () => {
    for (const r of [
      { name: "a", swapped: 1, kept: 1, context: 1 },
      { name: "a", swapped: 2, kept: 2, context: 2 },
    ])
      expect(linkedText(r)).not.toMatch(GIT_WORDS);
  });
});

describe("where the picker drops from (#722: the people island's Make it real)", () => {
  const chip = (anchor?: string) => ({ dataset: anchor === undefined ? {} : { anchor } }) as unknown as HTMLElement;

  it("is the pressing button's point when one is given, read once", () => {
    const el = chip("1334,52");
    expect(anchorFrom(el)).toEqual({ x: 1334, y: 52 });
    expect(anchorFrom(el)).toBeNull();
  });

  it("is the chip itself otherwise, or when the point is junk", () => {
    expect(anchorFrom(chip())).toBeNull();
    expect(anchorFrom(null)).toBeNull();
    expect(anchorFrom(chip("left,top"))).toBeNull();
  });
});
