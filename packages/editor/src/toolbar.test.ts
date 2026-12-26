import { describe, expect, it } from "vitest";
import { chatWords } from "./panels/ChatPanel.js";
import { toolForKey } from "./ToolBar.js";
import { createViewStore, toolOf } from "./view.js";

const press = (key: string, init: Partial<KeyboardEvent> = {}) => toolForKey({ key, target: null, ...init } as KeyboardEvent);

describe("the tool in hand", () => {
  it("V, E, C and D pick a tool; a modifier, a held key or a text field doesn't", () => {
    expect(["v", "e", "C", "d", "x"].map((k) => press(k))).toEqual(["move", "edit", "comment", "draw", null]);
    expect(press("e", { metaKey: true })).toBeNull();
    expect(press("e", { repeat: true })).toBeNull();
    expect(press("e", { target: { closest: () => null, tagName: "TEXTAREA" } as unknown as EventTarget })).toBeNull();
  });

  it("starts at Move; Draw covers the tool until another is picked", () => {
    const v = createViewStore();
    expect(toolOf(v.getState())).toBe("move");
    v.getState().setTool("edit");
    v.getState().setDraw("pencil");
    expect(toolOf(v.getState())).toBe("draw");
    v.getState().setTool("move");
    expect(toolOf(v.getState())).toBe("move");
    expect(v.getState().draw).toBeNull();
  });
});

describe("what Chat says", () => {
  const frames = [
    { id: "a", name: "Invoices" },
    { id: "b", name: "Customers" },
  ];
  const at = (s: Partial<Parameters<typeof chatWords>[0]>) => chatWords({ frames, focused: null, selection: [], drawing: false, ...s });
  it("follows the canvas: nothing picked, pages picked, one page open, drawing", () => {
    expect(at({ original: true }).title).toBe("Your app is on the canvas");
    expect(at({ original: true }).lines.at(-1)).toContain("starts a new design");
    expect(at({}).lines.at(-1)).toContain("stays in this design");
    expect(at({}).suggestions.map((x) => x.text)).toEqual(["Make Customers easier to scan", "Try three versions of Invoices"]);
    expect(at({ selection: ["b"], library: { name: "Button" } }).lines[0]).toContain("about Button");
    expect(at({ selection: ["b"], library: { name: null } }).title).toBe("Your library is open");
    expect(at({ frames: [] }).title).toBe("No pages on the canvas");
    expect(at({ frames: [], blank: true }).title).toBe("Describe your first page");
    expect(at({ selection: ["b"] }).title).toBe("Only Customers");
    expect(at({ selection: ["a", "b"] }).title).toBe("2 pages picked");
    expect(at({ selection: ["b"], focused: "a" }).title).toBe("Only Invoices is open");
    expect(at({ focused: "a", drawing: true }).title).toBe("Show Claude what you mean");
  });
});
