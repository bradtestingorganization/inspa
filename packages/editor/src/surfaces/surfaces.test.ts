// The surfaces' rules (#585, master doc › E12 Surfaces): one of each kind at a time and Esc closes only the top one
// with focus back to its opener (SF-1 to SF-3), toasts stack to three, pause on hover and expire at 5 s (SF-4),
// banners by priority with one shown (SF-6), and the menus' registry, filter and arrow keys (SF-3).
import { describe, expect, it, vi } from "vitest";
import { BANNER_ORDER, banners, pickBanner } from "./banners.js";
import { emptyCanvasItems, filterItems, menuItems, registerMenu, stepIndex, withSeparators } from "./menu.js";
import { createSurfaceStack } from "./stack.js";
import { createToastQueue, MAX_TOASTS, TOAST_MS, toastText, type ToastClock } from "./toasts.js";

describe("surface stack", () => {
  it("opening a kind that is open replaces it; Esc closes only the top and refocuses its opener", () => {
    const s = createSurfaceStack();
    const a = { focus: vi.fn() };
    const b = { focus: vi.fn() };
    const m = { focus: vi.fn() };
    s.open("popover", "project", a);
    s.open("menu", "canvas", m);
    s.open("popover", "session", b);
    expect(s.get("popover")?.value).toBe("session");
    expect(s.top()?.kind).toBe("popover");
    expect(s.closeTop()?.value).toBe("session");
    expect(b.focus).toHaveBeenCalledOnce();
    expect(a.focus).not.toHaveBeenCalled();
    expect(s.top()?.kind).toBe("menu");
    s.closeTop();
    expect(m.focus).toHaveBeenCalledOnce();
    expect(s.closeTop()).toBeNull();
  });

  it("a replacement with no opener keeps the first one's", () => {
    const s = createSurfaceStack();
    const a = { focus: vi.fn() };
    s.open("menu", "canvas", a);
    s.open("menu", "rail-row");
    s.closeTop();
    expect(a.focus).toHaveBeenCalledOnce();
  });

  it("close(kind) leaves the others", () => {
    const s = createSurfaceStack();
    const fn = vi.fn();
    s.subscribe(fn);
    s.open("popover", "x", null);
    s.open("menu", "y", null);
    s.close("popover");
    expect(s.top()?.kind).toBe("menu");
    expect(s.get("popover")).toBeNull();
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

function fakeClock() {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: ToastClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      timers.set(++id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (t) => {
      timers.delete(t as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [k, t] of [...timers]) {
      if (t.at <= now) {
        timers.delete(k);
        t.fn();
      }
    }
  };
  return { clock, advance };
}

describe("toasts (SF-4)", () => {
  it("three at most: a fourth pushes the oldest out", () => {
    const { clock } = fakeClock();
    const q = createToastQueue(clock);
    for (const t of ["One picked", "Two moved", "Three saved", "Four renamed"]) q.toast(t);
    expect(q.list().map((t) => t.text)).toEqual(["Two moved", "Three saved", "Four renamed"]);
    expect(MAX_TOASTS).toBe(3);
  });

  it("expires at 5 s, and a hover pauses every timer where it is", () => {
    const { clock, advance } = fakeClock();
    const q = createToastQueue(clock);
    q.toast("Option B picked");
    advance(3000);
    q.pause();
    advance(60_000);
    expect(q.list()).toHaveLength(1);
    q.resume();
    advance(TOAST_MS - 3000 - 1);
    expect(q.list()).toHaveLength(1);
    advance(1);
    expect(q.list()).toHaveLength(0);
  });

  it("Undo runs once and closes the toast; text loses its full stop", () => {
    const { clock } = fakeClock();
    const q = createToastQueue(clock);
    const undo = vi.fn();
    const id = q.toast("StatusPill moved.", { undo });
    expect(q.list()[0]?.text).toBe("StatusPill moved");
    q.undo(id);
    q.undo(id);
    expect(undo).toHaveBeenCalledOnce();
    expect(q.list()).toHaveLength(0);
    expect(toastText("Saving...")).toBe("Saving...");
  });
});

describe("banners (SF-6)", () => {
  it("one at a time, by priority: build over relay over following over viewing over update", () => {
    const all = { build: "TypeError in useInvoices.ts:18", relayLost: true, following: "Maya", viewing: "13:30", updateReady: true };
    expect(banners(all).map((b) => b.kind)).toEqual(BANNER_ORDER);
    expect(pickBanner(all)).toEqual({ kind: "build", text: "Build broken · TypeError in useInvoices.ts:18", tone: "err" });
    expect(pickBanner({ following: "Maya", viewing: "13:30" })).toMatchObject({ kind: "following", tone: "live" });
    expect(pickBanner({ viewing: "13:30", updateReady: true })?.text).toBe("Viewing 13:30");
    expect(pickBanner({})).toBeNull();
  });
});

describe("context menus (SF-3)", () => {
  it("only items with a handler show; separators only between shown groups", () => {
    const fit = vi.fn();
    const all = emptyCanvasItems({ fitAll: fit, addNote: () => {} });
    const off = registerMenu("canvas", all);
    const shown = menuItems("canvas");
    expect(shown.map((i) => [i.label, i.keys])).toEqual([
      ["Add a note", "N"],
      ["Fit all", "⇧1"],
    ]);
    expect(withSeparators(shown, all).map((r) => r.sep)).toEqual([false, true]);
    off();
    expect(menuItems("canvas")).toEqual([]);
  });

  it("a stale unregister leaves the newer registration", () => {
    const off = registerMenu("rail-row", [{ id: "a", label: "A", run: () => {} }]);
    registerMenu("rail-row", (ctx) => [{ id: "b", label: `B ${String(ctx)}`, run: () => {} }]);
    off();
    expect(menuItems("rail-row", "x").map((i) => i.label)).toEqual(["B x"]);
  });

  it("typing filters by the start of words, any order; arrows wrap", () => {
    const items = emptyCanvasItems({ paste: () => {}, showConnectors: () => {}, showHidden: () => {}, fitAll: () => {} });
    expect(filterItems(items, "fit").map((i) => i.id)).toEqual(["fit"]);
    expect(filterItems(items, "conn hid").map((i) => i.id)).toEqual(["hidden"]);
    expect(filterItems(items, "SHOW").map((i) => i.id)).toEqual(["connectors", "hidden"]);
    expect(filterItems(items, "  ")).toHaveLength(items.length);
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });

  it("no git words in any surface's text", () => {
    const words = [
      ...emptyCanvasItems({}).map((i) => i.label),
      ...banners({ build: "x", relayLost: true, following: "M", viewing: "1", updateReady: true }).map((b) => b.text),
    ].join(" ");
    expect(words).not.toMatch(/\b(commit|branch|PR|main|push|pull|merge)\b/i);
  });
});
