import { describe, expect, it } from "vitest";
import {
  addToFlow,
  connectScreens,
  createFlow,
  flowArrows,
  flowScreens,
  flowsOf,
  moveInFlow,
  presentRoute,
  removeFlow,
  removeFromFlow,
  renameFlow,
  addAllPages,
  addScreen,
  alignScreens,
  createSection,
  distributeScreens,
  EMPTY_SECTION,
  moveScreens,
  moveSection,
  removeSection,
  renameSection,
  SCREEN_GAP,
  screensInRect,
  SECTION_LABEL,
  SECTION_PAD,
  sectionOf,
  sectionsOf,
  TITLE_BAR,
  type WorkspaceDoc,
  dataStateOptions,
  defaultDoc,
  duplicateScreen,
  fitCamera,
  isFree,
  placeBox,
  placeScreen,
  placeScreens,
  type Bounds,
  type Screen,
  framesToStart,
  glideStep,
  MAX_LOADING,
  isVisible,
  MIN_LIVE_ZOOM,
  moveScreen,
  parseDoc,
  removeScreen,
  renameScreen,
  screenRoute,
  screenTitle,
  setScreenSettings,
  viewportLabel,
  zoomAt,
  MIN_TITLE_ZOOM,
  TITLE_HEIGHT,
  titleScale,
  addComponent,
  COMPONENT_CELL,
  COMPONENT_HEAD_H,
  COMPONENT_LABEL_W,
  COMPONENT_PAD,
  componentBox,
  componentNodeFor,
  componentNodeSize,
  componentSectionOf,
  componentsOf,
  extentWidth,
  extraBounds,
  moveComponent,
  removeComponent,
  resizeComponent,
  setComponentRows,
  setScreenStates,
  STATE_GAP,
  STATE_SCALE,
  stateFrames,
  stateLabel,
  stateRoute,
  statesFor,
  sectionBoxFor,
} from "./canvasModel.js";
import {
  addRoutesGrouped,
  AUTO_LAYOUT_CAP,
  examplesFromLinks,
  flowsFromLinks,
  layoutFromRoutes,
  matchRoute,
  missingPages,
  type PageLinks,
  removeSectionAndScreens,
  routeFor,
  routePath,
  type RouteRef,
  routesNeedingExample,
  SECTION_GAP,
  sectionNameFor,
  tidyCanvas,
  withoutEmptySections,
} from "./canvasAutoLayout.js";

const boxOf = (s: Screen): Bounds => ({ x: s.x, y: s.y - TITLE_BAR, w: s.w, h: s.h + TITLE_BAR });
const hit = (a: Bounds, b: Bounds) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** No two screens (title bars included) overlap. */
function expectNoOverlap(screens: Screen[], extra: Bounds[] = []) {
  const boxes = [...screens.map(boxOf), ...extra];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(hit(boxes[i]!, boxes[j]!), `boxes ${i} and ${j} overlap`).toBe(false);
}
const scr = (id: string, x: number, y: number, w = 1280, h = 800): Screen => ({ id, route: `/${id}`, viewport: "custom", x, y, w, h });

describe("placement (#522): new boxes never overlap screens or sections", () => {
  const D = 1280 + SCREEN_GAP; // one desktop screen plus the gap, across
  const V = 800 + TITLE_BAR + SCREEN_GAP; // and down

  it("goes right of the anchor when that's free", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0)] };
    expect(placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!)).toEqual({ x: D, y: 0 });
  });

  it("right blocked: goes below the anchor", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0), scr("b", D, 0)] };
    expect(placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!)).toEqual({ x: 0, y: V });
  });

  it("right and below blocked: the nearest free spot, never over anything", () => {
    // A boxed-in screen: neighbours right, below, and below-right.
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0), scr("b", D, 0), scr("c", 0, V), scr("d", D, V)] };
    const p = placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!);
    expectNoOverlap([...doc.screens, scr("new", p.x, p.y)]);
    expect(isFree(boxOf(scr("new", p.x, p.y)), doc.screens.map(boxOf))).toBe(true);
    expect([p.x, p.y]).toEqual([0, 2 * V]); // the nearest free spot: under the column below it
  });

  it("stays clear of sections too", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0)], sections: [{ id: "sec1", name: "S", x: D - 50, y: -500, w: 3000, h: 3000, screens: [] }] };
    const p = placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!);
    expect(isFree(boxOf(scr("new", p.x, p.y)), [...doc.screens.map(boxOf), doc.sections![0]!])).toBe(true);
    const r = duplicateScreen(doc, "a")!;
    expectNoOverlap(r.doc.screens, doc.sections);
  });

  it("a row of option slots next to a screen with a neighbour to its right lands in free space", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0), scr("b", D, 0)] };
    const slots = placeScreens(doc, doc.screens[0]!, 3);
    expect(slots).toHaveLength(3);
    expectNoOverlap([...doc.screens, ...slots.map((s, i) => scr(`o${i}`, s.x, s.y))]);
    // They still read as a row: same y, left to right.
    expect(new Set(slots.map((s) => s.y)).size).toBe(1);
  });

  it("property: over random crowded layouts, placed boxes never overlap anything (and keep the gap)", () => {
    let seed = 522;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let run = 0; run < 200; run++) {
      const screens: Screen[] = [];
      const n = 1 + Math.floor(rnd() * 12);
      for (let i = 0; i < n; i++) {
        const w = 300 + Math.floor(rnd() * 1500);
        const h = 300 + Math.floor(rnd() * 1000);
        screens.push(scr(`s${i}`, Math.floor(rnd() * 6000) - 3000, Math.floor(rnd() * 6000) - 3000, w, h)); // may overlap each other: placement mustn't care
      }
      const sections = rnd() < 0.5 ? [{ id: "sec", name: "S", x: Math.floor(rnd() * 4000) - 2000, y: Math.floor(rnd() * 4000) - 2000, w: 2000, h: 1500, screens: [] }] : [];
      const doc: WorkspaceDoc = { schemaVersion: 2, screens, ...(sections.length ? { sections } : {}) };
      const anchor = screens[Math.floor(rnd() * n)]!;
      const k = 1 + Math.floor(rnd() * 4);
      const slots = placeScreens(doc, anchor, k);
      const obstacles = [...screens.map(boxOf), ...sections];
      slots.forEach((s, i) => {
        const others = [...obstacles, ...slots.filter((_, j) => j !== i).map((o) => boxOf(scr("o", o.x, o.y, o.w, o.h)))];
        expect(isFree(boxOf(scr("x", s.x, s.y, s.w, s.h)), others)).toBe(true);
      });
      const dup = duplicateScreen(doc, anchor.id)!;
      const copy = dup.doc.screens.find((s) => s.id === dup.id)!;
      expect(isFree(boxOf(copy), obstacles)).toBe(true);
      const added = addScreen(doc, "/new", "phone");
      expect(isFree(boxOf(added.doc.screens.at(-1)!), obstacles)).toBe(true);
    }
  });

  it("placeBox honours a free preferred spot, and moves off a taken one", () => {
    const obs = [{ x: 0, y: 0, w: 100, h: 100 }];
    expect(placeBox(obs, { w: 50, h: 50 }, null, { x: 500, y: 500 })).toEqual({ x: 500, y: 500 });
    const p = placeBox(obs, { w: 50, h: 50 }, { x: 0, y: 0, w: 50, h: 50 }, { x: 10, y: 10 });
    expect(isFree({ ...p, w: 50, h: 50 }, obs)).toBe(true);
  });

  it("an empty section drawn over screens moves to free space; Add all pages avoids sections", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0)] };
    const { doc: d1, id } = createSection(doc, [], "S", { x: 640, y: 400 });
    const sec = sectionsOf(d1).find((s) => s.id === id)!;
    expect(isFree(sec, doc.screens.map(boxOf))).toBe(true);
    const d2 = addAllPages(d1, ["/x", "/y", "/z"], "desktop");
    expectNoOverlap(d2.screens, sectionsOf(d2));
  });
});

