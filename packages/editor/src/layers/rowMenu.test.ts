import { afterEach, describe, expect, it } from "vitest";
import { menuItems, registerMenu } from "../surfaces/menu.js";
import { layerRowItems } from "./rowMenu.js";

let off: (() => void) | null = null;
afterEach(() => off?.());

describe("SF-3 Layers row menu", () => {
  it("names each verb as its button and key do", () => {
    const run = () => {};
    const items = layerRowItems({ select: run, addToSelection: run, selectLikeThis: run, toggleHidden: run, hidden: false, moveUp: run, moveDown: run });
    expect(items.map((i) => [i.label, i.keys ?? ""])).toEqual([
      ["Select", "↵"],
      ["Add to selection", "⇧ Click"],
      ["Select them all", ""],
      ["Hide", ""],
      ["Move up", "⌥⇧↑"],
      ["Move down", "⌥⇧↓"],
    ]);
    expect(layerRowItems({ toggleHidden: run, hidden: true }).find((i) => i.id === "hide")?.label).toBe("Show");
  });

  it("leaves out what the row can't do here (no move while searching, no 'them all' off the selection)", () => {
    off = registerMenu("layers-row", () => layerRowItems({ select: () => {}, addToSelection: () => {}, hidden: false }));
    expect(menuItems("layers-row", "n1").map((i) => i.id)).toEqual(["select", "add"]);
  });
});
