/**
 * Canvas home view (#327): the screens laid out on the workspace canvas, the camera (pan and
 * zoom), and the geometry the canvas needs. Pure, so it's unit-tested. Mirrors core's
 * `Workspace` (`.inspa/workspace.json`).
 */

import { screenName } from "./screenName.js";
import { type BlankDraft, parseBlankDrafts } from "./blankDraftModel.js";
import { parseScratch, type ScratchItem } from "./scratchModel.js";
import { type DataStates, withDataState, withRequestHold } from "./protocol.js";
import { isStateRecipe, type StateRecipe } from "./stateRecipe.js";
import type { Bounds } from "./stores/viewTypes.js";

export type ScreenPreset = "desktop" | "tablet" | "phone";
/** A preset, or `custom`: the screen's own `w` × `h` (#328). */
export type ScreenViewport = ScreenPreset | "custom";

export const SCREEN_VIEWPORTS: Array<{ id: ScreenPreset; label: string; w: number; h: number }> = [
  { id: "desktop", label: "Desktop", w: 1280, h: 800 },
  { id: "tablet", label: "Tablet", w: 768, h: 1024 },
  { id: "phone", label: "Phone", w: 390, h: 844 },
];

export interface Screen {
  id: string;
  route: string;
  viewport: ScreenViewport;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  /** Forced theme (#328 → #289); absent = the system theme. */
  theme?: string;
  /** Data state (#328): a declared data state (#291), or `loading` / `request-error` (#307); absent = live data. */
  dataState?: string;
  /** Branch (#386): `main` = the base branch's app (Compare with main, #303); absent = the design session. */
  branch?: ScreenBranch;
  /**
   * States beside the screen (#1375): the data and request states shown as smaller sibling frames
   * in a row to its right (see `stateFrames`). Absent = the States control is off.
   */
  states?: string[];
  /**
   * Pinned states (#234): an open modal, drawer or wizard step pinned as a named frame, drawn in the
   * screen's state row after its `states` (see `pinnedFrames`). Absent = none.
   */
  pinned?: PinnedState[];
}

/**
 * A pinned state (#234): the screen's app on `route`, put back in a state the overlay captured. The
 * `recipe` is the overlay's (./stateRecipe.ts, `StateRecipe` in `@inspa/protocol`): the editor only stores it and
 * hands it back. Stored on its screen (so it follows the screen and goes with it), which is its `screenId`, in the
 * daemon's shape (`WorkspacePin` in packages/core/src/frame-pins.ts), so a save keeps it.
 */
export type PinnedStateKind = "modal" | "drawer";
export interface PinnedState {
  /** `pin-…`, unique across the workspace (`isPinId`). */
  id: string;
  name: string;
  kind: PinnedStateKind;
  route: string;
  recipe: StateRecipe;
}

export type ScreenBranch = "main";

/**
 * A section (#330): a labelled area around a group of screens, like a Figma section. `screens`
 * are its members (each screen is in at most one section); dragging the section moves them.
 */
export interface Section {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  screens: string[];
  /** Component nodes in the section (#1377), by id; absent = none. */
  components?: string[];
  /**
   * What kind of group it is (Ink v8, B2; ./canvasGroupsModel.ts): `pages` (a route area, the default when absent),
   * `system` (components and tokens, from the code), `scratch` (notes, drafts and sketches, never in the repo; its
   * scratch items are the ones inside its box) or `options`. Optional, so older layouts read as they are.
   */
  kind?: SectionKind;
  /** Scratch items in the section (notes, drafts, images, sketches), by id; absent = none. */
  scratch?: string[];
  /**
   * The section hugs what it holds: it grows and shrinks with it (one made from a selection, or Scratch). Absent = it
   * keeps the size it was drawn or resized to and only grows (the Canvas grouping docs page).
   */
  hug?: boolean;
}

export type SectionKind = "pages" | "system" | "scratch" | "options";
export const SECTION_KINDS: readonly SectionKind[] = ["pages", "system", "scratch", "options"];
const isSectionKind = (v: unknown): v is SectionKind => typeof v === "string" && (SECTION_KINDS as readonly string[]).includes(v);

/** One row group of a component node's grid (#1377): a variant prop and the values shown, one row each. */
export interface ComponentRow {
  prop: string;
  values: string[];
}

/**
 * A component on the canvas (#1377): a card that renders the real component (the harness) as a
 * grid, one row per variant prop value and one column per state. `x` / `y` is the card's top-left
 * (its title sits above it, like a screen's).
 */
export interface ComponentNode {
  id: string;
  name: string;
  /** The component's file, relative to the project root. */
  file: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The rows the designer confirmed or edited; absent = the detected ones are shown, waiting to be confirmed. */
  rows?: ComponentRow[];
}

