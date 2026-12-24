/** V3-04 › Tests T-FO-01 (keys follow focus) and T-FO-02 (the Esc ladder). */
import { describe, expect, it } from "vitest";
import { shortcutGroups } from "./sheets/ShortcutsSheet.js";

describe("the shortcut sheet (V3-04 › Shortcut sheet)", () => {
  it("puts the focused region's group first and keeps the rest in order", () => {
    expect(shortcutGroups("composer").map((g) => g.title)[0]).toBe("Chat");
    expect(shortcutGroups("canvas").map((g) => g.region)).toEqual(["canvas", "canvas", "canvas", "canvas", "composer", "anywhere"]);
    expect(shortcutGroups(null).map((g) => g.title)[0]).toBe("Tools");
  });
  it("filters rows by name (or an exact key) and drops empty groups", () => {
    const fit = shortcutGroups("canvas", "see all");
    expect(fit.flatMap((g) => g.rows.map((r) => r.label))).toEqual(["See all pages · what is picked"]);
    expect(shortcutGroups(null, "zzz")).toEqual([]);
  });
});
