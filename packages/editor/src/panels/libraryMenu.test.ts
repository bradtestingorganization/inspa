import { describe, expect, it } from "vitest";
import { menuItems, registerMenu } from "../surfaces/menu.js";
import { libraryCardItems } from "./LibraryPanel.js";

describe("SF-3 Library card menu", () => {
  it("has the card's own verbs, named as its buttons are: Insert (↵, the card's click) and Props and variants", () => {
    const items = libraryCardItems({ insert: () => {}, props: () => {} });
    expect(items.map((i) => [i.label, i.keys])).toEqual([
      ["Insert", "↵"],
      ["Props and variants", undefined],
    ]);
  });
  it("leaves out Insert when the host can't insert (never shown disabled)", () => {
    const off = registerMenu("library-card-test", () => libraryCardItems({ props: () => {} }));
    expect(menuItems("library-card-test").map((i) => i.label)).toEqual(["Props and variants"]);
    off();
  });
  it("no git words", () => {
    const words = libraryCardItems({ insert: () => {}, props: () => {} }).map((i) => i.label);
    expect(words.join(" ")).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  });
});
