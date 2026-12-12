// The navigator, minimap and empty canvas's pure parts (#406; master doc › E03 Canvas, SH-4 to SH-6): the zoom
// presets and their step, the minimap's scale and placement (content box → 232 × 168), click-to-camera and
// drag-to-pan, the canvas's empty-state choice and the first-open stagger, the minimap's key (M) and ⌘\ with it.
// The presets and stepZoom themselves are camera.ts's (#405), tested in camera.test.ts.
import { describe, expect, it } from "vitest";
import { ZOOM_PRESETS } from "./camera.js";
import { HEADER_ROOM, type Camera } from "./doc.js";
import { canvasCard, canvasState, emptyWords, riseDelay, riseTotal, RISE_MS } from "./EmptyCanvas.js";
import { centreOn, clipToMap, fromMap, isMinimapKey, MAP_H, MAP_INNER, MAP_W, mapFit, panByMap, toMap, viewBoxOf } from "./map-geometry.js";
import { navigatorStep, pressMinimapKey } from "./Navigator.js";
import { createViewStore } from "./view.js";

describe("the navigator's − and + (SH-4)", () => {
  it("step the presets from the zoom the readout shows, so every press changes it", () => {
    // A fit that lands a hair under 100% reads 100%: + goes on to 150%, − to 75%.
    expect(navigatorStep(0.99999, 1)).toBe(1.5);
    expect(navigatorStep(0.99999, -1)).toBe(0.75);
    // Just over 100% (reads 100%) steps down to 75%, not to 100%.
    expect(navigatorStep(1.004, -1)).toBe(0.75);
    expect(navigatorStep(1.004, 1)).toBe(1.5);
    // Between presets: the nearer one that way.
    expect(navigatorStep(0.56, 1)).toBe(0.75);
    expect(navigatorStep(0.56, -1)).toBe(0.5);
  });

  it("walk every preset up and back down, and stay at either end", () => {
    let z = ZOOM_PRESETS[0]!;
    const up = [z];
    while (z < 4) up.push((z = navigatorStep(z, 1)));
    expect(up).toEqual([...ZOOM_PRESETS]);
    const down = [z];
    while (z > 0.04) down.push((z = navigatorStep(z, -1)));
    expect(down).toEqual([...ZOOM_PRESETS].reverse());
    expect(navigatorStep(4, 1)).toBe(4);
    expect(navigatorStep(0.04, -1)).toBe(0.04);
  });
});

// Three 1280 × 800 frames in a row, 160 px apart: the e2e layout.
const FRAMES = [
  { x: 0, y: 0, w: 1280, h: 800 },
  { x: 1440, y: 0, w: 1280, h: 800 },
  { x: 2880, y: 0, w: 1280, h: 800 },
];