/** A flow (#331): a named, ordered list of screens, drawn as arrows and presented in Present mode. */
export interface Flow {
  id: string;
  name: string;
  /** Screen ids in presenting order, each once. */
  screens: string[];
}

export interface WorkspaceDoc {
  schemaVersion: 2;
  screens: Screen[];
  /** The canvas page open (design-system canvas, ./systemCanvasModel.ts): `system` = Design system; absent = Screens. */
  page?: "system";
  /** Sections (#330); absent = none. */
  sections?: Section[];
  /** Flows (#331); absent = none. */
  flows?: Flow[];
  /** Component nodes (#1377); absent = none. */
  components?: ComponentNode[];
  /** Scratch notes and drafts (Ink v8, scratchModel.ts); absent = none. */
  scratch?: ScratchItem[];
  /** Blank-canvas drafts (#236, blankDraftModel.ts): library components arranged freely; absent = none. */
  blankDrafts?: BlankDraft[];
  /** What is drawn on the canvas (E16): the scene as `sceneToJson` writes it (the server checks it); absent = nothing. */
  scene?: unknown;
}

/** The camera and a box in canvas px live with the view store (#15), which stands alone. */
export type { Bounds } from "./stores/viewTypes.js";

export const SCREEN_GAP = 120;
/** Room above a screen for its title, in canvas px: what placement, bounds and sections reserve. */
export const TITLE_BAR = 40;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Theme and data-state names, as core and the overlay accept them. */
const NAME = /^[\w.-]{1,64}$/;
const name = (v: unknown): v is string => typeof v === "string" && NAME.test(v);

/** Keep only well-formed screens from untrusted JSON. A version 1 document is read as it is: version 2 only added optional fields. */
export function parseDoc(v: unknown): WorkspaceDoc {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const ws = o.workspace && typeof o.workspace === "object" ? (o.workspace as Record<string, unknown>) : o;
  const screens: Screen[] = [];
  for (const raw of Array.isArray(ws.screens) ? (ws.screens as unknown[]) : []) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    if (typeof s.id !== "string" || typeof s.route !== "string" || !s.route.startsWith("/")) continue;
    if (s.viewport !== "custom" && !SCREEN_VIEWPORTS.some((p) => p.id === s.viewport)) continue;
    if (!finite(s.x) || !finite(s.y) || !finite(s.w) || !finite(s.h)) continue;
    screens.push({
      id: s.id,
      route: s.route,
      viewport: s.viewport as ScreenViewport,
      x: s.x,
      y: s.y,
      w: s.w,
      h: s.h,
      ...(typeof s.label === "string" && s.label ? { label: s.label } : {}),
      ...(name(s.theme) ? { theme: s.theme } : {}),
      ...(name(s.dataState) ? { dataState: s.dataState } : {}),
      ...(parseStates(s.states) ? { states: parseStates(s.states)! } : {}),
      ...(parsePinned(s.pinned) ? { pinned: parsePinned(s.pinned)! } : {}),
      ...(s.branch === "main" ? { branch: "main" as const } : {}),
    });
  }
  const components = parseComponents(ws.components);
  const scratch = parseScratch(ws.scratch);
  const sections = parseSections(ws.sections, screens, components, scratch);
  const flows = parseFlows(ws.flows, screens);
  const blankDrafts = parseBlankDrafts(ws.blankDrafts);
  const scene = ws.scene && typeof ws.scene === "object" && Array.isArray((ws.scene as { layers?: unknown }).layers) ? ws.scene : undefined;
  return {
    schemaVersion: 2,
    screens,
    ...(ws.page === "system" ? { page: "system" as const } : {}),
    ...(sections.length ? { sections } : {}),
    ...(flows.length ? { flows } : {}),
    ...(components.length ? { components } : {}),
    ...(scratch.length ? { scratch } : {}),
    ...(blankDrafts.length ? { blankDrafts } : {}),
    ...(scene ? { scene } : {}),
  };
}

/** A screen's `states` (#1375): state names, each once, at most `MAX_SCREEN_STATES`; null when there are none. */
function parseStates(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.filter(name))].slice(0, MAX_SCREEN_STATES);
  return out.length ? out : null;
}

/** A screen's pinned states (#234) from untrusted JSON: well-formed ones, each id once, at most `MAX_PINNED_STATES`; null when none. */
function parsePinned(v: unknown): PinnedState[] | null {
  if (!Array.isArray(v)) return null;
  const out: PinnedState[] = [];
  for (const raw of v as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    if (typeof p.id !== "string" || !isPinId(p.id) || out.some((x) => x.id === p.id)) continue;
    const label = pinnedName(p.name);
    const kind = p.kind === undefined ? "modal" : p.kind;
    if (!label || !isPinRoute(p.route) || !isStateRecipe(p.recipe) || (kind !== "modal" && kind !== "drawer")) continue;
    out.push({ id: p.id, name: label, kind, route: p.route.slice(0, 2000), recipe: p.recipe });
    if (out.length >= MAX_PINNED_STATES) break;
  }
  return out.length ? out : null;
}

