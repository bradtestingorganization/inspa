/** V3-04 › Tests T-FO-01 (keys follow focus) and T-FO-02 (the Esc ladder). */
import { describe, expect, it } from "vitest";
import { escRung, routeKey, type EscState } from "./keys.js";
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

const k = (key: string, extra: { shiftKey?: boolean; metaKey?: boolean } = {}) => ({ key, ...extra });

describe("T-FO-01 routeKey: keys follow focus", () => {
  it("on the canvas, Tab and ↵ walk the element tree and single letters are tools", () => {
    expect(routeKey(k("Tab"), "canvas")).toBe("nextSibling");
    expect(routeKey(k("Tab", { shiftKey: true }), "canvas")).toBe("prevSibling");
    expect(routeKey(k("Enter"), "canvas")).toBe("child");
    expect(routeKey(k("Enter", { shiftKey: true }), "canvas")).toBe("parent");
    expect(routeKey(k("v"), "canvas")).toBe("tool:select");
    expect(routeKey(k("p"), "canvas")).toBe("tool:sketch");
    expect(routeKey(k("?"), "canvas")).toBe("shortcuts");
  });
  it("in the composer's input, Tab accepts, ↵ sends, ⇧↵ is a new line, and letters type", () => {
    expect(routeKey(k("Tab"), "composer-input")).toBe("acceptSuggestion");
    expect(routeKey(k("Enter"), "composer-input")).toBe("send");
    expect(routeKey(k("Enter", { shiftKey: true }), "composer-input")).toBe("newLine");
    expect(routeKey(k("v"), "composer-input")).toBeNull();
    expect(routeKey(k("?"), "composer-input")).toBeNull();
  });
  it("in an inspector field, letters type", () => {
    for (const l of ["v", "p", "c", "f", "l"]) expect(routeKey(k(l), "inspector-field"), l).toBeNull();
  });
  it("F6 and Esc work everywhere; ⌘ chords are never a letter's tool", () => {
    for (const f of ["canvas", "composer-input", "inspector-field", "chrome"] as const) {
      expect(routeKey(k("F6"), f)).toBe("nextRegion");
      expect(routeKey(k("F6", { shiftKey: true }), f)).toBe("prevRegion");
      expect(routeKey(k("Escape"), f)).toBe("escape");
    }
    expect(routeKey(k("v", { metaKey: true }), "canvas")).toBeNull();
  });
  it("on a chrome control, Tab and ↵ are the control's, letters are still tools", () => {
    expect(routeKey(k("Tab"), "chrome")).toBeNull();
    expect(routeKey(k("Enter"), "chrome")).toBeNull();
    expect(routeKey(k("v"), "chrome")).toBe("tool:select");
  });
});

describe("T-FO-02 escRung: one rung per press, top first", () => {
  const states: Array<[EscState, ReturnType<typeof escRung>]> = [
    [{ surface: true, field: true, mode: true, selection: true }, "close-surface"],
    [{ surface: true, field: false, mode: false, selection: true }, "close-surface"],
    [{ surface: false, field: true, mode: true, selection: true }, "leave-field"],
    [{ surface: false, field: true, mode: false, selection: false }, "leave-field"],
    [{ surface: false, field: false, mode: true, selection: true }, "leave-mode"],
    [{ surface: false, field: false, mode: true, selection: false }, "leave-mode"],
    [{ surface: false, field: false, mode: false, selection: true }, "clear-selection"],
    [{ surface: false, field: false, mode: false, selection: false }, null],
  ];
  it.each(states)("%o → %s", (s, rung) => {
    expect(escRung(s)).toBe(rung);
  });
  it("walking the ladder from everything up takes four presses, one rung each, never two", () => {
    const s: EscState = { surface: true, field: true, mode: true, selection: true };
    const seen: string[] = [];
    for (let r = escRung(s); r; r = escRung(s)) {
      seen.push(r);
      if (r === "close-surface") s.surface = false;
      else if (r === "leave-field") s.field = false;
      else if (r === "leave-mode") s.mode = false;
      else s.selection = false;
    }
    expect(seen).toEqual(["close-surface", "leave-field", "leave-mode", "clear-selection"]);
  });
});