describe("minimap geometry (SH-5)", () => {
  it("draws in the 220 × 140 card (V3-05) less its padding", () => {
    expect(MAP_W).toBe(220);
    expect(MAP_H).toBe(140);
    expect(MAP_INNER.w).toBe(204);
    expect(MAP_INNER.h).toBe(124);
    expect(MAP_INNER.h).toBeLessThan(MAP_H);
  });

  it("has nothing to draw without frames", () => {
    expect(mapFit([])).toBeNull();
  });

  it("scales the whole content box into the map, centred, keeping its aspect ratio", () => {
    const m = mapFit(FRAMES)!;
    const all = toMap(m.content, m);
    // The wide row fills the map's width and is centred top to bottom.
    expect(all.x).toBeCloseTo(0, 6);
    expect(all.w).toBeCloseTo(MAP_INNER.w, 6);
    expect(all.h).toBeLessThan(MAP_INNER.h);
    expect(all.y).toBeCloseTo((MAP_INNER.h - all.h) / 2, 6);
    // Every frame (and its header) is inside the map, never past an edge: the map never scrolls.
    for (const f of FRAMES) {
      const b = toMap({ ...f, y: f.y - HEADER_ROOM, h: f.h + HEADER_ROOM }, m);
      expect(b.x).toBeGreaterThan(0);
      expect(b.y).toBeGreaterThan(0);
      expect(b.x + b.w).toBeLessThan(MAP_INNER.w);
      expect(b.y + b.h).toBeLessThan(MAP_INNER.h);
    }
    // Frames keep their places: equal gaps between equal frames.
    const [a, b, c] = FRAMES.map((f) => toMap(f, m));
    expect(b!.x - a!.x).toBeCloseTo(c!.x - b!.x, 6);
    expect(a!.w).toBeCloseTo(b!.w, 6);
  });

  it("a tall layout fills the map's height instead", () => {
    const m = mapFit([
      { x: 0, y: 0, w: 400, h: 800 },
      { x: 0, y: 1000, w: 400, h: 800 },
    ])!;
    const all = toMap(m.content, m);
    expect(all.y).toBeCloseTo(0, 6);
    expect(all.h).toBeCloseTo(MAP_INNER.h, 6);
    expect(all.x).toBeCloseTo((MAP_INNER.w - all.w) / 2, 6);
  });

  it("maps a map point back to the canvas point under it", () => {
    const m = mapFit(FRAMES)!;
    const f = toMap(FRAMES[1]!, m);
    const p = fromMap(f.x + f.w / 2, f.y + f.h / 2, m);
    expect(p.x).toBeCloseTo(1440 + 640, 6);
    expect(p.y).toBeCloseTo(400, 6);
  });

  it("shows the camera's view box", () => {
    // At 50%, panned so canvas (100, 200) is at the window's top left.
    const cam: Camera = { zoom: 0.5, x: -50, y: -100 };
    expect(viewBoxOf(cam, 1440, 900)).toEqual({ x: 100, y: 200, w: 2880, h: 1800 });
  });

  it("cuts the view box to the map, so its whole border shows when the camera sees more than the content", () => {
    expect(clipToMap({ x: -20, y: -10, w: 260, h: 200 }, 212, 124)).toEqual({ x: 0, y: 0, w: 212, h: 124 });
    expect(clipToMap({ x: 10, y: 20, w: 30, h: 40 }, 212, 124)).toEqual({ x: 10, y: 20, w: 30, h: 40 });
    expect(clipToMap({ x: 200, y: 100, w: 30, h: 40 }, 212, 124)).toEqual({ x: 200, y: 100, w: 12, h: 24 });
    // Off the map altogether: nothing to draw.
    expect(clipToMap({ x: 300, y: 0, w: 30, h: 40 }, 212, 124).w).toBe(0);
  });

  it("a click centres the camera there at the zoom it has", () => {
    const m = mapFit(FRAMES)!;
    const f = toMap(FRAMES[2]!, m);
    const at = fromMap(f.x + f.w / 2, f.y + f.h / 2, m);
    const cam = centreOn({ zoom: 0.25, x: 0, y: 0 }, at.x, at.y, 1440, 900);
    expect(cam.zoom).toBe(0.25);
    const v = viewBoxOf(cam, 1440, 900);
    expect(v.x + v.w / 2).toBeCloseTo(2880 + 640, 6);
    expect(v.y + v.h / 2).toBeCloseTo(400, 6);
  });

  it("dragging the view box pans by the drag, scaled up to canvas px", () => {
    const m = mapFit(FRAMES)!;
    const start: Camera = { zoom: 0.5, x: 10, y: 20 };
    const cam = panByMap(start, 20, -10, m);
    const before = viewBoxOf(start, 1440, 900);
    const after = viewBoxOf(cam, 1440, 900);
    expect(cam.zoom).toBe(0.5);
    // The view box moved 20 map px right and 10 up: in map px, exactly the drag.
    expect((after.x - before.x) * m.s).toBeCloseTo(20, 6);
    expect((after.y - before.y) * m.s).toBeCloseTo(-10, 6);
  });
});