/** Well-formed component nodes from untrusted JSON (#1377). */
function parseComponents(v: unknown): ComponentNode[] {
  const seen = new Set<string>();
  const out: ComponentNode[] = [];
  for (const raw of Array.isArray(v) ? (v as unknown[]) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || seen.has(o.id)) continue;
    if (typeof o.name !== "string" || !o.name || typeof o.file !== "string" || !o.file) continue;
    if (!finite(o.x) || !finite(o.y) || !finite(o.w) || !finite(o.h) || o.w <= 0 || o.h <= 0) continue;
    seen.add(o.id);
    const rows = parseRows(o.rows);
    out.push({ id: o.id, name: o.name.slice(0, 200), file: o.file.slice(0, 500), x: o.x, y: o.y, w: o.w, h: o.h, ...(rows ? { rows } : {}) });
  }
  return out;
}

function parseRows(v: unknown): ComponentRow[] | null {
  if (!Array.isArray(v)) return null;
  const out: ComponentRow[] = [];
  for (const raw of v as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const prop = o.prop;
    if (typeof prop !== "string" || !prop || out.some((r) => r.prop === prop)) continue;
    const values = [...new Set((Array.isArray(o.values) ? o.values : []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 200))];
    if (values.length) out.push({ prop: prop.slice(0, 200), values: values.slice(0, MAX_COMPONENT_ROWS) });
  }
  return out.slice(0, MAX_COMPONENT_ROWS);
}

/** Well-formed flows from untrusted JSON (#331): known screens, each once per flow. */
function parseFlows(v: unknown, screens: Screen[]): Flow[] {
  const ids = new Set(screens.map((s) => s.id));
  const seen = new Set<string>();
  const out: Flow[] = [];
  for (const raw of Array.isArray(v) ? (v as unknown[]) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || seen.has(o.id)) continue;
    seen.add(o.id);
    const members = [...new Set((Array.isArray(o.screens) ? o.screens : []).filter((m): m is string => typeof m === "string" && ids.has(m)))];
    out.push({ id: o.id, name: typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : "Flow", screens: members });
  }
  return out;
}

/** Well-formed sections from untrusted JSON; members must be screens, each in one section only. */
function parseSections(v: unknown, screens: Screen[], components: ComponentNode[] = [], scratch: ScratchItem[] = []): Section[] {
  const ids = new Set(screens.map((s) => s.id));
  const itemIds = new Set(scratch.map((i) => i.id));
  const nodeIds = new Set(components.map((c) => c.id));
  const taken = new Set<string>();
  const seen = new Set<string>();
  const out: Section[] = [];
  for (const raw of Array.isArray(v) ? (v as unknown[]) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || seen.has(o.id)) continue;
    if (!finite(o.x) || !finite(o.y) || !finite(o.w) || !finite(o.h) || o.w <= 0 || o.h <= 0) continue;
    const members = (Array.isArray(o.screens) ? o.screens : []).filter((m): m is string => typeof m === "string" && ids.has(m) && !taken.has(m));
    members.forEach((m) => taken.add(m));
    seen.add(o.id);
    // Component nodes (#1377): known ones, each in one section only.
    const nodes = [
      ...new Set((Array.isArray(o.components) ? o.components : []).filter((m): m is string => typeof m === "string" && nodeIds.has(m) && !taken.has(`c:${m}`))),
    ];
    nodes.forEach((m) => taken.add(`c:${m}`));
    // Scratch items: known ones, each in one section only. A Scratch group saved before they were listed held the
    // items whose centre was in its box: those are its members now.
    const listed = Array.isArray(o.scratch)
      ? o.scratch.filter((m): m is string => typeof m === "string")
      : o.kind === "scratch"
        ? scratch
            .filter(
              (i) =>
                i.x + i.w / 2 >= (o.x as number) &&
                i.x + i.w / 2 <= (o.x as number) + (o.w as number) &&
                i.y + i.h / 2 >= (o.y as number) &&
                i.y + i.h / 2 <= (o.y as number) + (o.h as number),
            )
            .map((i) => i.id)
        : [];
    const notes = [...new Set(listed.filter((m) => itemIds.has(m) && !taken.has(`n:${m}`)))];
    notes.forEach((m) => taken.add(`n:${m}`));
    out.push({
      id: o.id,
      name: typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : "Section",
      x: o.x,
      y: o.y,
      w: o.w,
      h: o.h,
      screens: [...new Set(members)],
      ...(nodes.length ? { components: nodes } : {}),
      ...(notes.length ? { scratch: notes } : {}),
      ...(isSectionKind(o.kind) ? { kind: o.kind } : {}),
      ...(o.hug === true ? { hug: true } : {}),
    });
  }
  return out;
}

