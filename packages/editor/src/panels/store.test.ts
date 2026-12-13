// The rail's panel store (#546, master doc › E08 Panels, PN-1 and PN-2): one panel open at a time, toggled by its
// button or ⌘1 to ⌘7 and closed by `\`; Simple shows Pages, Flows, Library and Comments only and closes any other; the
// panel frame's width is held to 220 to 400 and remembered per person, best effort.
import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { panelKeyAction } from "./panelKeys.js";
import { showsRejected } from "./screens.js";
import {
  clampWidth,
  createPanelStore,
  loadWidth,
  PANEL_MAX,
  PANEL_MIN,
  PANEL_WIDTH,
  panelLabel,
  panelsFor,
  PANELS,
  saveWidth,
  snapWidth,
  WIDTH_KEY,
} from "./store.js";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("the rail's panels (PN-1)", () => {
  it("T-LS-01: five, in rail order, on ⌘1 to ⌘5: screens, flows, layers, library, checks; no comments, no decisions (PN-10x)", () => {
    expect(PANELS.map((p) => [p.id, p.key])).toEqual([
      ["screens", 1],
      ["flows", 2],
      ["layers", 3],
      ["library", 4],
      ["checks", 5],
    ]);
    // Comments is a Cloud extension: it lives in the extension's slot, never as a rail panel.
    expect(PANELS.some((p) => (p.id as string) === "comments")).toBe(false);
    // No Decisions panel (master doc › Decisions log, "Picks in History"): a pick is a History step with a Why view.
    expect(PANELS.some((p) => (p.id as string) === "decisions")).toBe(false);
    expect(panelsFor("repo")).toHaveLength(5);
    expect(panelsFor("draft").map((p) => panelLabel(p, "draft"))).toEqual(["Pages", "Flows", "Layers", "Library"]);
  });

  it("one open at a time: toggle opens, toggles shut, and switches", () => {
    const view = createViewStore();
    const s = createPanelStore(view, { storage: memory() });
    expect(s.getState().open).toBeNull();
    s.getState().toggle("screens");
    expect(s.getState().open).toBe("screens");
    s.getState().toggle("library");
    expect(s.getState().open).toBe("library");
    s.getState().toggle("library");
    expect(s.getState().open).toBeNull();
    s.getState().setOpen("checks");
    s.getState().close();
    expect(s.getState().open).toBeNull();
  });

  it("Simple never opens a panel it hides, and turning Simple closes one", () => {
    const view = createViewStore({ depth: "repo" });
    const s = createPanelStore(view, { storage: memory() });
    s.getState().toggle("checks");
    expect(s.getState().open).toBe("checks");
    view.getState().setDepth("draft");
    expect(s.getState().open).toBeNull();
    s.getState().toggle("checks");
    // A draft shows Layers (Decisions › "Files, not modes"; MODE-Drafts: layers in every file).
    s.getState().setOpen("layers");
    expect(s.getState().open).toBe("layers");
    s.getState().setOpen(null);
    s.getState().toggle("library");
    view.getState().setDepth("repo");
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

describe("the panel's width (PN-2, V3-06 › Anatomy)", () => {
  it("T-LS-01: 248 by default, held to 220 to 360, and snaps to 248 within ±8 when let go", () => {
    expect(PANEL_WIDTH).toBe(248);
    expect([PANEL_MIN, PANEL_MAX]).toEqual([220, 360]);
    expect(clampWidth(100)).toBe(PANEL_MIN);
    expect(clampWidth(999)).toBe(PANEL_MAX);
    expect(clampWidth(300.4)).toBe(300);
    expect(clampWidth(Number.NaN)).toBe(PANEL_WIDTH);
    expect(snapWidth(240)).toBe(248);
    expect(snapWidth(256)).toBe(248);
    expect(snapWidth(252)).toBe(248);
    expect(snapWidth(257)).toBe(257);
    expect(snapWidth(239)).toBe(239);
    expect(snapWidth(500)).toBe(360);
  });

  it("is remembered per person, and a bad or blocked storage starts at 248", () => {
    const storage = memory();
    const view = createViewStore();
    const s = createPanelStore(view, { storage });
    expect(s.getState().width).toBe(248);
    s.getState().setWidth(480);
    expect(s.getState().width).toBe(360);
    expect(storage.m.get(WIDTH_KEY)).toBe("360");
    expect(createPanelStore(view, { storage }).getState().width).toBe(360);

    storage.m.set(WIDTH_KEY, "wide");
    expect(loadWidth(storage)).toBe(248);
    storage.m.set(WIDTH_KEY, "120");
    expect(loadWidth(storage)).toBe(220);
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
    };
    expect(loadWidth(blocked)).toBe(248);
    expect(() => saveWidth(300, blocked)).not.toThrow();
    expect(loadWidth(null)).toBe(248);
  });
});

describe("the rail's keys (SY-1)", () => {
  const ev = (code: string, init: Partial<KeyboardEvent> = {}) =>
    ({ code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: null, ...init }) as KeyboardEvent;
  const field = { closest: () => null, tagName: "INPUT", type: "text", isContentEditable: false } as unknown as EventTarget;

  it("⌘1 to ⌘5 (Ctrl on Windows and Linux) toggle each panel, also from a text field", () => {
    const ids = ["screens", "flows", "layers", "library", "checks"];
    for (const [i, id] of ids.entries()) {
      expect(panelKeyAction(ev(`Digit${i + 1}`, { metaKey: true }), "repo", null)).toEqual({ toggle: id });
      expect(panelKeyAction(ev(`Numpad${i + 1}`, { ctrlKey: true }), "repo", null)).toEqual({ toggle: id });
    }
    expect(panelKeyAction(ev("Digit4", { metaKey: true, target: field }), "repo", "screens")).toEqual({ toggle: "library" });
    expect(panelKeyAction(ev("Digit7", { metaKey: true }), "repo", null)).toBeNull();
    expect(panelKeyAction(ev("Digit1", { metaKey: true, shiftKey: true }), "repo", null)).toBeNull();
  });

  it("⌘6 does nothing: there is no Decisions panel, in a repo file or a draft, open panel or not (PN-10x)", () => {
    for (const depth of ["repo", "draft"] as const) {
      for (const open of [null, "screens"] as const) {
        expect(panelKeyAction(ev("Digit6", { metaKey: true }), depth, open)).toBeNull();
        expect(panelKeyAction(ev("Numpad6", { ctrlKey: true }), depth, open)).toBeNull();
      }
    }
    expect(panelKeyAction(ev("Digit1"), "repo", null)).toBeNull();
  });

  it("Simple ignores ⌘5 and ⌘7 and keeps ⌘2 for Flows and ⌘3 for Layers", () => {
    expect(panelKeyAction(ev("Digit3", { metaKey: true }), "draft", null)).toEqual({ toggle: "layers" });
    expect(panelKeyAction(ev("Digit5", { metaKey: true }), "draft", null)).toBeNull();
    expect(panelKeyAction(ev("Digit7", { metaKey: true }), "draft", null)).toBeNull();
    expect(panelKeyAction(ev("Digit2", { metaKey: true }), "draft", null)).toEqual({ toggle: "flows" });
  });

  it("\\ closes whichever is open, never while typing, and leaves ⌘\\ to the shell", () => {
    expect(panelKeyAction(ev("Backslash"), "repo", "screens")).toEqual({ close: true });
    expect(panelKeyAction(ev("Backslash"), "repo", null)).toBeNull();
    expect(panelKeyAction(ev("Backslash", { target: field }), "repo", "screens")).toBeNull();
    expect(panelKeyAction(ev("Backslash", { metaKey: true }), "repo", "screens")).toBeNull();
  });
});
