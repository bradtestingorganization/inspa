import { describe, expect, it } from "vitest";
import type { Decision } from "@inspa/protocol";
import { onSystemText, optionName, whyRows } from "./HistoryPanel.js";

describe("a pick in the timeline shows options by name", () => {
  it("uses a short summary as the name, else the letter; long text never becomes a name", () => {
    expect(optionName({ letter: "B", summary: "Compact table" })).toBe("Compact table");
    expect(optionName({ letter: "C", summary: "Tighter rows with the amount column right-aligned and a sticky header for long lists" })).toBe("Option C");
    expect(optionName({ letter: "A", summary: "  " })).toBe("Option A");
  });
});

describe("a pick's Why view (#1196)", () => {
  const decision: Decision = {
    id: "pick:s1:plans",
    kind: "flow",
    name: "plans",
    who: {},
    about: {},
    chosen: { letter: "B", summary: "plans-b", why: "clearest plan cards", metrics: { onSystem: 1 } },
    losers: [
      { letter: "A", summary: "plans-a", reasons: ["too busy"], lives: { kind: "explore-draft", id: "plans-a", session: "s1" }, metrics: { onSystem: 0.5 } },
      { letter: "C", summary: "plans-c", reasons: [], lives: { kind: "explore-draft", id: "plans-c", session: "s1" } },
    ],
    criteria: ["scannable", "works on phone"],
    votes: [],
    links: { step: 3, session: "s1" },
  };

  it("lists the criteria, why the winner won, each loser's reasons and every option's on-system score", () => {
    expect(whyRows(decision).map((r) => [r.label, r.text, r.score])).toEqual([
      ["Judged on", "scannable, works on phone", null],
      ["B won", "clearest plan cards", "100% on-system"],
      ["A lost", "too busy", "50% on-system"],
      ["C lost", "No reason given", null],
    ]);
  });

  it("never calls an option with nothing to score 100% on-system", () => {
    expect(onSystemText(undefined)).toBeNull();
    expect(onSystemText({})).toBeNull();
    expect(onSystemText({ onSystem: 0.333 })).toBe("33% on-system");
  });

  it("says an option was thrown away, and keeps its reasons and score (DX-6)", () => {
    const thrown = {
      ...decision,
      losers: decision.losers.map((l) => ({
        ...l,
        lives: { kind: "thrown-away" as const, id: l.lives.kind === "explore-draft" ? l.lives.id : "x", session: "s1" },
      })),
    };
    expect(
      whyRows(thrown)
        .filter((r) => r.key.startsWith("lost-"))
        .map((r) => [r.label, r.text, r.score]),
    ).toEqual([
      ["A lost · thrown away", "too busy", "50% on-system"],
      ["C lost · thrown away", "No reason given", null],
    ]);
  });

  it("leaves out the criteria row when the pick had none", () => {
    expect(whyRows({ ...decision, criteria: [] })[0]!.label).toBe("B won");
  });
});