/** A fresh id that no screen uses. */
export function newId(screens: Screen[]): string {
  let n = screens.length + 1;
  const ids = new Set(screens.map((s) => s.id));
  while (ids.has(`s${n}`)) n++;
  return `s${n}`;
}

export const removeScreen = (doc: WorkspaceDoc, id: string): WorkspaceDoc =>
  withFlows(
    withSections(
      { ...doc, screens: doc.screens.filter((s) => s.id !== id) },
      (doc.sections ?? []).map((sec) => (sec.screens.includes(id) ? { ...sec, screens: sec.screens.filter((m) => m !== id) } : sec)),
    ),
    flowsOf(doc).map((f) => (f.screens.includes(id) ? { ...f, screens: f.screens.filter((m) => m !== id) } : f)),
  );

/**
 * What a screen's title bar says (AU-1, #1190): the name the user typed, else a readable default from its route
 * ("/invoices" → "Invoices", "/" → "Home"). A saved label that only repeats the route counts as no name.
 */
export const screenTitle = (s: Pick<Screen, "route" | "label">) => screenName(s);

const overlaps = (a: Bounds, b: Bounds) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** A screen's box on the canvas: its title bar, its body and its row of states (#1375). */
const boxOf = (s: Screen): Bounds => ({ x: s.x, y: s.y - TITLE_BAR, w: extentWidth(s), h: s.h + TITLE_BAR });

// ---- Placement (#522): one function for everything that puts a new box on the canvas ----

/** Does `box` keep at least `gap` away from every obstacle? */
export const isFree = (box: Bounds, obstacles: Bounds[], gap = SCREEN_GAP) =>
  !obstacles.some((o) => overlaps(box, { x: o.x - gap, y: o.y - gap, w: o.w + gap * 2, h: o.h + gap * 2 }));

/**
 * Where a new `w` × `h` box goes (canvas px, the box's own top-left): `prefer` if given and
 * free, else to the right of `anchor` (top-aligned), else below it (left-aligned), else the
 * free spot nearest the anchor among the edges of the obstacles. The result never overlaps an
 * obstacle and keeps `SCREEN_GAP` from each. With no anchor the search starts at (0, 0).
 */
export function placeBox(
  obstacles: Bounds[],
  size: { w: number; h: number },
  anchor: Bounds | null,
  prefer?: { x: number; y: number },
): { x: number; y: number } {
  const a = anchor ?? { x: 0, y: 0, w: 0, h: 0 };
  const at = (x: number, y: number): Bounds => ({ x, y, w: size.w, h: size.h });
  const first = [
    ...(prefer ? [prefer] : []),
    ...(anchor
      ? [
          { x: a.x + a.w + SCREEN_GAP, y: a.y },
          { x: a.x, y: a.y + a.h + SCREEN_GAP },
        ]
      : [{ x: 0, y: 0 }]),
  ];
  for (const p of first) if (isFree(at(p.x, p.y), obstacles)) return { x: Math.round(p.x), y: Math.round(p.y) };
  // Scan: every combination of the anchor's edges and just past each obstacle's far edges. The
  // column right of all obstacles is always free, so this always finds a spot.
  const xs = [...new Set([a.x, a.x + a.w + SCREEN_GAP, ...obstacles.map((o) => o.x + o.w + SCREEN_GAP)])];
  const ys = [...new Set([a.y, a.y + a.h + SCREEN_GAP, ...obstacles.map((o) => o.y + o.h + SCREEN_GAP)])];
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (const x of xs)
    for (const y of ys) {
      const d = Math.hypot(x - a.x, y - a.y);
      if (d < bestD && isFree(at(x, y), obstacles)) {
        best = { x, y };
        bestD = d;
      }
    }
  const p = best ?? { x: Math.max(a.x, ...obstacles.map((o) => o.x + o.w + SCREEN_GAP)), y: a.y };
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

/** What a new box must stay clear of: every screen (title bar and row of states included), section and component node, plus `extra`. */
export const obstaclesOf = (doc: WorkspaceDoc, extra: Bounds[] = []): Bounds[] => [
  ...doc.screens.map(boxOf),
  ...sectionsOf(doc),
  ...componentsOf(doc).map(componentBox),
  ...extra,
];

/**
 * Where a new `w` × `h` screen goes (#522): its body's top-left, with room for its title bar.
 * `anchor` and `prefer` are in screen coordinates (body top-left, as `Screen.x` / `.y`).
 */
export function placeScreen(
  doc: WorkspaceDoc,
  size: { w: number; h: number },
  anchor: Bounds | null,
  extra: Bounds[] = [],
  prefer?: { x: number; y: number },
): { x: number; y: number } {
  const box = (b: Bounds): Bounds => ({ x: b.x, y: b.y - TITLE_BAR, w: b.w, h: b.h + TITLE_BAR });
  const p = placeBox(obstaclesOf(doc, extra), { w: size.w, h: size.h + TITLE_BAR }, anchor && box(anchor), prefer && { x: prefer.x, y: prefer.y - TITLE_BAR });
  return { x: p.x, y: p.y + TITLE_BAR };
}

/**
 * The route a screen's frame loads (#328): its route with its data state. A value the app
 * declared goes in the app's own query parameter; `loading` / `request-error` (when not
 * declared) are forced request states (#307). The app's declaration isn't known until a frame
 * says `inspa:ready`, so until then only request states apply.
 */
export function screenRoute(s: Screen, decl: DataStates | null): string {
  const v = s.dataState;
  if (!v) return s.route;
  try {
    if (decl?.values.includes(v)) return withDataState(s.route, decl.query, v);
    if (v === "loading") return withRequestHold(s.route, { mode: "loading" });
    if (v === "request-error") return withRequestHold(s.route, { mode: "error" });
    if (v === "not-found" || v === "no-access") return withRequestHold(s.route, { mode: v });
    // DA-7: a saved state or Signed out is a fixtures folder; the data worker reads it from the frame URL's `__inspa_state`.
    if (v !== "empty" && v !== "error" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v)) return withDataState(s.route, "__inspa_state", v);
  } catch {
    return s.route;
  }
  return s.route;
}