describe("canvas model (#327)", () => {
  it("parses a server response and drops malformed screens", () => {
    const doc = parseDoc({
      workspace: {
        schemaVersion: 2,
        screens: [
          { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
          { id: "b", route: "x", viewport: "desktop", x: 0, y: 0, w: 1, h: 1 },
          { id: "c", route: "/c", viewport: "watch", x: 0, y: 0, w: 1, h: 1 },
        ],
      },
    });
    expect(doc.screens.map((s) => s.id)).toEqual(["a"]);
  });

  it("adds a screen to the right of the others", () => {
    const { doc, id } = addScreen(defaultDoc(), "/settings", "phone");
    const s = doc.screens.find((x) => x.id === id)!;
    expect(s).toMatchObject({ route: "/settings", viewport: "phone", w: 390, h: 844, y: 0 });
    expect(s.x).toBeGreaterThan(1280);
  });

  it("adds every missing page in a grid below", () => {
    const doc = addAllPages(defaultDoc(), ["/", "/a", "/b", "/c", "/d"], "desktop");
    const added = doc.screens.slice(1);
    expect(added.map((s) => s.route)).toEqual(["/a", "/b", "/c", "/d"]);
    expect(new Set(added.map((s) => s.x)).size).toBe(2);
    expect(new Set(added.map((s) => s.y)).size).toBe(2);
    expect(Math.min(...added.map((s) => s.y))).toBeGreaterThan(800);
    expect(addAllPages(doc, ["/a"], "desktop")).toBe(doc);
  });

  it("moves, renames and removes", () => {
    let doc = moveScreen(defaultDoc(), "s1", 10.4, 20.6);
    expect(doc.screens[0]).toMatchObject({ x: 10, y: 21 });
    doc = renameScreen(doc, "s1", " Home ");
    expect(screenTitle(doc.screens[0]!)).toBe("Home");
    doc = renameScreen(doc, "s1", "");
    expect(screenTitle(doc.screens[0]!)).toBe("/");
    expect(removeScreen(doc, "s1").screens).toEqual([]);
  });

  it("zooms around a point and fits everything in view", () => {
    const cam = zoomAt({ x: 0, y: 0, zoom: 1 }, 2, 100, 100);
    expect(cam).toEqual({ x: -100, y: -100, zoom: 2 });
    const fit = fitCamera(defaultDoc().screens, 800, 600);
    expect(fit.zoom).toBeLessThan(1);
    expect(isVisible(defaultDoc().screens[0]!, fit, 800, 600)).toBe(true);
    expect(isVisible(defaultDoc().screens[0]!, { x: 5000, y: 0, zoom: 1 }, 800, 600)).toBe(false);
  });
});

describe("screen settings (#328)", () => {
  it("sets a preset, a custom size, a theme and a data state, and clears them", () => {
    let doc = setScreenSettings(defaultDoc(), "s1", { viewport: "phone", theme: "dark", dataState: "empty" });
    expect(doc.screens[0]).toMatchObject({ viewport: "phone", w: 390, h: 844, theme: "dark", dataState: "empty" });
    doc = setScreenSettings(doc, "s1", { w: 1000, h: 50 });
    expect(doc.screens[0]).toMatchObject({ viewport: "custom", w: 1000, h: 200 });
    expect(viewportLabel(doc.screens[0]!)).toBe("Custom 1000×200");
    doc = setScreenSettings(doc, "s1", { theme: null, dataState: null });
    expect(doc.screens[0]).not.toHaveProperty("theme");
    expect(doc.screens[0]).not.toHaveProperty("dataState");
    expect(setScreenSettings(doc, "s1", { theme: "<bad>" }).screens[0]).not.toHaveProperty("theme");
  });

  it("parses the new fields and a custom viewport", () => {
    const doc = parseDoc({ screens: [{ id: "a", route: "/", viewport: "custom", x: 0, y: 0, w: 900, h: 500, theme: "dark", dataState: "loading" }] });
    expect(doc.screens[0]).toEqual({ id: "a", route: "/", viewport: "custom", x: 0, y: 0, w: 900, h: 500, theme: "dark", dataState: "loading" });
  });

  it("duplicates next to the original; with its right taken, below it (#522)", () => {
    let doc = setScreenSettings(defaultDoc(), "s1", { theme: "dark" });
    const alone = duplicateScreen(doc, "s1")!;
    expect(alone.doc.screens[1]).toMatchObject({ route: "/", theme: "dark", x: 1280 + SCREEN_GAP, y: 0 });
    doc = addScreen(doc, "/b", "desktop").doc; // sits right of s1
    const r = duplicateScreen(doc, "s1")!;
    const copy = r.doc.screens.find((s) => s.id === r.id)!;
    expect(r.doc.screens.map((s) => s.id)).toEqual(["s1", r.id, "s2"]);
    expect(copy).toMatchObject({ route: "/", theme: "dark", x: 0, y: 800 + SCREEN_GAP + TITLE_BAR });
    expectNoOverlap(r.doc.screens);
    expect(duplicateScreen(doc, "nope")).toBeNull();
  });

  it("puts the data state in the frame's URL", () => {
    const s = { ...defaultDoc().screens[0]!, route: "/invoices" };
    const decl = { query: "state", values: ["empty", "error"] };
    expect(screenRoute(s, decl)).toBe("/invoices");
    expect(screenRoute({ ...s, dataState: "empty" }, decl)).toBe("/invoices?state=empty");
    expect(screenRoute({ ...s, dataState: "error" }, decl)).toBe("/invoices?state=error");
    expect(screenRoute({ ...s, dataState: "loading" }, decl)).toBe("/invoices?__inspa_requests=loading");
    expect(screenRoute({ ...s, dataState: "request-error" }, null)).toBe("/invoices?__inspa_requests=error");
    expect(screenRoute({ ...s, dataState: "empty" }, null)).toBe("/invoices");
    expect(dataStateOptions(decl).map((o) => o.id)).toEqual(["", "empty", "error", "loading", "request-error"]);
  });

  it("preload: starts every screen's frame, MAX_LOADING at a time, nearest the middle of the view first, at any zoom", () => {
    const s = defaultDoc().screens[0]!;
    const row = Array.from({ length: 12 }, (_, i) => ({ ...s, id: `m${i}`, x: i * 1400, y: 0, w: 1280, h: 800 }));
    // The view's middle (800 × 600, zoomed far out) is at canvas x 4000, nearest m2's middle (3440).
    const cam = { x: 0, y: 0, zoom: MIN_LIVE_ZOOM / 2 };
    const first = framesToStart(row, new Set(), 0, cam, 800, 600);
    expect(first).toHaveLength(MAX_LOADING);
    expect(first[0]).toBe("m2");
    // Two still loading: three more start, never one already started; off-screen ones too.
    const next = framesToStart(row, new Set(first), 2, cam, 800, 600);
    expect(next).toHaveLength(MAX_LOADING - 2);
    expect(next.some((id) => first.includes(id))).toBe(false);
    expect(framesToStart(row, new Set(first), MAX_LOADING, cam, 800, 600)).toEqual([]);
    // In the end every screen is started, whatever the camera.
    const all = new Set<string>();
    for (let i = 0; i < 10; i++) for (const id of framesToStart(row, all, 0, { x: 90000, y: 0, zoom: 3 }, 800, 600)) all.add(id);
    expect(all.size).toBe(row.length);
  });

  it("glideStep: the wheel's zoom glides about the pointer and lands exactly on its target", () => {
    const from = { x: 0, y: 0, zoom: 1 };
    const to = zoomAt(from, 2, 300, 200);
    let c = from;
    for (let i = 0; i < 200 && c !== to; i++) {
      c = glideStep(c, to, 300, 200, 0.3);
      // The canvas point under the pointer stays under it the whole way.
      expect((300 - c.x) / c.zoom).toBeCloseTo(300, 6);
      expect((200 - c.y) / c.zoom).toBeCloseTo(200, 6);
      expect(c.zoom).toBeGreaterThanOrEqual(1);
      expect(c.zoom).toBeLessThanOrEqual(2);
    }
    expect(c).toBe(to);
    // One step goes part of the way, on a log scale: 2^0.5 for half way.
    expect(glideStep(from, to, 300, 200, 0.5).zoom).toBeCloseTo(Math.SQRT2, 6);
    // A pan (same zoom) moves in a straight line.
    const pan = glideStep(from, { x: 100, y: -40, zoom: 1 }, 0, 0, 0.25);
    expect(pan).toEqual({ x: 25, y: -10, zoom: 1 });
  });

  it("per-screen branch (#386): main or the session, kept by parseDoc", () => {
    let doc = setScreenSettings(defaultDoc(), "s1", { branch: "main" });
    expect(doc.screens[0]!.branch).toBe("main");
    expect(parseDoc(JSON.parse(JSON.stringify(doc))).screens[0]!.branch).toBe("main");
    doc = setScreenSettings(doc, "s1", { branch: null });
    expect(doc.screens[0]).not.toHaveProperty("branch");
    expect(parseDoc({ screens: [{ ...defaultDoc().screens[0], branch: "other" }] }).screens[0]).not.toHaveProperty("branch");
  });
});

describe("sections, multi-select, align and distribute (#330)", () => {
  const two = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/settings", viewport: "phone", x: 1500, y: 200, w: 390, h: 844 },
      { id: "c", route: "/invoices", viewport: "desktop", x: 5000, y: 3000, w: 1280, h: 800 },
    ],
  });

  it("creates a named section around the selected screens, padded, with its label above them", () => {
    const { doc, id } = createSection(two(), ["a", "b"], "Onboarding");
    const sec = sectionsOf(doc).find((s) => s.id === id)!;
    expect(sec).toMatchObject({ name: "Onboarding", screens: ["a", "b"] });
    expect(sec.x).toBe(-SECTION_PAD);
    expect(sec.y).toBe(-TITLE_BAR - SECTION_PAD - SECTION_LABEL);
    expect(sec.x + sec.w).toBe(1890 + SECTION_PAD);
    expect(sec.y + sec.h).toBe(1044 + SECTION_PAD);
    expect(sectionOf(doc, "c")).toBeUndefined();
    // A screen moves from one section to a new one; an empty section is centred on the point.
    const again = createSection(doc, ["b"], "Billing – empty states");
    expect(sectionOf(again.doc, "b")?.name).toBe("Billing – empty states");
    expect(sectionOf(again.doc, "a")?.name).toBe("Onboarding");
    const empty = createSection(two(), [], "", { x: 100, y: 100 });
    expect(sectionsOf(empty.doc)[0]).toMatchObject({ name: "Section", x: 100 - EMPTY_SECTION.w / 2, w: EMPTY_SECTION.w, screens: [] });
  });

  it("moving a section moves its screens; renaming and removing it keep the screens", () => {
    const { doc, id } = createSection(two(), ["a", "b"], "Onboarding");
    const moved = moveSection(doc, id, 100.4, -50);
    expect(moved.screens.map((s) => [s.id, s.x, s.y])).toEqual([
      ["a", 100, -50],
      ["b", 1600, 150],
      ["c", 5000, 3000],
    ]);
    expect(sectionsOf(moved)[0]!.x).toBe(sectionsOf(doc)[0]!.x + 100);
    expect(sectionsOf(renameSection(moved, id, " Signup "))[0]!.name).toBe("Signup");
    const gone = removeSection(moved, id);
    expect(gone.sections).toBeUndefined();
    expect(gone.screens).toEqual(moved.screens);
  });

  it("a screen dropped into a section joins it, dragged out leaves it, and the section grows to fit", () => {
    const { doc, id } = createSection(two(), ["a"], "One");
    // c dropped with its centre inside the section.
    const sec = sectionsOf(doc)[0]!;
    const into = moveScreens(doc, ["c"], sec.x + 200 - 5000, sec.y + 300 - 3000);
    expect(sectionOf(into, "c")?.id).toBe(id);
    const grown = sectionsOf(into)[0]!;
    const c = into.screens.find((s) => s.id === "c")!;
    expect(grown.x + grown.w).toBeGreaterThanOrEqual(c.x + c.w + SECTION_PAD);
    // a dragged far away leaves it.
    const out = moveScreens(into, ["a"], 20_000, 0);
    expect(sectionOf(out, "a")).toBeUndefined();
    expect(sectionOf(out, "c")?.id).toBe(id);
    // Removing a screen takes it out of its section.
    expect(sectionsOf(removeScreen(out, "c"))[0]!.screens).toEqual([]);
  });

  it("moves several screens together", () => {
    const moved = moveScreens(two(), ["a", "b"], 10, 20);
    expect(moved.screens.map((s) => [s.x, s.y])).toEqual([
      [10, 20],
      [1510, 220],
      [5000, 3000],
    ]);
  });

  it("aligns left / top and distributes with even gaps", () => {
    expect(alignScreens(two(), ["b", "c"], "left").screens.map((s) => s.x)).toEqual([0, 1500, 1500]);
    expect(alignScreens(two(), ["a", "b", "c"], "top").screens.map((s) => s.y)).toEqual([0, 0, 0]);
    expect(alignScreens(two(), ["a"], "top")).toEqual(two());
    const d = distributeScreens(two(), ["a", "b", "c"], "horizontal");
    const [a, b, c] = d.screens;
    expect(a!.x).toBe(0);
    expect(c!.x).toBe(5000);
    expect(b!.x - (a!.x + a!.w)).toBe(c!.x - (b!.x + b!.w));
    const v = distributeScreens(two(), ["a", "b", "c"], "vertical").screens;
    expect(v[1]!.y - TITLE_BAR - (v[0]!.y + v[0]!.h)).toBe(v[2]!.y - TITLE_BAR - (v[1]!.y + v[1]!.h));
    // Overlapping screens get the default gap.
    const tight: WorkspaceDoc = { schemaVersion: 2, screens: two().screens.map((s) => ({ ...s, x: 0 })) };
    const spread = distributeScreens(tight, ["a", "b"], "horizontal").screens;
    expect(spread[1]!.x).toBe(1280 + SCREEN_GAP);
  });

  it("selects the screens a marquee touches, in any drag direction", () => {
    expect(screensInRect(two(), { x: -10, y: -10, w: 1600, h: 300 })).toEqual(["a", "b"]);
    expect(screensInRect(two(), { x: 6000, y: 3500, w: -100, h: -100 })).toEqual(["c"]);
  });

  it("parses sections from the server and drops bad members", () => {
    const doc = parseDoc({
      workspace: {
        ...two(),
        sections: [
          { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: ["a", "ghost"] },
          { id: "s2", name: "", x: 0, y: 0, w: 10, h: 10, screens: ["a", "b"] },
          { id: "s3", name: "Bad", x: "0", y: 0, w: 10, h: 10, screens: [] },
        ],
      },
    });
    expect(doc.sections).toEqual([
      { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: ["a"] },
      { id: "s2", name: "Section", x: 0, y: 0, w: 10, h: 10, screens: ["b"] },
    ]);
    expect(parseDoc({ workspace: two() }).sections).toBeUndefined();
  });
});