describe("empty and first-load canvas (SH-6)", () => {
  it("chooses between loading, the empty card, stopped and the frames", () => {
    expect(canvasState(false, 0, "running")).toBe("loading");
    expect(canvasState(false, 3, "stopped")).toBe("loading");
    expect(canvasState(true, 0, "running")).toBe("empty");
    // No routes beats a stopped app: there is nothing to dim.
    expect(canvasState(true, 0, "stopped")).toBe("empty");
    expect(canvasState(true, 3, "stopped")).toBe("stopped");
    expect(canvasState(true, 3, "running")).toBe("frames");
    expect(canvasState(true, 3, "none")).toBe("frames");
  });

  it("words the card for Pro and Simple", () => {
    expect(emptyWords("Ledgerly", "repo").title).toBe("No screens found in Ledgerly");
    expect(emptyWords(null, "repo").title).toBe("No screens found in this project");
    expect(emptyWords("Ledgerly", "draft").title).toBe("No pages found yet");
    expect(emptyWords("Ledgerly", "draft").body).not.toMatch(/route/i);
  });

  it("puts the no-routes card over a first open's one screen until it is closed or a second screen arrives (#1543)", () => {
    // No screen at all: the empty card, whatever the first run said.
    expect(canvasCard(true, 0, "running", false)).toBe("empty");
    expect(canvasCard(true, 0, "running", true)).toBe("empty");
    // An app with no routes, first open: its one screen, with the card over it.
    expect(canvasCard(true, 1, "running", true)).toBe("no-routes");
    expect(canvasCard(true, 1, "stopped", true)).toBe("no-routes");
    // Closed, a reopen (not a first run), or a second screen on the canvas: no card.
    expect(canvasCard(true, 1, "running", false)).toBeNull();
    expect(canvasCard(true, 2, "running", true)).toBeNull();
    // Still loading: nothing yet.
    expect(canvasCard(false, 1, "running", true)).toBeNull();
    expect(canvasCard(false, 0, "running", true)).toBeNull();
  });

  it("words the no-routes card for the screen under it, without routes in a draft", () => {
    const repo = emptyWords("Tally", "repo", "no-routes");
    expect(repo.title).toBe("No routes found in Tally");
    expect(repo.body).toMatch(/one screen/);
    // It never says it found nothing to open: the app is right there under it.
    expect(repo.body).not.toMatch(/found none/);
    expect(emptyWords(null, "repo", "no-routes").title).toBe("No routes found in this app");
    const draft = emptyWords("Tally", "draft", "no-routes");
    expect(`${draft.title} ${draft.body}`).not.toMatch(/route/i);
  });

  it("staggers the first open: 220 ms each, 40 ms apart", () => {
    expect(RISE_MS).toBe(220);
    expect([0, 1, 2, 5].map(riseDelay)).toEqual([0, 40, 80, 200]);
    expect(riseTotal(0)).toBe(0);
    expect(riseTotal(1)).toBe(220);
    expect(riseTotal(6)).toBe(5 * 40 + 220);
  });
});

describe("the minimap's key (SY-1)", () => {
  const key = (k: Partial<KeyboardEvent> & { key: string }, target: unknown = null) =>
    isMinimapKey({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, target: target as EventTarget | null, ...k });
  // An element as keys.ts's isTextField sees it, without a DOM.
  const el = (tagName: string, more: Record<string, unknown> = {}) => ({ tagName, closest: () => null, ...more });

  it("M toggles the minimap, but not with a modifier, held down, or while a text field has focus", () => {
    expect(key({ key: "m" })).toBe(true);
    expect(key({ key: "M" })).toBe(true);
    expect(key({ key: "m", metaKey: true })).toBe(false);
    expect(key({ key: "m", ctrlKey: true })).toBe(false);
    // ⌘⇧M is the depth switch (SY-1), ⇧M nothing of ours.
    expect(key({ key: "M", shiftKey: true })).toBe(false);
    expect(key({ key: "m", repeat: true })).toBe(false);
    expect(key({ key: "m" }, el("INPUT", { type: "text" }))).toBe(false);
    expect(key({ key: "m" }, el("TEXTAREA"))).toBe(false);
    expect(key({ key: "m" }, el("DIV", { isContentEditable: true }))).toBe(false);
    expect(key({ key: "m" }, el("BUTTON"))).toBe(true);
    // A checkbox isn't a text field (the same rule as the shell's other single keys).
    expect(key({ key: "m" }, el("INPUT", { type: "checkbox" }))).toBe(true);
    expect(key({ key: "\\", metaKey: true })).toBe(false);
  });

  it("⌘\\ hides the minimap with the chrome but leaves it open; M brings the chrome back with the minimap open", () => {
    const v = createViewStore();
    pressMinimapKey(v);
    expect(v.getState()).toMatchObject({ minimap: true, chromeHidden: false });
    v.getState().open("zoom");
    v.getState().toggleChrome();
    // Hiding closes the zoom menu like any popover; the minimap is still open, under the hidden chrome.
    expect(v.getState()).toMatchObject({ minimap: true, chromeHidden: true, popover: null });
    v.getState().toggleChrome();
    expect(v.getState()).toMatchObject({ minimap: true, chromeHidden: false });
    // M with the chrome hidden shows it again and keeps (or opens) the minimap, never closes it unseen.
    v.getState().toggleChrome();
    pressMinimapKey(v);
    expect(v.getState()).toMatchObject({ minimap: true, chromeHidden: false });
    pressMinimapKey(v);
    expect(v.getState().minimap).toBe(false);
    v.getState().toggleChrome();
    pressMinimapKey(v);
    expect(v.getState()).toMatchObject({ minimap: true, chromeHidden: false });
  });

  it("the view store keeps the minimap open until it is closed", () => {
    const v = createViewStore();
    expect(v.getState().minimap).toBe(false);
    v.getState().toggleMinimap();
    expect(v.getState().minimap).toBe(true);
    v.getState().open("zoom");
    v.getState().open(null);
    expect(v.getState().minimap).toBe(true);
    v.getState().toggleMinimap();
    expect(v.getState().minimap).toBe(false);
  });
});