// ---- Sections, multi-select, align and distribute (#330) ----
//
// The section model (the Canvas grouping docs page), after Figma's sections and tldraw/FigJam frames:
//  - A section is a named box. It holds screens, component nodes and Scratch items (notes, drafts, images, sketches),
//    each in at most one section, by id.
//  - Whatever is **dropped** with its centre inside a section joins it (the smallest, where sections overlap); dropped
//    outside, it leaves. The box tested is the one from before the drag, so a hugging box follows an item dragged
//    inside it until the item's centre crosses its edge; the live preview and the drop are one function (`dropItems`).
//  - A section is never smaller than what it holds plus `SECTION_PAD`. A **hugging** section (`hug`, the default for
//    one made from a selection or for Scratch) is exactly that: it grows and shrinks with its contents. A section
//    resized by hand or drawn with the Section tool keeps its size and only grows.
//  - Moving a section moves everything it holds. Sections are not nested: one dropped on another stays on top of it.

/** Space between a section's edge and its contents, in canvas px. */
export const SECTION_PAD = 80;

const withSections = (doc: WorkspaceDoc, sections: Section[]): WorkspaceDoc => {
  const { sections: _old, ...rest } = doc;
  return sections.length ? { ...rest, sections } : rest;
};
export const sectionsOf = (doc: WorkspaceDoc): Section[] => doc.sections ?? [];

/** What a drag moves, by kind of item. */
export interface Moved {
  screens?: readonly string[];
  components?: readonly string[];
  scratch?: readonly string[];
}

/** A Scratch item's box: a draft's or sketch's header sits above it, like a screen's title. */
export const scratchItemBox = (i: ScratchItem): Bounds =>
  i.kind === "draft" || i.kind === "sketch" ? { x: i.x, y: i.y - TITLE_BAR, w: i.w, h: i.h + TITLE_BAR } : { x: i.x, y: i.y, w: i.w, h: i.h };

const unionAll = (list: Bounds[]): Bounds | null => {
  if (!list.length) return null;
  const x = Math.min(...list.map((b) => b.x));
  const y = Math.min(...list.map((b) => b.y));
  return { x, y, w: Math.max(...list.map((b) => b.x + b.w)) - x, h: Math.max(...list.map((b) => b.y + b.h)) - y };
};
const boxEq = (a: Bounds, b: Bounds) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** The boxes of what a section holds (that still exists), leaving out `skip`. */
function memberBoxes(doc: WorkspaceDoc, sec: Section, skip: Moved = {}): Bounds[] {
  return [
    ...doc.screens.filter((s) => sec.screens.includes(s.id) && !skip.screens?.includes(s.id)).map(boxOf),
    ...componentsOf(doc)
      .filter((c) => sec.components?.includes(c.id) && !skip.components?.includes(c.id))
      .map(componentBox),
    ...(doc.scratch ?? []).filter((i) => sec.scratch?.includes(i.id) && !skip.scratch?.includes(i.id)).map(scratchItemBox),
  ];
}