describe("flows (#331)", () => {
  const three = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
      { id: "c", route: "/invoices", viewport: "phone", x: 2800, y: 0, w: 390, h: 844, label: "Invoices", dataState: "loading" },
    ],
  });

  it("connects screens with arrows: a flow ending at the source grows, otherwise a new one starts", () => {
    const r1 = connectScreens(three(), "a", "b")!;
    expect(flowsOf(r1.doc)).toEqual([{ id: "flow1", name: "Flow 1", screens: ["a", "b"] }]);
    const r2 = connectScreens(r1.doc, "b", "c")!;
    expect(r2.id).toBe("flow1");
    expect(flowsOf(r2.doc)[0]!.screens).toEqual(["a", "b", "c"]);
    // Branching from the middle starts a second flow.
    const r3 = connectScreens(r2.doc, "a", "c")!;
    expect(flowsOf(r3.doc).map((f) => [f.name, f.screens])).toEqual([
      ["Flow 1", ["a", "b", "c"]],
      ["Flow 2", ["a", "c"]],
    ]);
    expect(connectScreens(r3.doc, "a", "a")).toBeNull();
    expect(connectScreens(r3.doc, "a", "ghost")).toBeNull();
  });

  it("creates, renames, orders and removes named flows; deleting a screen takes it out of flows", () => {
    const created = createFlow(three(), "Checkout", ["c", "ghost", "a", "c"]);
    const id = created.id;
    let doc = created.doc;
    expect(flowsOf(doc)).toEqual([{ id, name: "Checkout", screens: ["c", "a"] }]);
    doc = addToFlow(doc, id, "b");
    doc = addToFlow(doc, id, "b");
    expect(flowsOf(doc)[0]!.screens).toEqual(["c", "a", "b"]);
    doc = moveInFlow(doc, id, "b", -1);
    expect(flowsOf(doc)[0]!.screens).toEqual(["c", "b", "a"]);
    expect(moveInFlow(doc, id, "c", -1)).toBe(doc);
    doc = removeFromFlow(doc, id, "c");
    doc = renameFlow(doc, id, "  Onboarding ");
    expect(flowsOf(doc)).toEqual([{ id, name: "Onboarding", screens: ["b", "a"] }]);
    doc = removeScreen(doc, "a");
    expect(flowsOf(doc)[0]!.screens).toEqual(["b"]);
    expect(flowScreens(doc, flowsOf(doc)[0]!).map((s) => s.id)).toEqual(["b"]);
    doc = removeFlow(doc, id);
    expect(doc.flows).toBeUndefined();
    expect(createFlow(three(), "  ").doc.flows![0]!.name).toBe("Flow 1");
  });

  it("parses flows from the workspace file and round-trips them", () => {
    const { doc } = createFlow(three(), "Checkout", ["a", "b"]);
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    expect(parseDoc({ ...doc, flows: [{ id: "x", name: "", screens: ["a", "ghost", "a"] }, { id: "x", screens: [] }, { screens: ["a"] }] }).flows).toEqual([{ id: "x", name: "Flow", screens: ["a"] }]);
  });

  it("draws arrows between consecutive screens, edge to edge, following a drag", () => {
    const { doc } = createFlow(three(), "F", ["a", "b"]);
    const [arrow] = flowArrows(doc);
    // a's right edge to b's left edge, at the boxes' middle height (title bar included).
    expect(arrow).toEqual({ flow: "flow1", from: "a", to: "b", x1: 1280, y1: (800 - TITLE_BAR) / 2, x2: 1400, y2: (800 - TITLE_BAR) / 2 });
    const [moved] = flowArrows(doc, { ids: ["b"], dx: 100, dy: 0 });
    expect(moved!.x2).toBe(1500);
  });

  it("gives Present a route with the screen's data state and the present flag", () => {
    const c = three().screens[2]!;
    expect(presentRoute(c, null)).toMatch(/^\/invoices\?.*__inspa_present=1/);
    expect(presentRoute(c, null)).toContain("__inspa_requests=loading");
    expect(presentRoute(three().screens[0]!, null)).toBe("/?__inspa_present=1");
  });
});

