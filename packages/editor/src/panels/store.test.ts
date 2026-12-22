// The left panel's store: one part open at a time, joined to the view's History, its keys, and its remembered width.
import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { panelKeyAction } from "./panelKeys.js";
import { showsRejected } from "./screens.js";
import { clampWidth, createPanelStore, loadWidth, PANEL_MAX, PANEL_MIN, PANEL_WIDTH, PANELS, saveWidth, snapWidth, WIDTH_KEY } from "./store.js";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("the rail's panels (PN-1)", () => {
  it("four, in order, on ⌘1 to ⌘4", () => {
    expect(PANELS.map((p) => [p.id, p.label, p.key])).toEqual([
      ["chat", "Chat", 1],
      ["screens", "Pages", 2],
      ["history", "History", 3],
      ["library", "Your library", 4],
    ]);
  });

  it("one open at a time: toggle opens, toggles shut, and switches", () => {
    const view = createViewStore();
    const s = createPanelStore(view, { storage: memory() });
    expect(s.getState().open).toBe("chat");
    s.getState().toggle("screens");
    expect(s.getState().open).toBe("screens");
    s.getState().toggle("library");
    expect(s.getState().open).toBe("library");
    s.getState().toggle("library");
    expect(s.getState().open).toBeNull();
    s.getState().setOpen("library");
    s.getState().close();
    expect(s.getState().open).toBeNull();
  });

  it("remembers the open part, and closed, but opens on Chat after History", () => {
    const storage = memory();
    const again = () => createPanelStore(createViewStore(), { storage }).getState().open;
    createPanelStore(createViewStore(), { storage }).getState().setOpen("library");
    expect(again()).toBe("library");
    createPanelStore(createViewStore(), { storage }).getState().setOpen(null);
    expect(again()).toBeNull();
    createPanelStore(createViewStore(), { storage }).getState().setOpen("history");
    expect(again()).toBe("chat");
  });

  it("History is one state with the view's: opened and closed from either side, giving back the part it covered", () => {
    const view = createViewStore();
    const s = createPanelStore(view, { storage: memory() });
    s.getState().setOpen("screens");
    view.getState().openHistory(3);
    expect(s.getState().open).toBe("history");
    view.getState().closeHistory();
    expect(s.getState().open).toBe("screens");
    s.getState().toggle("history");
    expect(view.getState().historyOpen).toBe(true);
    s.getState().toggle("library");
    expect(view.getState().historyOpen).toBe(false);
    expect(s.getState().open).toBe("library");
  });
});

describe("the Screens filter outlives the panel (PN-3, RN-8)", () => {
  it("starts at All, is kept while the panel closes and opens again, and decides whether rejected options show", () => {
    const s = createPanelStore(createViewStore(), { storage: memory() });
    expect(s.getState().screensFilter).toBe("all");
    expect(showsRejected(s.getState().screensFilter)).toBe(false);
    s.getState().setOpen("screens");
    s.getState().setScreensFilter("drafts");
    s.getState().close();
    s.getState().setOpen("screens");
    expect(s.getState().screensFilter).toBe("drafts");
    expect(showsRejected(s.getState().screensFilter)).toBe(true);
    s.getState().setScreensFilter("problems");
    expect(showsRejected(s.getState().screensFilter)).toBe(false);
  });

  it("Drafts shows the options that lost a pick; every other filter keeps them off the canvas", () => {
    const all = ["all", "changed", "drafts", "problems"] as const;
    expect(all.filter((f) => showsRejected(f))).toEqual(["drafts"]);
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

  it("⌘1 to ⌘4 (Ctrl on Windows and Linux) toggle each part, also from a text field", () => {
    for (const [i, id] of ["chat", "screens", "history", "library"].entries()) {
      expect(panelKeyAction(ev(`Digit${i + 1}`, { metaKey: true }), null)).toEqual({ toggle: id });
      expect(panelKeyAction(ev(`Numpad${i + 1}`, { ctrlKey: true, target: field }), "screens")).toEqual({ toggle: id });
    }
    expect(panelKeyAction(ev("Digit5", { metaKey: true }), null)).toBeNull();
    expect(panelKeyAction(ev("Digit1", { metaKey: true, shiftKey: true }), null)).toBeNull();
    expect(panelKeyAction(ev("Digit1"), null)).toBeNull();
  });

  it("\\ closes whichever is open, never while typing, and leaves ⌘\\ to the shell", () => {
    expect(panelKeyAction(ev("Backslash"), "screens")).toEqual({ close: true });
    expect(panelKeyAction(ev("Backslash"), null)).toBeNull();
    expect(panelKeyAction(ev("Backslash", { target: field }), "screens")).toBeNull();
    expect(panelKeyAction(ev("Backslash", { metaKey: true }), "screens")).toBeNull();
  });
});