/** What a section holds, with `SECTION_PAD` around it (leaving out `skip`); null when it holds nothing. */
export function sectionContentBox(doc: WorkspaceDoc, sec: Section, skip: Moved = {}): Bounds | null {
  const b = unionAll(memberBoxes(doc, sec, skip));
  return b && { x: b.x - SECTION_PAD, y: b.y - SECTION_PAD, w: b.w + SECTION_PAD * 2, h: b.h + SECTION_PAD * 2 };
}

/** The box a section has for what it holds: a hugging one fits it exactly, any other only grows around it. */
export function sectionBoxOf(doc: WorkspaceDoc, sec: Section, skip: Moved = {}): Bounds {
  const own = { x: sec.x, y: sec.y, w: sec.w, h: sec.h };
  const c = sectionContentBox(doc, sec, skip);
  if (!c) return own;
  return sec.hug ? c : unionAll([own, c])!;
}

/** Every section sized for what it holds (`sectionBoxOf`). Returns `doc` itself when nothing changes. */
export function layoutSections(doc: WorkspaceDoc): WorkspaceDoc {
  const secs = sectionsOf(doc);
  let changed = false;
  const next = secs.map((sec) => {
    const b = sectionBoxOf(doc, sec);
    if (boxEq(b, sec)) return sec;
    changed = true;
    return { ...sec, ...b };
  });
  return changed ? withSections(doc, next) : doc;
}

