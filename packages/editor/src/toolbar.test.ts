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

describe("open alone", () => {
  const drawing = { id: "d", name: "Screen", kind: "frame", box: { x: 0, y: 0, w: 10, h: 10 } } as const;
  it("a page or a drawn screen opens with no drawing tool in hand and no drawing picked", () => {
    const v = createViewStore();
    v.getState().setDraw("pencil");
    v.getState().setDrawSelection([drawing]);
    v.getState().focusFrame("a");
    expect(v.getState()).toMatchObject({ focusedFrame: "a", selected: "a", draw: null, drawSelection: [] });
    v.getState().focusDrawing("d");
    expect(v.getState()).toMatchObject({ focusedFrame: "d", selected: null, selection: [] });
  });

  it("picking what is on an open drawn screen keeps it open", () => {
    const v = createViewStore();
    v.getState().focusDrawing("d");
    v.getState().pickMany([], [{ ...drawing, id: "inside" }]);
    expect(v.getState().focusedFrame).toBe("d");
    v.getState().focusFrame(null);
    expect(v.getState().focusedFrame).toBeNull();
  });
});

describe("what Chat says", () => {
  const frames = [
    { id: "a", name: "Invoices" },
    { id: "b", name: "Customers" },
  ];
  const at = (s: Partial<Parameters<typeof chatWords>[0]>) => chatWords({ frames, focused: null, selection: [], drawing: false, ...s });
  it("follows the canvas: nothing picked, pages picked, one page open, drawing", () => {
    expect(at({ original: true }).lines[0]).toContain("starts a new design");
    expect(at({}).lines[0]).toContain("stays in this design");
    expect(at({ direct: true }).lines[0]).toContain("straight into the project");
    expect(at({}).suggestions.map((x) => x.text)).toEqual(["Make Customers easier to scan", "Try three versions of Invoices"]);
    expect(at({ selection: ["b"], library: { name: "Button" } }).title).toContain("Button");
    expect(at({ selection: ["b"], library: { name: null } }).lines[0]).toContain("a new component");
    expect(at({ frames: [] }).lines[0]).toContain("Bring your pages back");
    expect(at({ frames: [], blank: true }).lines[0]).toContain("your first page");
    expect(at({ selection: ["b"] }).title).toContain("Customers");
    expect(at({ selection: ["a", "b"] }).title).toContain("2 pages");
    expect(at({ focused: "a", drawing: true }).lines[0]).toContain("Circle something");
  });
  it("invites in focus mode, and leaves what is open to the note over the message box", () => {
    const words = at({ selection: ["a"], focused: "a" });
    expect([words.title, ...words.lines].join(" ")).not.toMatch(/Invoices|is open/);
  });
});
