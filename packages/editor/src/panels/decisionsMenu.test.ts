import type { Decision } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import type { DecisionLink } from "../stores.js";
import { decisionRowItems } from "./DecisionsPanel.js";

const pick: Decision = {
  id: "draft:empty-states",
  kind: "draft",
  name: "Empty states",
  who: { person: "Maya" },
  about: { screen: "/invoices" },
  chosen: { letter: "B", summary: "Friendly" },
  losers: [
    { letter: "A", summary: "Plain", reasons: [], lives: { kind: "draft", draft: "empty-states", letter: "A" } },
    { letter: "C", summary: "Loud", reasons: ["too loud"], lives: { kind: "explore-draft", id: "empty-c", session: "s1" } },
  ],
  criteria: [],
  votes: [],
  links: { draft: "empty-states", step: 4, session: "s1" },
};

describe("Decisions row menu (E12 SF-3)", () => {
  it("has the row's links and each losing option, in that order, and each opens what its button opens", () => {
    const opened: DecisionLink[] = [];
    const items = decisionRowItems(pick, (link) => opened.push(link));
    expect(items.map((i) => i.label)).toEqual(["Open the draft", "Open step 4", "Open option A", "Open option C"]);
    expect(items.map((i) => !!i.group)).toEqual([false, false, true, false]);
    for (const i of items) i.run?.();
    expect(opened).toEqual([
      { kind: "draft", draft: "empty-states" },
      { kind: "step", step: 4, session: "s1" },
      { kind: "draft", draft: "empty-states", letter: "A" },
      { kind: "explore-draft", id: "empty-c" },
    ]);
  });

  it("is empty with no host to open things, and never uses git words", () => {
    expect(decisionRowItems(pick)).toEqual([]);
    const labels = decisionRowItems(pick, () => {})
      .map((i) => i.label)
      .join(" ");
    expect(labels).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  });

  it("a pick with no links starts with its first loser, with no separator above it", () => {
    const bare = { ...pick, links: {}, losers: pick.losers.slice(0, 1) };
    const items = decisionRowItems(bare, () => {});
    expect(items.map((i) => [i.label, !!i.group])).toEqual([["Open option A", false]]);
  });
});