const contains = (b: Bounds, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
const centre = (b: Bounds) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Take ids out of a section's lists. */
function without(sec: Section, gone: Moved): Section {
  const { components, scratch, ...rest } = sec;
  const comps = (components ?? []).filter((m) => !gone.components?.includes(m));
  const notes = (scratch ?? []).filter((m) => !gone.scratch?.includes(m));
  return {
    ...rest,
    screens: sec.screens.filter((m) => !gone.screens?.includes(m)),
    ...(comps.length ? { components: comps } : {}),
    ...(notes.length ? { scratch: notes } : {}),
  };
}
/** Add ids to a section's lists. */
function adding(sec: Section, add: Moved): Section {
  const comps = [...(sec.components ?? []), ...(add.components ?? [])];
  const notes = [...(sec.scratch ?? []), ...(add.scratch ?? [])];
  return {
    ...sec,
    screens: [...sec.screens, ...(add.screens ?? [])],
    ...(comps.length ? { components: comps } : {}),
    ...(notes.length ? { scratch: notes } : {}),
  };
}

/**
 * The drop rule: after these items moved, each belongs to the section its centre is in (the smallest, where sections
 * overlap), tested against each section's saved box, i.e. the box as it was when the drag started; then the sections
 * are sized for what they hold. So while an item is dragged inside, a hugging box follows it; once its centre crosses
 * the box's edge it is out and the box goes back to the rest. The live preview of a drag is this same function, run on
 * the layout from before the drag, so what is shown is what the drop does.
 */
export function dropItems(doc: WorkspaceDoc, moved: Moved): WorkspaceDoc {
  const secs = sectionsOf(doc);
  if (!secs.length) return doc;
  const home = (b: Bounds) => {
    const c = centre(b);
    return secs.filter((s) => contains(s, c.x, c.y)).sort((a, b2) => a.w * a.h - b2.w * b2.h)[0]?.id;
  };
  const to = new Map<string, Required<{ screens: string[]; components: string[]; scratch: string[] }>>();
  const put = (sec: string | undefined, kind: "screens" | "components" | "scratch", id: string) => {
    if (!sec) return;
    const m = to.get(sec) ?? { screens: [], components: [], scratch: [] };
    m[kind].push(id);
    to.set(sec, m);
  };
  // A screen's centre is its body's (title bar and states left out), as before.
  for (const s of doc.screens) if (moved.screens?.includes(s.id)) put(home({ x: s.x, y: s.y, w: s.w, h: s.h }), "screens", s.id);
  for (const c of componentsOf(doc)) if (moved.components?.includes(c.id)) put(home(c), "components", c.id);
  for (const i of doc.scratch ?? []) if (moved.scratch?.includes(i.id)) put(home(i), "scratch", i.id);
  return layoutSections(
    withSections(
      doc,
      secs.map((sec) => adding(without(sec, moved), to.get(sec.id) ?? {})),
    ),
  );
}

/**
 * After screens moved (#330): the drop rule for them (`dropItems`): each belongs to the section its centre is now in,
 * or to none, and the sections are sized for what they hold.
 */
export const assignSections = (doc: WorkspaceDoc, movedIds: string[]): WorkspaceDoc => dropItems(doc, { screens: movedIds });

// ---- Flows (#331): screens linked in presenting order ----

const withFlows = (doc: WorkspaceDoc, flows: Flow[]): WorkspaceDoc => {
  const { flows: _old, ...rest } = doc;
  return flows.length ? { ...rest, flows } : rest;
};
export const flowsOf = (doc: WorkspaceDoc): Flow[] => doc.flows ?? [];

// ---- States beside a screen (#1375) ----

/** How much smaller a state frame is drawn than its screen. */
export const STATE_SCALE = 0.5;
/** Space between a screen and its first state frame, and between state frames, in canvas px (E04 FR-7: 80 px). */
export const STATE_GAP = 80;
/** Most state frames one screen shows. */
export const MAX_SCREEN_STATES = 8;

/** One state frame (#1375): a smaller sibling of `screen` showing it in `state`. `x` / `y` / `w` / `h` is its body, in canvas px. */
export interface StateFrame {
  screen: string;
  state: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** "Empty", "Request error": a state's name as a title. */
export function stateLabel(state: string): string {
  const words = state.replace(/[-_]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const stateSize = (s: Pick<Screen, "w" | "h">) => ({ w: Math.round(s.w * STATE_SCALE), h: Math.round(s.h * STATE_SCALE) });

/** How wide a screen is with its row of states (pinned ones included, #234): what placement, bounds and sections reserve for it. */
export function extentWidth(s: Pick<Screen, "w" | "h" | "states" | "pinned">): number {
  const n = (s.states?.length ?? 0) + (s.pinned?.length ?? 0);
  return n ? s.w + n * (STATE_GAP + stateSize(s).w) : s.w;
}

/**
 * A screen's state frames (#1375): a row to its right, top-aligned, in the order of `states`.
 * Only the list is saved, so the frames follow the screen when it moves and go when it goes.
 */
export function stateFrames(s: Screen): StateFrame[] {
  const { w, h } = stateSize(s);
  return (s.states ?? []).map((state, i) => ({ screen: s.id, state, label: stateLabel(state), x: s.x + s.w + STATE_GAP + i * (w + STATE_GAP), y: s.y, w, h }));
}

/**
 * Turn the States control on (with these states) or off (#1375). Turning it on makes room: a
 * screen the new row would cover moves right, past the row (and so on for what that one would
 * cover); the sections then grow around their screens.
 */
export function setScreenStates(doc: WorkspaceDoc, id: string, states: string[] | null): WorkspaceDoc {
  const list = states ? [...new Set(states.filter(name))].slice(0, MAX_SCREEN_STATES) : [];
  if (!doc.screens.some((s) => s.id === id)) return doc;
  const screens = doc.screens.map((s): Screen => {
    if (s.id !== id) return s;
    const { states: _old, ...rest } = s;
    return list.length ? { ...rest, states: list } : rest;
  });
  if (!list.length) return { ...doc, screens };
  return withRoomFor({ ...doc, screens }, id);
}

/** Screen `id`'s row grew: a screen it now covers moves right, past it (and so on); the sections grow around their screens. */
function withRoomFor(doc: WorkspaceDoc, id: string): WorkspaceDoc {
  let screens = doc.screens;
  // Make room, left to right: `fixed` are the boxes that stay; a screen one of them covers moves past it.
  const moved: string[] = [];
  const fixed: Bounds[] = [boxOf(screens.find((s) => s.id === id)!)];
  for (const s of screens.filter((x) => x.id !== id).sort((a, b) => a.x - b.x)) {
    let cur = s;
    for (let guard = 0; guard <= fixed.length; guard++) {
      const hit = fixed.find((f) => overlaps(boxOf(cur), f));
      if (!hit) break;
      cur = { ...cur, x: Math.round(hit.x + hit.w + SCREEN_GAP) };
    }
    if (cur !== s) {
      moved.push(s.id);
      const at = cur;
      screens = screens.map((x) => (x.id === s.id ? at : x));
    }
    fixed.push(boxOf(cur));
  }
  return assignSections({ ...doc, screens }, [id, ...moved]);
}

// ---- Pinned states (#234): an open modal, drawer or wizard step as a named frame ----

/** Most states one screen pins. */
export const MAX_PINNED_STATES = 8;
const MAX_PINNED_NAME = 120;

/**
 * A pin's id, as the daemon keeps it (`isPinId` in packages/core/src/frame-pins.ts, which drops any other on save):
 * `pin-` then a valid frame state id's characters, unique across the workspace, so a shot or a state can name the pin alone.
 */
const PIN_ID = /^pin-[a-z0-9_-]{1,60}$/;
export const isPinId = (id: string): boolean => PIN_ID.test(id);

/** A new pin id: `pin-<slug of the name>-<6 hex>`, like the daemon's `newPinId`. */
export function newPinId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(3)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `pin-${slug ? `${slug}-` : ""}${hex}`;
}

/** A route a pin can open on: the app's own path, never another origin (`//host`). */
const isPinRoute = (r: unknown): r is string => typeof r === "string" && r.startsWith("/") && !r.startsWith("//");

/** A pinned state's name, trimmed and capped; null when there is none. */
export function pinnedName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim().slice(0, MAX_PINNED_NAME);
  return t || null;
}

/** One pinned state's frame (#234): drawn like a state frame, after the screen's `states` in its row. `x` / `y` / `w` / `h` is its body. */
export interface PinnedFrame {
  screen: string;
  pin: PinnedState;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A screen's pinned frames (#234), in the state row after its data-state frames (`stateFrames`). Only the pins are saved, so they follow the screen. */
export function pinnedFrames(s: Screen): PinnedFrame[] {
  const { w, h } = stateSize(s);
  const after = s.states?.length ?? 0;
  return (s.pinned ?? []).map((pin, i) => ({ screen: s.id, pin, x: s.x + s.w + STATE_GAP + (after + i) * (w + STATE_GAP), y: s.y, w, h }));
}

/**
 * Pin a state on screen `id` (#234): a named frame at the end of its state row, making room as the
 * States control does. Null when there is no such screen, no name, or the screen has `MAX_PINNED_STATES`.
 */
export function pinState(
  doc: WorkspaceDoc,
  id: string,
  pin: { name: string; kind?: PinnedStateKind; route: string; recipe: StateRecipe },
): { doc: WorkspaceDoc; id: string } | null {
  const s = doc.screens.find((x) => x.id === id);
  const label = pinnedName(pin.name);
  if (!s || !label || !isPinRoute(pin.route) || !isStateRecipe(pin.recipe) || (s.pinned?.length ?? 0) >= MAX_PINNED_STATES) return null;
  const taken = new Set(doc.screens.flatMap((x) => (x.pinned ?? []).map((p) => p.id)));
  let pinId = newPinId(label);
  while (taken.has(pinId)) pinId = newPinId(label);
  const added: PinnedState = { id: pinId, name: label, kind: pin.kind ?? "modal", route: pin.route, recipe: pin.recipe };
  const screens = doc.screens.map((x) => (x.id === id ? { ...x, pinned: [...(x.pinned ?? []), added] } : x));
  return { doc: withRoomFor({ ...doc, screens }, id), id: added.id };
}

/** The layout without that pinned state; null when the screen has none. The rest of its row closes up. */
export function removePinnedState(doc: WorkspaceDoc, id: string, pinId: string): WorkspaceDoc | null {
  if (!doc.screens.find((x) => x.id === id)?.pinned?.some((p) => p.id === pinId)) return null;
  return {
    ...doc,
    screens: doc.screens.map((x) => {
      if (x.id !== id) return x;
      const { pinned, ...rest } = x;
      const left = pinned!.filter((p) => p.id !== pinId);
      return left.length ? { ...rest, pinned: left } : rest;
    }),
  };
}

/** The layout with a deleted pinned state back in its place in the row; null when it is there, or its screen is gone. */
export function putBackPinnedState(doc: WorkspaceDoc, id: string, pin: PinnedState, at: number): WorkspaceDoc | null {
  const s = doc.screens.find((x) => x.id === id);
  if (!s || s.pinned?.some((p) => p.id === pin.id)) return null;
  const pinned = [...(s.pinned ?? [])];
  pinned.splice(at, 0, pin);
  return withRoomFor({ ...doc, screens: doc.screens.map((x) => (x.id === id ? { ...x, pinned } : x)) }, id);
}

/**
 * Re-record a pinned state (FR-10, "Couldn't reach this state" › Re-record): the same pin, keeping its id, name, kind
 * and place in the row, with the route and recipe just captured. Never adds a pin. Null when there is no such pin or
 * the capture isn't a route and recipe a pin can hold.
 */
export function rerecordPinnedState(doc: WorkspaceDoc, id: string, pinId: string, next: { route: string; recipe: StateRecipe }): WorkspaceDoc | null {
  const s = doc.screens.find((x) => x.id === id);
  if (!s?.pinned?.some((p) => p.id === pinId) || !isPinRoute(next.route) || !isStateRecipe(next.recipe)) return null;
  return {
    ...doc,
    screens: doc.screens.map((x) =>
      x.id === id ? { ...x, pinned: (x.pinned ?? []).map((p) => (p.id === pinId ? { ...p, route: next.route, recipe: next.recipe } : p)) } : x,
    ),
  };
}

// ---- Token nodes (design-system canvas, the Design system canvas docs page) ----

// ---- Component nodes (#1377) ----

/** Most rows a component node's grid shows. */
export const MAX_COMPONENT_ROWS = 24;

export const componentsOf = (doc: WorkspaceDoc): ComponentNode[] => doc.components ?? [];

/** A node's box with its title bar, like a screen's. */
export const componentBox = (c: Pick<ComponentNode, "x" | "y" | "w" | "h">): Bounds => ({ x: c.x, y: c.y - TITLE_BAR, w: c.w, h: c.h + TITLE_BAR });
