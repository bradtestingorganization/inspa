import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setScreenStates, STATE_GAP, stateFrames, type WorkspaceDoc } from "../canvasModel.js";
import { factsOf } from "./hostFrames.js";
import { readSpread, setSpread, withSpread } from "./hostSpread.js";

const base = (): WorkspaceDoc => ({
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "b", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
    { id: "c", route: "/help", viewport: "desktop", x: 0, y: 1000, w: 1280, h: 800 },
  ],
});
const xy = (d: WorkspaceDoc, id: string) => {
  const s = d.screens.find((x) => x.id === id)!;
  return { x: s.x, y: s.y };
};

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe("Spread is this person's view only (FR-7)", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("spread frames sit 80 px apart, and 80 px from their screen", () => {
    expect(STATE_GAP).toBe(80);
    const a = withSpread(base(), { a: ["empty", "error"] }).screens[0]!;
    const [f1, f2] = stateFrames(a);
    expect(f1!.x - (a.x + a.w)).toBe(80);
    expect(f2!.x - (f1!.x + f1!.w)).toBe(80);
  });

  it("composes the row and moves neighbours aside in the view, leaving the layout it was given untouched", () => {
    const ws = base();
    const copy = structuredClone(ws);
    const view = withSpread(ws, { a: ["empty", "error"] });
    expect(view.screens[0]!.states).toEqual(["empty", "error"]);
    expect(xy(view, "b").x).toBeGreaterThan(1400);
    expect(xy(view, "c")).toEqual({ x: 0, y: 1000 });
    expect(ws).toEqual(copy);
  });

  it("Collapse (an empty entry) brings the neighbours back where the layout has them, and hides a saved row", () => {
    const saved = setScreenStates(base(), "a", ["empty"]);
    const view = withSpread(saved, { a: [] });
    expect(view.screens[0]!.states).toBeUndefined();
    expect(xy(view, "b")).toEqual(xy(saved, "b"));
    expect(withSpread(base(), { a: [] })).toEqual(base());
  });

  it("no entry: the layout decides; an entry for a screen not in the layout is ignored", () => {
    const saved = setScreenStates(base(), "a", ["empty"]);
    expect(withSpread(saved, {})).toEqual(saved);
    expect(withSpread(base(), { gone: ["empty"] })).toEqual(base());
  });

  it("is kept in this browser across reloads, and survives junk or blocked storage", () => {
    setSpread("a", ["empty"]);
    setSpread("b", ["error"]);
    setSpread("a", []);
    expect(readSpread()).toEqual({ a: [], b: ["error"] });
    localStorage.setItem("inspa.editor.spread", "[1,2]");
    expect(readSpread()).toEqual({});
    localStorage.setItem("inspa.editor.spread", "{nope");
    expect(readSpread()).toEqual({});
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => setSpread("a", ["empty"])).not.toThrow();
    expect(readSpread()).toEqual({});
  });

  it("factsOf gives the spread frames their facts from this person's record", () => {
    setSpread("a", ["empty", "error"]);
    const facts = factsOf(base());
    expect(Object.keys(facts).filter((k) => k.startsWith("a~state-"))).toEqual(["a~state-empty", "a~state-error"]);
    expect(facts["a~state-empty"]!.current).toBe("empty");
  });
});