describe("titles keep one size on screen (#1366)", () => {
  it("titleScale undoes the zoom from 25% to 200% and stops growing below 25%", () => {
    for (const zoom of [MIN_TITLE_ZOOM, 0.35, 1, 2]) expect(titleScale(zoom) * zoom).toBeCloseTo(1);
    expect(titleScale(0.05)).toBe(titleScale(MIN_TITLE_ZOOM));
    // On screen a title is TITLE_HEIGHT px; the room a screen keeps above it covers that at 100% and up.
    expect(TITLE_HEIGHT).toBeLessThanOrEqual(TITLE_BAR);
    // In a section, the padding above a screen holds its title down to 25% (28px / 0.25 = 112 canvas px).
    expect(SECTION_PAD + SECTION_LABEL + TITLE_BAR).toBeGreaterThanOrEqual(TITLE_HEIGHT / MIN_TITLE_ZOOM);
  });
});

describe("canvas auto layout (#1374)", () => {
  const route = (path: string): RouteRef => ({ path, dynamic: /(^|\/)(:|\*)/.test(path) });
  const APP = ["/", "/invoices", "/invoices/new", "/invoices/:id", "/invoices/:id/edit", "/customers", "/customers/:id", "/settings", "/settings/billing", "/settings/team", "/docs/*"].map(route);
  const sectionOfRoute = (doc: WorkspaceDoc, path: string) => sectionOf(doc, doc.screens.find((s) => s.route === path)!.id)?.name;
  const inside = (b: Bounds, s: Screen) => s.x >= b.x && s.y - TITLE_BAR >= b.y && s.x + s.w <= b.x + b.w && s.y + s.h <= b.y + b.h;

  it("matches real URLs to route patterns and names sections from the first path segment", () => {
    expect(matchRoute("/invoices/:id", "/invoices/1042")).toBe(true);
    expect(matchRoute("/invoices/:id", "/invoices")).toBe(false);
    expect(matchRoute("/invoices/:id", "/invoices/1042/edit")).toBe(false);
    expect(matchRoute("/docs/*", "/docs/a/b")).toBe(true);
    expect(routeFor(APP, "/invoices/new")?.path).toBe("/invoices/new");
    expect(routeFor(APP, "/invoices/7?tab=1")?.path).toBe("/invoices/:id");
    expect(routeFor(APP, "/nowhere")).toBeUndefined();
    expect(routePath("/invoices/?x=1#top")).toBe("/invoices");
    expect(["/", "/invoices/:id", "/user-settings", "/:org/home"].map(sectionNameFor)).toEqual(["Home", "Invoices", "User settings", "Pages"]);
  });

  it("first run: one screen per page, in sections named from the first path segment, nothing overlapping", () => {
    const laid = layoutFromRoutes(APP)!;
    // Routes with parameters are not guessed: 7 pages, 4 sections, in route order.
    expect(laid.doc.screens.map((s) => s.route)).toEqual(["/", "/invoices", "/invoices/new", "/customers", "/settings", "/settings/billing", "/settings/team"]);
    expect([laid.screens, laid.sections, laid.more]).toEqual([7, 4, []]);
    expect(sectionsOf(laid.doc).map((s) => [s.name, s.screens.length])).toEqual([
      ["Home", 1],
      ["Invoices", 2],
      ["Customers", 1],
      ["Settings", 3],
    ]);
    expect(laid.doc.screens.every((s) => s.viewport === "desktop" && s.w === 1280)).toBe(true);
    const secs = sectionsOf(laid.doc);
    for (const sec of secs) for (const id of sec.screens) expect(inside(sec, laid.doc.screens.find((s) => s.id === id)!)).toBe(true);
    for (let i = 0; i < secs.length; i++) for (let j = i + 1; j < secs.length; j++) expect(hit(secs[i]!, secs[j]!), `${secs[i]!.name} over ${secs[j]!.name}`).toBe(false);
    expectNoOverlap(laid.doc.screens);
    // A section's name is drawn above it at up to 28px / 25% = 112 canvas px: the gap leaves room.
    expect(SECTION_GAP).toBeGreaterThan(TITLE_HEIGHT / MIN_TITLE_ZOOM);
    expect(parseDoc(JSON.parse(JSON.stringify(laid.doc)))).toEqual(laid.doc);
  });

  it("first run: at most 24 screens, the rest offered; no pages means no layout", () => {
    const many = Array.from({ length: 36 }, (_, i) => route(`/area${i % 6}/page${i}`));
    const laid = layoutFromRoutes(many)!;
    expect(laid.doc.screens).toHaveLength(AUTO_LAYOUT_CAP);
    expect(laid.more).toHaveLength(12);
    expect(missingPages(laid.doc, many)).toEqual(laid.more);
    expectNoOverlap(laid.doc.screens);
    // "Add 12 more" puts them in their sections.
    const all = addRoutesGrouped(laid.doc, laid.more, many);
    expect(all.screens).toHaveLength(36);
    expect(missingPages(all, many)).toEqual([]);
    expect(sectionsOf(all).map((s) => s.screens.length)).toEqual([6, 6, 6, 6, 6, 6]);
    expectNoOverlap(all.screens);
    expect(layoutFromRoutes([route("/invoices/:id")])).toBeNull();
    expect(layoutFromRoutes([])).toBeNull();
  });

  it("routes with parameters need an example; a link found on another screen gives one, in its section", () => {
    const laid = layoutFromRoutes(APP)!;
    expect(routesNeedingExample(laid.doc, APP)).toEqual(["/invoices/:id", "/invoices/:id/edit", "/customers/:id", "/docs/*"]);
    const pages: PageLinks = {
      "/invoices": { links: ["/invoices/new", "/invoices/1042", "/invoices/1043"], nav: ["/", "/customers", "/settings"] },
      "/customers": { links: [], nav: ["/", "/invoices", "/settings"] },
    };
    // /invoices/new is a page of its own, not an example of /invoices/:id.
    expect(examplesFromLinks(laid.doc, APP, pages)).toEqual([{ pattern: "/invoices/:id", path: "/invoices/1042" }]);
    const next = addRoutesGrouped(laid.doc, ["/invoices/1042"], APP);
    expect(sectionOfRoute(next, "/invoices/1042")).toBe("Invoices");
    expect(routesNeedingExample(next, APP)).toEqual(["/invoices/:id/edit", "/customers/:id", "/docs/*"]);
    expect(examplesFromLinks(next, APP, pages)).toEqual([]);
    expectNoOverlap(next.screens);
    // Adding it again changes nothing.
    expect(addRoutesGrouped(next, ["/invoices/1042/"], APP)).toBe(next);
  });

  it("links between screens become flows named for the section; navigation is left out", () => {
    const doc = addRoutesGrouped(layoutFromRoutes(APP)!.doc, ["/invoices/1042", "/invoices/1042/edit"], APP);
    const id = (path: string) => doc.screens.find((s) => s.route === path)!.id;
    const nav = ["/", "/invoices", "/customers", "/settings"];
    const pages: PageLinks = {
      "/": { links: [], nav },
      "/invoices": { links: ["/invoices/1042", "/invoices/new"], nav },
      "/invoices/1042": { links: ["/invoices/1042/edit", "/customers"], nav },
      "/invoices/1042/edit": { links: ["/invoices/1042"], nav },
      "/settings": { links: ["/settings/billing"], nav },
    };
    const linked = flowsFromLinks(doc, pages);
    expect(flowsOf(linked.doc).map((f) => [f.name, f.screens])).toEqual([
      ["Invoices", [id("/invoices"), id("/invoices/1042"), id("/invoices/1042/edit")]],
      ["Invoices 2", [id("/invoices"), id("/invoices/new")]],
      ["Settings", [id("/settings"), id("/settings/billing")]],
      // /invoices/1042 → /customers is a link in the page's content, so it is an arrow even though the nav has /customers too.
      // The edit page's link back to /invoices/1042 is not: that pair is joined already.
      ["Invoices 3", [id("/invoices/1042"), id("/customers")]],
    ]);
    expect([linked.flows, linked.arrows]).toEqual([4, 5]);
    // Every arrow is a real link.
    for (const a of flowArrows(linked.doc)) {
      const from = doc.screens.find((s) => s.id === a.from)!.route;
      const to = doc.screens.find((s) => s.id === a.to)!.route;
      expect(pages[from]!.links, `${from} → ${to}`).toContain(to);
    }
    // Running it again adds nothing.
    expect(flowsFromLinks(linked.doc, pages)).toEqual({ doc: linked.doc, flows: 0, arrows: 0 });
    expect(flowsFromLinks(doc, {})).toEqual({ doc, flows: 0, arrows: 0 });
  });

  it("an app that marks no navigation: a link nearly every page has is taken for navigation", () => {
    const doc = layoutFromRoutes(["/a", "/b", "/c", "/d"].map(route))!.doc;
    const id = (path: string) => doc.screens.find((s) => s.route === path)!.id;
    const menu = ["/a", "/b", "/c", "/d"];
    const pages: PageLinks = Object.fromEntries(menu.map((p) => [p, { links: menu, nav: [] }]));
    expect(flowsFromLinks(doc, pages).flows).toBe(0);
    const linked = flowsFromLinks(doc, { ...pages, "/a": { links: menu, nav: [] }, "/b": { links: menu, nav: [] }, "/c": { links: ["/a", "/b"], nav: [] }, "/d": { links: ["/a", "/b"], nav: [] } });
    // /c and /d are linked from /a and /b only: content links. /a and /b are on every page: navigation.
    expect(flowsOf(linked.doc).map((f) => f.screens)).toEqual([
      [id("/a"), id("/c")],
      [id("/a"), id("/d")],
      [id("/b"), id("/c")],
      [id("/b"), id("/d")],
    ]);
  });

  it("Tidy: sections in route order, empty ones removed, manual positions inside a section kept unless reset", () => {
    let doc = layoutFromRoutes(APP)!.doc;
    const settings = doc.screens.find((s) => s.route === "/settings")!;
    const billing = doc.screens.find((s) => s.route === "/settings/billing")!;
    // The designer moves a screen inside its section, drags the Settings section far away and leaves an empty one.
    doc = moveScreens(doc, [billing.id], 40, 300);
    doc = moveSection(doc, sectionOf(doc, settings.id)!.id, -9000, 5000);
    doc = createSection(doc, [], "Scratch", { x: 20000, y: 0 }).doc;
    const offset = (d: WorkspaceDoc) => {
      const a = d.screens.find((s) => s.id === settings.id)!;
      const b = d.screens.find((s) => s.id === billing.id)!;
      return [b.x - a.x, b.y - a.y];
    };
    const before = offset(doc);
    expect(before).toEqual([1280 + SCREEN_GAP + 40, 300]);

    const tidy = tidyCanvas(doc, APP);
    expect(sectionsOf(tidy).map((s) => s.name)).toEqual(["Home", "Invoices", "Customers", "Settings"]);
    expect(offset(tidy)).toEqual(before);
    const secs = sectionsOf(tidy);
    for (let i = 0; i < secs.length; i++) for (let j = i + 1; j < secs.length; j++) expect(hit(secs[i]!, secs[j]!)).toBe(false);
    for (const sec of secs) for (const sid of sec.screens) expect(inside(sec, tidy.screens.find((s) => s.id === sid)!)).toBe(true);
    // Reading order: left to right, then down.
    for (let i = 1; i < secs.length; i++) expect(secs[i]!.y > secs[i - 1]!.y || secs[i]!.x > secs[i - 1]!.x).toBe(true);
    expect(tidy.screens.map((s) => s.id)).toEqual(doc.screens.map((s) => s.id));

    // Shift + Tidy lines the screens up again.
    const reset = tidyCanvas(doc, APP, { reset: true });
    expect(offset(reset)).toEqual([1280 + SCREEN_GAP, 0]);
    // The same layout as the first run's, from the canvas's current top-left corner.
    const shape = (d: WorkspaceDoc) => sectionsOf(d).map((sec) => [sec.name, sec.x - sectionsOf(d)[0]!.x, sec.y - sectionsOf(d)[0]!.y, sec.w, sec.h]);
    expect(shape(reset)).toEqual(shape(layoutFromRoutes(APP)!.doc));
    // Tidy twice changes nothing more.
    expect(tidyCanvas(tidy, APP)).toEqual(tidy);
  });

  it("Tidy keeps screens that are in no section together, and flows as they are", () => {
    let doc: WorkspaceDoc = {
      schemaVersion: 2,
      screens: [
        { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/settings", viewport: "phone", x: 1500, y: 300, w: 390, h: 844 },
        { id: "c", route: "/invoices", viewport: "desktop", x: 300, y: 200, w: 1280, h: 800 },
      ],
    };
    // A section saved over a screen it doesn't hold (an older layout: Wrap in section now takes that screen in too).
    doc = { ...doc, sections: [{ id: "sec1", name: "Invoices", ...sectionBoxFor([doc.screens[2]!])!, screens: ["c"] }] };
    doc = createFlow(doc, "F", ["a", "c"]).doc;
    const tidy = tidyCanvas(doc, APP);
    const at = (id: string) => tidy.screens.find((s) => s.id === id)!;
    expect([at("b").x - at("a").x, at("b").y - at("a").y]).toEqual([1500, 300]);
    expect(hit(sectionsOf(tidy)[0]!, boxOf(at("a")))).toBe(false);
    expect(hit(sectionsOf(tidy)[0]!, boxOf(at("b")))).toBe(false);
    expect(flowsOf(tidy)).toEqual(flowsOf(doc));
    expect(tidyCanvas({ schemaVersion: 2, screens: [] }, APP)).toEqual({ schemaVersion: 2, screens: [] });
  });

  it("empty sections (#1137): a section whose screens all move to a new one goes away; deleting a section can take its screens", () => {
    const base: WorkspaceDoc = {
      schemaVersion: 2,
      screens: [
        { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/customers", viewport: "desktop", x: 1500, y: 0, w: 1280, h: 800 },
      ],
    };
    const one = createSection(base, ["b"], "Section");
    const two = createSection(one.doc, ["a", "b"], "Both");
    expect(sectionsOf(two.doc).map((s) => [s.name, s.screens])).toEqual([["Both", ["a", "b"]]]);
    // An empty section the designer made on purpose stays until Tidy.
    const withEmpty = createSection(two.doc, [], "Later", { x: 9000, y: 0 }).doc;
    expect(sectionsOf(createSection(withEmpty, ["a"], "A").doc).map((s) => s.name)).toEqual(["Both", "Later", "A"]);
    expect(sectionsOf(withoutEmptySections(withEmpty)).map((s) => s.name)).toEqual(["Both"]);
    const gone = removeSectionAndScreens(createFlow(two.doc, "F", ["a", "b"]).doc, two.id);
    expect([gone.screens, gone.sections, flowsOf(gone)[0]!.screens]).toEqual([[], undefined, []]);
  });
});

describe("workspace schema version 2 (#1375, #1377)", () => {
  it("reads a version 1 document as it is and writes version 2", () => {
    const v1 = {
      schemaVersion: 1,
      screens: [{ id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
      sections: [{ id: "sec1", name: "Home", x: -80, y: -120, w: 1440, h: 1000, screens: ["a"] }],
      flows: [{ id: "flow1", name: "Start", screens: ["a"] }],
    };
    expect(parseDoc(v1)).toEqual({ ...v1, schemaVersion: 2 });
    expect(defaultDoc().schemaVersion).toBe(2);
  });

  it("keeps a screen's states, component nodes and a section's nodes; drops malformed ones", () => {
    const doc = parseDoc({
      schemaVersion: 2,
      screens: [{ id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, states: ["empty", "empty", "<b>", "loading"] }],
      sections: [
        { id: "sec1", name: "System", x: 0, y: 0, w: 10, h: 10, screens: [], components: ["c1", "ghost"] },
        { id: "sec2", name: "Other", x: 0, y: 0, w: 10, h: 10, screens: [], components: ["c1"] },
      ],
      components: [
        { id: "c1", name: "Button", file: "src/components/Button.tsx", x: 10, y: 20, w: 700, h: 400, rows: [{ prop: "variant", values: ["primary", "primary", "secondary"] }, { prop: "size", values: [] }] },
        { id: "c1", name: "Dup", file: "src/Dup.tsx", x: 0, y: 0, w: 1, h: 1 },
        { id: "c2", name: "Card", file: "", x: 0, y: 0, w: 1, h: 1 },
        { id: "c3", name: "Pill", file: "src/Pill.tsx", x: 0, y: 0, w: 0, h: 1 },
      ],
    });
    expect(doc.screens[0]!.states).toEqual(["empty", "loading"]);
    expect(doc.components).toEqual([{ id: "c1", name: "Button", file: "src/components/Button.tsx", x: 10, y: 20, w: 700, h: 400, rows: [{ prop: "variant", values: ["primary", "secondary"] }] }]);
    expect(sectionsOf(doc).map((s) => s.components)).toEqual([["c1"], undefined]);
    // Round trip.
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});

describe("states beside a screen (#1375)", () => {
  const base = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
      { id: "c", route: "/help", viewport: "desktop", x: 0, y: 1000, w: 1280, h: 800 },
    ],
  });
  const decl = { query: "state", values: ["empty", "error"] };

  it("offers every declared data state, then Loading and Request error, without the screen's own state", () => {
    expect(statesFor({}, decl)).toEqual(["empty", "error", "loading", "request-error"]);
    expect(statesFor({}, null)).toEqual(["loading", "request-error"]);
    expect(statesFor({ dataState: "empty" }, decl)).toEqual(["error", "loading", "request-error"]);
    expect(stateLabel("request-error")).toBe("Request error");
  });

  it("lays the frames out in a row beside the screen, smaller, titled with the state", () => {
    const doc = setScreenStates(base(), "a", statesFor({}, decl));
    const a = doc.screens.find((s) => s.id === "a")!;
    const frames = stateFrames(a);
    expect(frames.map((f) => f.label)).toEqual(["Empty", "Error", "Loading", "Request error"]);
    const w = 1280 * STATE_SCALE;
    expect(frames.map((f) => [f.x, f.y, f.w, f.h])).toEqual([0, 1, 2, 3].map((i) => [1280 + STATE_GAP + i * (w + STATE_GAP), 0, w, 800 * STATE_SCALE]));
    expect(extentWidth(a)).toBe(1280 + 4 * (STATE_GAP + w));
    expect(stateRoute(a, "empty", decl)).toBe("/invoices?state=empty");
    expect(stateRoute(a, "loading", decl)).toBe(screenRoute({ ...a, dataState: "loading" }, decl));
  });

  it("makes room: a screen the row would cover moves right, past it; others stay", () => {
    const doc = setScreenStates(base(), "a", ["empty", "error"]);
    const [a, b, c] = doc.screens as [Screen, Screen, Screen];
    expect(b.x).toBe(a.x + extentWidth(a) + SCREEN_GAP);
    expect(b.y).toBe(0);
    expect(c).toEqual(base().screens[2]);
    // Nothing overlaps the row now, and a new screen keeps clear of it.
    const row = stateFrames(a);
    expect(row.every((f) => f.x + f.w <= b.x)).toBe(true);
    const added = addScreen(doc, "/new", "desktop").doc.screens.at(-1)!;
    expect(isFree({ x: added.x, y: added.y - TITLE_BAR, w: added.w, h: added.h + TITLE_BAR }, [{ x: a.x, y: -TITLE_BAR, w: extentWidth(a), h: 800 + TITLE_BAR }], 0)).toBe(true);
  });

  it("the frames follow the screen when it moves and go when the control is turned off or the screen is removed", () => {
    const on = setScreenStates(base(), "a", ["empty"]);
    const moved = moveScreens(on, ["a"], 300, 50);
    expect(stateFrames(moved.screens.find((s) => s.id === "a")!)[0]).toMatchObject({ x: 300 + 1280 + STATE_GAP, y: 50 });
    const off = setScreenStates(on, "a", null);
    expect(off.screens.find((s) => s.id === "a")!.states).toBeUndefined();
    expect(removeScreen(on, "a").screens.some((s) => s.states)).toBe(false);
    // The section around a screen holds its row of states too.
    const sec = createSection(on, ["a"], "Billing");
    const box = sectionsOf(sec.doc)[0]!;
    expect(box.x + box.w).toBe(extentWidth(on.screens[0]!) + SECTION_PAD);
  });
});

describe("component nodes (#1377)", () => {
  const base = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [{ id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    sections: [{ id: "sec1", name: "System", x: 2000, y: -200, w: 1600, h: 1000, screens: [] }],
  });
  const button = { name: "Button", file: "src/components/Button.tsx" };
  const size = componentNodeSize(2, 3);

  it("sizes a card for its grid", () => {
    expect(size).toEqual({ w: COMPONENT_PAD * 2 + COMPONENT_LABEL_W + 3 * COMPONENT_CELL.w, h: COMPONENT_PAD + COMPONENT_HEAD_H + 2 * COMPONENT_CELL.h });
    expect(componentNodeSize(0, 0)).toEqual(componentNodeSize(1, 1));
  });

  it("adds a node in free space, once per component, and never over a screen", () => {
    const r = addComponent(base(), button, size);
    const node = componentsOf(r.doc)[0]!;
    expect(node).toMatchObject({ id: "c1", ...button, ...size });
    expect(isFree(componentBox(node), obstaclesOfScreens(r.doc), 0)).toBe(true);
    // The same component again: the node that is there.
    const again = addComponent(r.doc, button, size);
    expect(again.doc).toBe(r.doc);
    expect(again.id).toBe("c1");
    expect(componentNodeFor(r.doc, button)?.id).toBe("c1");
    // A new screen keeps clear of the node.
    const s = addScreen(r.doc, "/x", "desktop").doc.screens.at(-1)!;
    expect(isFree({ x: s.x, y: s.y - TITLE_BAR, w: s.w, h: s.h + TITLE_BAR }, [componentBox(node)], 0)).toBe(true);
  });

  it("a node dropped in a section sits in it, moves with it, and leaves when dragged out", () => {
    const r = addComponent(base(), button, size, { x: 2200, y: 0 });
    expect(componentsOf(r.doc)[0]).toMatchObject({ x: 2200, y: 0 });
    expect(componentSectionOf(r.doc, r.id)?.id).toBe("sec1");
    const moved = moveSection(r.doc, "sec1", 100, -40);
    expect(componentsOf(moved)[0]).toMatchObject({ x: 2300, y: -40 });
    const out = moveComponent(moved, r.id, -6000, 0);
    expect(componentSectionOf(out, r.id)).toBeUndefined();
    expect(sectionsOf(out)[0]!.components).toBeUndefined();
    const back = moveComponent(out, r.id, 6000, 0);
    expect(componentSectionOf(back, r.id)?.id).toBe("sec1");
  });

  it("saves the rows the designer confirmed, resizes the card, and removes a node from its section too", () => {
    const r = addComponent(base(), button, size, { x: 2200, y: 0 });
    const rows = [{ prop: "variant", values: ["primary", "secondary", "secondary"] }, { prop: "size", values: [] }];
    const next = setComponentRows(r.doc, r.id, rows, componentNodeSize(2, 3));
    expect(componentsOf(next)[0]!.rows).toEqual([{ prop: "variant", values: ["primary", "secondary"] }]);
    expect(resizeComponent(next, r.id, componentNodeSize(2, 3))).toBe(next);
    expect(componentsOf(resizeComponent(next, r.id, { w: 500, h: 300 }))[0]).toMatchObject({ w: 500, h: 300 });
    const gone = removeComponent(next, r.id);
    expect(gone.components).toBeUndefined();
    expect(sectionsOf(gone)[0]!.components).toBeUndefined();
    // Saved and read back.
    expect(parseDoc(JSON.parse(JSON.stringify(next)))).toEqual(next);
    expect(extraBounds(next)).toHaveLength(2);
  });
});

describe("Tidy and component nodes (#1377)", () => {
  const routes = [{ path: "/a", dynamic: false }, { path: "/b", dynamic: false }];
  const doc = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/a", viewport: "desktop", x: 5000, y: 300, w: 1280, h: 800 },
      { id: "b", route: "/b", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    ],
    sections: [
      { id: "secA", name: "A", x: 4920, y: 180, w: 2900, h: 1000, screens: ["a"], components: ["c1"] },
      { id: "secB", name: "B", x: -80, y: -120, w: 1440, h: 1000, screens: ["b"] },
      { id: "secS", name: "System", x: 9000, y: 0, w: 1000, h: 800, screens: [], components: ["c2"] },
      { id: "secE", name: "Empty", x: 20000, y: 0, w: 500, h: 500, screens: [] },
    ],
    components: [
      { id: "c1", name: "Button", file: "src/Button.tsx", x: 6400, y: 300, w: 700, h: 400 },
      { id: "c2", name: "Card", file: "src/Card.tsx", x: 9100, y: 100, w: 500, h: 300 },
      { id: "c3", name: "Pill", file: "src/Pill.tsx", x: -3000, y: 0, w: 500, h: 300 },
    ],
  });

  it("a section's nodes move with it and count for its size; a section of nodes only is kept; loose nodes stay", () => {
    const tidy = tidyCanvas(doc(), routes);
    expect(sectionsOf(tidy).map((s) => s.name)).toEqual(["A", "B", "System"]);
    const [secA, secB, secS] = sectionsOf(tidy) as unknown as [Bounds, Bounds, Bounds];
    const a = tidy.screens.find((s) => s.id === "a")!;
    const [c1, c2, c3] = componentsOf(tidy);
    // The node kept its place beside its screen, inside the section's box.
    expect([c1!.x - a.x, c1!.y - a.y]).toEqual([1400, 0]);
    expect(c1!.x + c1!.w + SECTION_PAD).toBe(secA.x + secA.w);
    expect(c2!.x).toBeGreaterThanOrEqual(secS.x + SECTION_PAD);
    expect(c2!.x + c2!.w + SECTION_PAD).toBeLessThanOrEqual(secS.x + secS.w);
    expect(c3).toEqual(doc().components![2]);
    // No two sections overlap.
    for (const [p, q] of [[secA, secB], [secA, secS], [secB, secS]] as const) expect(isFree(p, [q], 0)).toBe(true);
    // Tidy twice is the same canvas.
    expect(tidyCanvas(tidy, routes)).toEqual(tidy);
  });

  it("with reset the nodes go in a row under the section's screens", () => {
    const tidy = tidyCanvas(doc(), routes, { reset: true });
    const a = tidy.screens.find((s) => s.id === "a")!;
    const c1 = componentsOf(tidy)[0]!;
    expect([c1.x, c1.y]).toEqual([a.x, a.y + a.h + SCREEN_GAP + TITLE_BAR]);
  });
});

/** The screens' boxes (title bars included), for overlap checks. */
function obstaclesOfScreens(doc: WorkspaceDoc): Bounds[] {
  return doc.screens.map((s) => ({ x: s.x, y: s.y - TITLE_BAR, w: s.w, h: s.h + TITLE_BAR }));
}

describe("desktop sizes", () => {
  it("keeps a desktop screen desktop at a preset ratio, and labels it", async () => {
    const { setScreenSettings, viewportLabel, DESKTOP_SIZES, defaultDoc } = await import("./canvasModel.js");
    const doc = defaultDoc();
    const hd = DESKTOP_SIZES.find((d) => d.label === "16:9 HD")!;
    const next = setScreenSettings(doc, doc.screens[0]!.id, { viewport: "desktop", w: hd.w, h: hd.h });
    const s = next.screens[0]!;
    expect([s.viewport, s.w, s.h]).toEqual(["desktop", 1920, 1080]);
    // 1920×1080 is also the Full HD preset, which names it.
    expect(viewportLabel(s)).toBe("Full HD");
    const wide = setScreenSettings(doc, doc.screens[0]!.id, { viewport: "desktop", w: 2560, h: 1080 }).screens[0]!;
    expect(viewportLabel(wide)).toBe("Desktop 21:9");
    expect(viewportLabel(setScreenSettings(next, s.id, { viewport: "desktop" }).screens[0]!)).toBe("Desktop");
  });
});

describe("resolution presets", () => {
  it("groups every preset under Desktop, Laptop, Tablet or Mobile, with unique ids and the asked-for sizes", async () => {
    const { RESOLUTION_PRESETS, DEVICE_GROUPS } = await import("./canvasModel.js");
    expect(DEVICE_GROUPS.map((g) => g.label)).toEqual(["Desktop", "Laptop", "Tablet", "Mobile"]);
    expect(new Set(RESOLUTION_PRESETS.map((p) => p.id)).size).toBe(RESOLUTION_PRESETS.length);
    const size = (id: string) => RESOLUTION_PRESETS.find((p) => p.id === id)!;
    expect([size("desktop-1440"), size("desktop-1920"), size("laptop-1366"), size("ipad"), size("ipad-pro-13"), size("iphone-15"), size("iphone-se"), size("pixel-8"), size("android-small")].map((p) => `${p.group} ${p.w}×${p.h}`)).toEqual([
      "desktop 1440×900",
      "desktop 1920×1080",
      "laptop 1366×768",
      "tablet 768×1024",
      "tablet 1024×1366",
      "mobile 393×852",
      "mobile 375×667",
      "mobile 412×915",
      "mobile 360×800",
    ]);
    for (const g of DEVICE_GROUPS) expect(RESOLUTION_PRESETS.some((p) => p.group === g.id)).toBe(true);
  });

  it("resolves size ids: the old classes keep their sizes, presets map to a class, landscape rotates tablets and phones only", async () => {
    const { resolveSize } = await import("./canvasModel.js");
    expect(resolveSize("desktop")).toEqual({ viewport: "desktop", w: 1280, h: 800 });
    expect(resolveSize("tablet")).toEqual({ viewport: "tablet", w: 768, h: 1024 });
    expect(resolveSize("phone")).toEqual({ viewport: "phone", w: 390, h: 844 });
    expect(resolveSize("laptop-1536")).toEqual({ viewport: "desktop", w: 1536, h: 864 });
    expect(resolveSize("iphone-15")).toEqual({ viewport: "phone", w: 393, h: 852 });
    expect(resolveSize("ipad:landscape")).toEqual({ viewport: "tablet", w: 1024, h: 768 });
    expect(resolveSize("desktop-1920:landscape")).toEqual({ viewport: "desktop", w: 1920, h: 1080 });
    expect(resolveSize("custom")).toBeUndefined();
    expect(resolveSize("nope")).toBeUndefined();
  });

  it("finds a screen's preset either way round, and its size id (the old class ids for the default sizes)", async () => {
    const { presetOf, sizeIdOf } = await import("./canvasModel.js");
    expect(presetOf({ viewport: "phone", w: 393, h: 852 })?.preset.id).toBe("iphone-15");
    expect(presetOf({ viewport: "phone", w: 852, h: 393 })).toMatchObject({ preset: { id: "iphone-15" }, landscape: true });
    expect(presetOf({ viewport: "custom", w: 393, h: 852 })).toBeUndefined();
    // A size of another class is not that class's preset.
    expect(presetOf({ viewport: "desktop", w: 393, h: 852 })).toBeUndefined();
    expect(sizeIdOf({ viewport: "desktop", w: 1280, h: 800 })).toBe("desktop");
    expect(sizeIdOf({ viewport: "tablet", w: 768, h: 1024 })).toBe("tablet");
    expect(sizeIdOf({ viewport: "tablet", w: 1024, h: 768 })).toBe("ipad:landscape");
    expect(sizeIdOf({ viewport: "phone", w: 390, h: 844 })).toBe("phone");
    expect(sizeIdOf({ viewport: "desktop", w: 1920, h: 1080 })).toBe("desktop-1920");
    expect(sizeIdOf({ viewport: "desktop", w: 1111, h: 777 })).toBe("desktop");
    expect(sizeIdOf({ viewport: "custom", w: 1111, h: 777 })).toBe("custom");
  });

  it("applies a preset, rotates it and labels it; a typed size still makes the screen custom", async () => {
    const { defaultDoc, rotateSettings, setScreenSettings, sizeSettings, viewportLabel } = await import("./canvasModel.js");
    const doc = defaultDoc();
    const id = doc.screens[0]!.id;
    const phone = setScreenSettings(doc, id, sizeSettings("iphone-15"));
    const s = phone.screens[0]!;
    expect([s.viewport, s.w, s.h]).toEqual(["phone", 393, 852]);
    expect(viewportLabel(s)).toBe("iPhone 15");
    const turned = setScreenSettings(phone, id, rotateSettings(s)).screens[0]!;
    expect([turned.viewport, turned.w, turned.h]).toEqual(["phone", 852, 393]);
    expect(viewportLabel(turned)).toBe("iPhone 15 landscape");
    expect(viewportLabel(setScreenSettings(doc, id, sizeSettings("tablet")).screens[0]!)).toBe("Tablet");
    expect(viewportLabel(setScreenSettings(doc, id, { viewport: "tablet", w: 900, h: 1200 }).screens[0]!)).toBe("Tablet 900×1200");
    const custom = setScreenSettings(phone, id, sizeSettings("custom")).screens[0]!;
    expect([custom.viewport, custom.w, custom.h]).toEqual(["custom", 393, 852]);
    expect(setScreenSettings(doc, id, { w: 1000 }).screens[0]!.viewport).toBe("custom");
  });

  it("adds screens at a preset; parseDoc still reads saved desktop / tablet / phone / custom screens", async () => {
    const { addAllPages, addScreen, defaultDoc, parseDoc } = await import("./canvasModel.js");
    const one = addScreen(defaultDoc(), "/a", "pixel-8:landscape");
    expect(one.doc.screens.find((s) => s.id === one.id)).toMatchObject({ route: "/a", viewport: "phone", w: 915, h: 412 });
    expect(addScreen(defaultDoc(), "/b", "phone").doc.screens.at(-1)).toMatchObject({ viewport: "phone", w: 390, h: 844 });
    const all = addAllPages(defaultDoc(), ["/x", "/y"], "laptop-1366");
    expect(all.screens.filter((s) => s.route !== "/").map((s) => [s.viewport, s.w, s.h])).toEqual([
      ["desktop", 1366, 768],
      ["desktop", 1366, 768],
    ]);
    const saved = {
      version: 2,
      screens: [
        { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/", viewport: "tablet", x: 0, y: 0, w: 768, h: 1024 },
        { id: "c", route: "/", viewport: "phone", x: 0, y: 0, w: 390, h: 844 },
        { id: "d", route: "/", viewport: "custom", x: 0, y: 0, w: 1000, h: 600 },
        { id: "e", route: "/", viewport: "phone", x: 0, y: 0, w: 852, h: 393 },
        { id: "f", route: "/", viewport: "iphone-15", x: 0, y: 0, w: 393, h: 852 },
      ],
    };
    expect(parseDoc(saved).screens.map((s) => `${s.id} ${s.viewport} ${s.w}×${s.h}`)).toEqual(["a desktop 1280×800", "b tablet 768×1024", "c phone 390×844", "d custom 1000×600", "e phone 852×393"]);
  });
});
