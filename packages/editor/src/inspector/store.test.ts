// The inspector store (#545, master doc › E09 Inspector IN-1, IN-3, IN-12) and the camera geometry it uses (E02 Geometry).
import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { cameraShiftProgress } from "../camera.js";
import { clearShift, clearShiftAll, elementRect, frameRect, GLIDE_MS, panelRect, RAIL_EDGE } from "./glide.js";
import { chosenScope, createInspectorStore, INSPECTOR_MAX, INSPECTOR_MIN, INSPECTOR_WIDTH } from "./store.js";

describe("inspector store", () => {
  it("starts unpinned on Design at 296 px with no scope chosen", () => {
    const s = createInspectorStore(createViewStore()).getState();
    expect(s).toMatchObject({
      hidden: false,
      tab: "design",
      width: INSPECTOR_WIDTH,
      scope: null,
    });
  });

  it("hides, switches tabs and keeps its width between 280 and 420", () => {
    const store = createInspectorStore(createViewStore());
    store.getState().setHidden(true);
    store.getState().setTab("code");
    store.getState().setWidth(1000);
    expect(store.getState()).toMatchObject({
      hidden: true,
      tab: "code",
      width: INSPECTOR_MAX,
    });
    store.getState().setWidth(10);
    expect(store.getState().width).toBe(INSPECTOR_MIN);
  });

  it("the same value changes nothing (no render)", () => {
    const store = createInspectorStore(createViewStore());
    const before = store.getState();
    store.getState().setHidden(false);
    store.getState().setTab("design");
    store.getState().setWidth(INSPECTOR_WIDTH);
    expect(store.getState()).toBe(before);
  });

  it("the scope chosen on a frame applies only on that frame", () => {
    const store = createInspectorStore(createViewStore());
    store.getState().setScope("inv", { size: "all", theme: "both" });
    expect(chosenScope(store.getState(), "inv")).toEqual({
      size: "all",
      theme: "both",
    });
    expect(chosenScope(store.getState(), "cus")).toBeNull();
    expect(chosenScope(store.getState(), null)).toBeNull();
    // Nor at another size of the same frame.
    store.getState().setScope("inv", { size: "only", theme: "only" }, "base");
    expect(chosenScope(store.getState(), "inv", "base")).toEqual({ size: "only", theme: "only" });
    expect(chosenScope(store.getState(), "inv", "xl")).toBeNull();
  });

  it("joined to the view: Simple has no Code tab, so switching to Simple goes back to Design", () => {
    const view = createViewStore();
    const store = createInspectorStore(view);
    store.getState().setTab("code");
    view.getState().setDepth("draft");
    expect(store.getState().tab).toBe("design");
  });
});

describe("camera geometry (E02: the selection never under chrome)", () => {
  const panel = panelRect(1440, 900, 296);

  it("the panel: 12 px from the right, 64 px from the top and the bottom", () => {
    expect(panel).toEqual({
      left: 1440 - 12 - 296,
      right: 1428,
      top: 64,
      bottom: 836,
    });
  });

  it("a selection under the panel moves left by the overlap plus 24 px", () => {
    const sel = { x: 1100, y: 300, width: 80, height: 20 };
    expect(clearShift(sel, panel)).toBe(-(1180 - panel.left + 24));
  });

  it("clear of the panel, above or below it, or empty: no move", () => {
    expect(clearShift({ x: 100, y: 300, width: 80, height: 20 }, panel)).toBe(0);
    expect(clearShift({ x: 1300, y: 10, width: 80, height: 30 }, panel)).toBe(0);
    expect(clearShift({ x: 1300, y: 850, width: 80, height: 30 }, panel)).toBe(0);
    expect(clearShift({ x: 1300, y: 300, width: 0, height: 0 }, panel)).toBe(0);
  });

  it("a selection wider than the room left moves only until its left edge meets the window's edge", () => {
    expect(clearShift({ x: 40, y: 100, width: 1280, height: 700 }, panel)).toBe(-28);
    expect(clearShift({ x: 0, y: 100, width: 1440, height: 700 }, panel)).toBe(0);
  });

  it("with the rail's edge, a wide selection never moves under the rail column (12 to 56 px: V3-06 made the rail 44 wide, #1089)", () => {
    expect(RAIL_EDGE).toBe(12 + 44 + 12);
    // The perf.spec case: a 1280-wide frame at x 40 would have moved to x 12, under the rail. It stays.
    expect(clearShift({ x: 40, y: 100, width: 1280, height: 700 }, panel, RAIL_EDGE)).toBe(0);
    // Room to move: only until its left edge meets the rail's edge.
    expect(clearShift({ x: 200, y: 100, width: 1280, height: 700 }, panel, RAIL_EDGE)).toBe(-(200 - RAIL_EDGE));
  });

  it("several selected frames: the one furthest under the panel sets the shift; one above or below it never moves it (#1157)", () => {
    const covered = { x: 1000, y: 300, width: 200, height: 200 };
    const deeper = { x: 1100, y: 500, width: 200, height: 200 };
    const clear = { x: 300, y: 300, width: 200, height: 200 };
    const above = { x: 1300, y: 0, width: 100, height: 40 };
    // Both covered: the deeper one's shift clears the other too.
    expect(clearShiftAll([covered, deeper, clear], panel, RAIL_EDGE)).toBe(clearShift(deeper, panel, RAIL_EDGE));
    // The first selected frame clear, a later one covered: still moves (Inspector measured only the first before).
    expect(clearShift(clear, panel, RAIL_EDGE)).toBe(0);
    expect(clearShiftAll([clear, covered], panel, RAIL_EDGE)).toBe(clearShift(covered, panel, RAIL_EDGE));
    // Nothing covered (one clear, one above the panel's rows): no move.
    expect(clearShiftAll([clear, above], panel, RAIL_EDGE)).toBe(0);
    expect(clearShiftAll([], panel, RAIL_EDGE)).toBe(0);
    // The leftmost frame's edge never passes the rail's edge: a covered frame with one near the rail moves only that far.
    const nearRail = { x: RAIL_EDGE + 30, y: 300, width: 100, height: 100 };
    expect(clearShiftAll([nearRail, deeper], panel, RAIL_EDGE)).toBe(-30);
    expect(clearShiftAll([{ ...nearRail, x: RAIL_EDGE }, deeper], panel, RAIL_EDGE)).toBe(0);
  });

  it("frames and elements on screen under the camera", () => {
    const cam = { x: 10, y: 20, zoom: 0.5 };
    expect(frameRect({ x: 100, y: 100, w: 400, h: 200 }, cam)).toEqual({
      x: 60,
      y: 54,
      width: 200,
      height: 116,
    });
    expect(elementRect({ x: 100, y: 100 }, { x: 20, y: 40, width: 60, height: 20 }, cam)).toEqual({ x: 70, y: 90, width: 30, height: 10 });
  });

  it("the inspector's clear-shift runs on springs.camera over --dur-camera, not --ease-in-out (V3-01)", () => {
    expect(GLIDE_MS).toBe(280);
    expect(cameraShiftProgress(0)).toBe(0);
    expect(cameraShiftProgress(GLIDE_MS)).toBe(1);
    // A spring from rest: fast out, slow in, so past three quarters at the half (an in-out S is at one half).
    expect(cameraShiftProgress(GLIDE_MS / 2)).toBeGreaterThan(0.75);
    let last = 0;
    for (let ms = 0; ms <= GLIDE_MS; ms += 4) {
      const p = cameraShiftProgress(ms);
      expect(p).toBeGreaterThanOrEqual(last);
      expect(p).toBeLessThanOrEqual(1);
      last = p;
    }
  });
});
