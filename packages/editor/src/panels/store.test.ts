// The left panel's store: one part open at a time, joined to the view's History, its keys, and its remembered width.
import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { panelKeyAction } from "./panelKeys.js";
import { CANVASES, clampWidth, createPanelStore, loadWidth, PANEL_MAX, PANEL_MIN, PANEL_WIDTH, PANELS, saveWidth, snapWidth, WIDTH_KEY } from "./store.js";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("the rail's panels (PN-1)", () => {
  it("the canvas's two on ⌘1 and ⌘2, then the panel's three on ⌘3 to ⌘5", () => {
    expect([...CANVASES, ...PANELS].map((p) => [p.id, p.label, p.key])).toEqual([
      ["frames", "Frames", 1],
      ["library", "Library", 2],
      ["chat", "Chat", 3],
      ["history", "History", 4],
      ["context", "Context", 5],
    ]);
  });

  it("one open at a time: toggle opens, toggles shut, and switches", () => {
    const view = createViewStore();
    const s = createPanelStore(view, { storage: memory() });
    expect(s.getState().open).toBe("chat");
    s.getState().toggle("history");
    expect(s.getState().open).toBe("history");
    s.getState().toggle("chat");
    expect(s.getState().open).toBe("chat");
    s.getState().toggle("chat");
    expect(s.getState().open).toBeNull();
    s.getState().setOpen("history");
    s.getState().close();
    expect(s.getState().open).toBeNull();
  });

  it("opens on Chat, and stays closed for a person who closed it", () => {
    const storage = memory();
    const again = () => createPanelStore(createViewStore(), { storage }).getState().open;
    createPanelStore(createViewStore(), { storage }).getState().setOpen(null);
    expect(again()).toBeNull();
    createPanelStore(createViewStore(), { storage }).getState().setOpen("history");
    expect(again()).toBe("chat");
  });

  it("History is one state with the view's: opened and closed from either side, giving back the part it covered", () => {
    const view = createViewStore();
    const s = createPanelStore(view, { storage: memory() });
    s.getState().close();
    view.getState().openHistory(3);
    expect(s.getState().open).toBe("history");
    view.getState().closeHistory();
    expect(s.getState().open).toBeNull();
    s.getState().toggle("history");
    expect(view.getState().historyOpen).toBe(true);
    s.getState().toggle("chat");
    expect(view.getState().historyOpen).toBe(false);
    expect(s.getState().open).toBe("chat");
  });

  it("the components to put on a page give back the part they covered, also after History", () => {
    const view = createViewStore();
    const s = createPanelStore(view, { storage: memory() });
    s.getState().setOpen("insert");
    s.getState().toggle("history");
    s.getState().back();
    expect(s.getState().open).toBe("chat");
    s.getState().close();
    s.getState().setOpen("insert");
    s.getState().back();
    expect(s.getState().open).toBeNull();
  });
});

describe("the panel's width", () => {
  it("is held between its limits and snaps to the default within 8 px when let go", () => {
    expect(clampWidth(100)).toBe(PANEL_MIN);
    expect(clampWidth(999)).toBe(PANEL_MAX);
    expect(clampWidth(300.4)).toBe(300);
    expect(clampWidth(Number.NaN)).toBe(PANEL_WIDTH);
    expect(snapWidth(PANEL_WIDTH - 8)).toBe(PANEL_WIDTH);
    expect(snapWidth(PANEL_WIDTH + 8)).toBe(PANEL_WIDTH);
    expect(snapWidth(PANEL_WIDTH + 9)).toBe(PANEL_WIDTH + 9);
  });

  it("is remembered per person, and a bad or blocked storage starts at the default", () => {
    const storage = memory();
    const view = createViewStore();
    createPanelStore(view, { storage }).getState().setWidth(999);
    expect(createPanelStore(view, { storage }).getState().width).toBe(PANEL_MAX);
    storage.m.set(WIDTH_KEY, "wide");
    expect(loadWidth(storage)).toBe(PANEL_WIDTH);
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
    };
    expect(loadWidth(blocked)).toBe(PANEL_WIDTH);
    expect(() => saveWidth(300, blocked)).not.toThrow();
    expect(loadWidth(null)).toBe(PANEL_WIDTH);
  });
});

describe("the rail's keys (SY-1)", () => {
  const ev = (code: string, init: Partial<KeyboardEvent> = {}) =>
    ({ code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: null, ...init }) as KeyboardEvent;
  const field = { closest: () => null, tagName: "INPUT", type: "text", isContentEditable: false } as unknown as EventTarget;

  it("⌘1 and ⌘2 show the frames or the library, ⌘3 to ⌘5 toggle a part (Ctrl on Windows and Linux), also from a text field", () => {
    for (const [i, to] of [{ canvas: "frames" }, { canvas: "library" }, { toggle: "chat" }, { toggle: "history" }, { toggle: "context" }].entries()) {
      expect(panelKeyAction(ev(`Digit${i + 1}`, { metaKey: true }), null)).toEqual(to);
      expect(panelKeyAction(ev(`Numpad${i + 1}`, { ctrlKey: true, target: field }), "chat")).toEqual(to);
    }
    expect(panelKeyAction(ev("Digit6", { metaKey: true }), null)).toBeNull();
    expect(panelKeyAction(ev("Digit1", { metaKey: true, shiftKey: true }), null)).toBeNull();
    expect(panelKeyAction(ev("Digit1"), null)).toBeNull();
  });

  it("\\ closes whichever is open, never while typing, and leaves ⌘\\ to the shell", () => {
    expect(panelKeyAction(ev("Backslash"), "chat")).toEqual({ close: true });
    expect(panelKeyAction(ev("Backslash"), null)).toBeNull();
    expect(panelKeyAction(ev("Backslash", { target: field }), "chat")).toBeNull();
    expect(panelKeyAction(ev("Backslash", { metaKey: true }), "chat")).toBeNull();
  });
});
