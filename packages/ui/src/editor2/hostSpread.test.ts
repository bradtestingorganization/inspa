import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setScreenStates, STATE_GAP, stateFrames, type WorkspaceDoc } from "../canvasModel.js";
import { factsOf } from "./hostFrames.js";
import { axisFrames, readAxes, readSpread, setAxes, setSpread, withSpread } from "./hostSpread.js";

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

describe("Spread sizes and themes, this person's view only (FR-7)", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("one frame per width, then one per theme, 80 px apart, right of the screen's states", () => {
    const a = withSpread(base(), { a: ["empty"] }, {}).screens[0]!;
    const row = axisFrames(a, { sizes: [640, 768], themes: ["light", "dark"] });
    expect(row.map((r) => r.id)).toEqual(["a~size-640", "a~size-768", "a~theme-light", "a~theme-dark"]);
    const states = stateFrames(a);
    expect(row[0]!.x).toBe(states[0]!.x + states[0]!.w + 80);
    expect(row.map((r) => r.w)).toEqual([640, 768, 1280, 1280]);
    for (let i = 1; i < row.length; i++) expect(row[i]!.x - (row[i - 1]!.x + row[i - 1]!.w)).toBe(80);
    expect(row.map((r) => [r.viewport, r.theme])).toEqual([
      [640, "system"],
      [768, "system"],
      [1280, "light"],
      [1280, "dark"],
    ]);
    expect(row.every((r) => r.y === a.y && r.h === a.h)).toBe(true);
  });

  it("moves the neighbours the row covers aside, never the layout it was given; with no row they stay", () => {
    const ws = base();
    const copy = structuredClone(ws);
    const view = withSpread(ws, {}, { a: { sizes: [640, 768, 1024] } });
    const last = axisFrames(view.screens[0]!, { sizes: [640, 768, 1024] }).at(-1)!;
    expect(xy(view, "b").x).toBe(last.x + last.w + 80);
    expect(xy(view, "c")).toEqual({ x: 0, y: 1000 });
    expect(ws).toEqual(copy);
    expect(withSpread(base(), {}, {})).toEqual(base());
  });

  it("is kept in this browser, drops junk, and a null entry folds the screen's sizes and themes back", () => {
    setAxes("a", { sizes: [640, 640, 768] });
    setAxes("b", { themes: ["light", "dark"] });
    expect(readAxes()).toEqual({ a: { sizes: [640, 768] }, b: { themes: ["light", "dark"] } });
    setAxes("a", null);
    expect(readAxes()).toEqual({ b: { themes: ["light", "dark"] } });
    localStorage.setItem("inspa.editor.spread.axes", JSON.stringify({ a: { sizes: ["x", -1], themes: ["blue"] } }));
    expect(readAxes()).toEqual({});
    localStorage.setItem("inspa.editor.spread.axes", "{nope");
    expect(readAxes()).toEqual({});
  });

  it("factsOf gives each size and theme frame its own scope: its viewport and its theme", () => {
    setAxes("a", { sizes: [640], themes: ["dark"] });
    const facts = factsOf(base());
    expect(facts["a~size-640"]).toMatchObject({ viewport: 640, theme: "system", kind: "route" });
    expect(facts["a~theme-dark"]).toMatchObject({ viewport: 1280, theme: "dark", kind: "route" });
  });

  it("states × sizes: one row per spread state under the size row, each cell in its width's column, 80 px apart", () => {
    const a = withSpread(base(), { a: ["empty", "error"] }, {}).screens[0]!;
    const all = axisFrames(a, { sizes: [640, 768], grid: true });
    const sizes = all.filter((r) => !r.state);
    const cells = all.filter((r) => r.state);
    expect(cells.map((r) => r.id)).toEqual(["a~state-empty~size-640", "a~state-empty~size-768", "a~state-error~size-640", "a~state-error~size-768"]);
    // Columns: a cell sits under the size frame of its width, at that width.
    for (const c of cells) {
      const col = sizes.find((s) => s.viewport === c.viewport)!;
      expect([c.x, c.w]).toEqual([col.x, col.w]);
    }
    // Rows: 80 px under the one above, at the screen's height.
    expect(cells[0]!.y).toBe(a.y + a.h + 80);
    expect(cells[2]!.y - (cells[0]!.y + cells[0]!.h)).toBe(80);
    expect(cells.map((c) => [c.state, c.viewport])).toEqual([
      ["empty", 640],
      ["empty", 768],
      ["error", 640],
      ["error", 768],
    ]);
    // Without `grid`, the sizes stay a single row.
    expect(axisFrames(a, { sizes: [640, 768] }).every((r) => !r.state)).toBe(true);
  });

  it("states × sizes makes room for the whole grid: a screen under its rows moves aside, and comes back on Collapse", () => {
    const ws = base();
    const copy = structuredClone(ws);
    const view = withSpread(ws, { a: ["empty"] }, { a: { sizes: [640, 768], grid: true } });
    const grid = axisFrames(view.screens[0]!, { sizes: [640, 768], grid: true });
    const right = Math.max(...grid.map((r) => r.x + r.w));
    expect(xy(view, "c").x).toBe(right + 80);
    expect(ws).toEqual(copy);
    expect(xy(withSpread(ws, { a: [] }, {}), "c")).toEqual({ x: 0, y: 1000 });
  });

  it("keeps the grid flag across reloads only with sizes; factsOf gives each cell its state and width", () => {
    setAxes("a", { sizes: [640], grid: true });
    setAxes("b", { themes: ["dark"], grid: true } as never);
    expect(readAxes()).toEqual({ a: { sizes: [640], grid: true }, b: { themes: ["dark"] } });
    setSpread("a", ["empty"]);
    const facts = factsOf(base());
    expect(facts["a~state-empty~size-640"]).toMatchObject({ current: "empty", viewport: 640, kind: "route" });
  });
});
