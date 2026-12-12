/**
 * Canvas home view (#327): the screens laid out on the workspace canvas, the camera (pan and
 * zoom), and the geometry the canvas needs. Pure, so it's unit-tested. Mirrors core's
 * `Workspace` (`.inspa/workspace.json`).
 */

import { CAMERA_MAX_ZOOM, CAMERA_MIN_ZOOM } from "@inspa/editor/pure";
import { screenName } from "./screenName.js";
import { type BlankDraft, parseBlankDrafts } from "./blankDraftModel.js";
import { parseScratch, type ScratchItem } from "./scratchModel.js";
import { type DataStates, PRESENT_QUERY, withDataState, withRequestHold } from "./protocol.js";
import { isStateRecipe, type StateRecipe } from "./stateRecipe.js";
import type { Bounds, Camera } from "./stores/viewTypes.js";

export type ScreenPreset = "desktop" | "tablet" | "phone";
/** A preset, or `custom`: the screen's own `w` × `h` (#328). */
export type ScreenViewport = ScreenPreset | "custom";

export const SCREEN_VIEWPORTS: Array<{ id: ScreenPreset; label: string; w: number; h: number }> = [
  { id: "desktop", label: "Desktop", w: 1280, h: 800 },
  { id: "tablet", label: "Tablet", w: 768, h: 1024 },
  { id: "phone", label: "Phone", w: 390, h: 844 },
];

/**
 * Desktop sizes a screen can take besides the default 16:10 (the screen keeps its `desktop` viewport): the common
 * laptop and monitor ratios, so a desktop screen is not locked to one shape.
 */
export const DESKTOP_SIZES: ReadonlyArray<{ label: string; w: number; h: number }> = [
  { label: "16:10", w: 1280, h: 800 },
  { label: "16:10 large", w: 1440, h: 900 },
  { label: "16:9", w: 1280, h: 720 },
  { label: "16:9 HD", w: 1920, h: 1080 },
  { label: "Laptop", w: 1366, h: 768 },
  { label: "3:2", w: 1440, h: 960 },
  { label: "4:3", w: 1024, h: 768 },
  { label: "21:9", w: 2560, h: 1080 },
];

/**
 * Resolution presets: the device sizes a screen can take, grouped by device type. Each group maps
 * onto one of the three viewport classes a screen saves (`desktop` / `tablet` / `phone`), so a saved
 * workspace keeps reading the same `viewport` values: a preset is only a `w` × `h` for its class.
 */
export type DeviceGroup = "desktop" | "laptop" | "tablet" | "mobile";

export const DEVICE_GROUPS: ReadonlyArray<{ id: DeviceGroup; label: string; viewport: ScreenPreset; rotates: boolean }> = [
  { id: "desktop", label: "Desktop", viewport: "desktop", rotates: false },
  { id: "laptop", label: "Laptop", viewport: "desktop", rotates: false },
  { id: "tablet", label: "Tablet", viewport: "tablet", rotates: true },
  { id: "mobile", label: "Mobile", viewport: "phone", rotates: true },
];

export interface ResolutionPreset {
  id: string;
  group: DeviceGroup;
  label: string;
  /** Portrait for tablets and phones; landscape is the same preset rotated. */
  w: number;
  h: number;
}

export const RESOLUTION_PRESETS: ReadonlyArray<ResolutionPreset> = [
  { id: "desktop-1440", group: "desktop", label: "Desktop 1440", w: 1440, h: 900 },
  { id: "desktop-1920", group: "desktop", label: "Full HD", w: 1920, h: 1080 },
  { id: "desktop-1280", group: "desktop", label: "Desktop 1280", w: 1280, h: 800 },
  { id: "desktop-2560", group: "desktop", label: "QHD", w: 2560, h: 1440 },
  { id: "laptop-1366", group: "laptop", label: "Laptop 1366", w: 1366, h: 768 },
  { id: "laptop-1536", group: "laptop", label: "Laptop 1536", w: 1536, h: 864 },
  { id: "macbook-air", group: "laptop", label: "MacBook Air", w: 1280, h: 832 },
  { id: "macbook-pro-14", group: "laptop", label: "MacBook Pro 14", w: 1512, h: 982 },
  { id: "ipad", group: "tablet", label: "iPad", w: 768, h: 1024 },
  { id: "ipad-air", group: "tablet", label: "iPad Air", w: 820, h: 1180 },
  { id: "ipad-pro-11", group: "tablet", label: "iPad Pro 11", w: 834, h: 1194 },
  { id: "ipad-pro-13", group: "tablet", label: "iPad Pro 12.9", w: 1024, h: 1366 },
  { id: "android-tablet", group: "tablet", label: "Android tablet", w: 800, h: 1280 },
  { id: "iphone-15", group: "mobile", label: "iPhone 15", w: 393, h: 852 },
  { id: "iphone-15-pro-max", group: "mobile", label: "iPhone 15 Pro Max", w: 430, h: 932 },
  { id: "iphone-14", group: "mobile", label: "iPhone 14", w: 390, h: 844 },
  { id: "iphone-se", group: "mobile", label: "iPhone SE", w: 375, h: 667 },
  { id: "pixel-8", group: "mobile", label: "Pixel 8", w: 412, h: 915 },
  { id: "android-small", group: "mobile", label: "Android small", w: 360, h: 800 },
];

function sizeOf(v: ScreenPreset) {
  return SCREEN_VIEWPORTS.find((p) => p.id === v)!;
}

export const deviceGroup = (id: DeviceGroup) => DEVICE_GROUPS.find((g) => g.id === id)!;

/** A screen size choice: a viewport class (`desktop`, `tablet`, `phone`: its default size), or a preset id, with `:landscape` to rotate it. */
export type ScreenSizeId = string;

export const LANDSCAPE = ":landscape";

/** What a size choice stands for; `undefined` for an id no preset has. */
export function resolveSize(id: ScreenSizeId): { viewport: ScreenPreset; w: number; h: number } | undefined {
  const cls = SCREEN_VIEWPORTS.find((v) => v.id === id);
  if (cls) return { viewport: cls.id, w: cls.w, h: cls.h };
  const land = id.endsWith(LANDSCAPE);
  const p = RESOLUTION_PRESETS.find((x) => x.id === (land ? id.slice(0, -LANDSCAPE.length) : id));
  if (!p) return undefined;
  const g = deviceGroup(p.group);
  return land && g.rotates ? { viewport: g.viewport, w: p.h, h: p.w } : { viewport: g.viewport, w: p.w, h: p.h };
}

/** The preset a screen's size is (either way round for a device that rotates); none for a custom screen. */
export function presetOf(s: { viewport: ScreenViewport; w: number; h: number }): { preset: ResolutionPreset; landscape: boolean } | undefined {
  if (s.viewport === "custom") return undefined;
  const mine = RESOLUTION_PRESETS.filter((p) => deviceGroup(p.group).viewport === s.viewport);
  const straight = mine.find((p) => p.w === s.w && p.h === s.h);
  if (straight) return { preset: straight, landscape: false };
  const turned = mine.find((p) => deviceGroup(p.group).rotates && p.h === s.w && p.w === s.h);
  return turned ? { preset: turned, landscape: true } : undefined;
}

/**
 * A preset's size choice id. A preset at its class's default size (Desktop 1280, iPad, iPhone 14) is
 * that class's id (`desktop`, `tablet`, `phone`), so the ids saved and typed before presets keep working.
 */
export function presetSizeId(p: ResolutionPreset, landscape = false): ScreenSizeId {
  const g = deviceGroup(p.group);
  if (landscape && g.rotates) return p.id + LANDSCAPE;
  const cls = sizeOf(g.viewport);
  return cls.w === p.w && cls.h === p.h ? g.viewport : p.id;
}

/** The size choice id a screen (or a new screen's size) has: its preset (and orientation), else its viewport class or `custom`. */
export function sizeIdOf(s: { viewport: ScreenViewport; w: number; h: number }): ScreenSizeId {
  const m = presetOf(s);
  return m ? presetSizeId(m.preset, m.landscape) : s.viewport;
}

/** The settings that give a screen a size choice: a preset's class and size, or `custom` (it keeps its size). */
export function sizeSettings(id: ScreenSizeId): ScreenSettings {
  if (id === "custom") return { viewport: "custom" };
  const r = resolveSize(id);
  return r ? { viewport: r.viewport, w: r.w, h: r.h } : {};
}

/** Portrait and landscape: swap the sides, keep the class. */
export const rotateSettings = (s: Pick<Screen, "viewport" | "w" | "h">): ScreenSettings => ({ viewport: s.viewport, w: s.h, h: s.w });

/** A new screen's size choices, for a plain list: the three classes at their default size, then every preset. */
export const SIZE_OPTIONS: ReadonlyArray<{ value: ScreenSizeId; label: string }> = [
  ...SCREEN_VIEWPORTS.map((v) => ({ value: v.id, label: v.label })),
  ...RESOLUTION_PRESETS.filter((p) => presetSizeId(p) === p.id).map((p) => ({
    value: p.id,
    label: `${deviceGroup(p.group).label} · ${p.label} (${p.w}×${p.h})`,
  })),
];

/** The desktop size a screen has, if it is one of DESKTOP_SIZES. */
export function desktopSize(s: Pick<Screen, "w" | "h">): (typeof DESKTOP_SIZES)[number] | undefined {
  return DESKTOP_SIZES.find((d) => d.w === s.w && d.h === s.h);
}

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

/** The branches a screen can show (#386): the design session (default) or the base branch. */
export const SCREEN_BRANCHES: Array<{ id: "" | ScreenBranch; label: string }> = [
  { id: "", label: "This session (default)" },
  { id: "main", label: "main (base branch)" },
];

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

/** The workspace file's version. 2 (#1375, #1377) added `screens[].states`, `components` and `sections[].components`. */
export const WORKSPACE_SCHEMA_VERSION = 2;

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
export type { Bounds, Camera } from "./stores/viewTypes.js";

/** The camera's range, 4% to 400% (E03 SH-2). */
export const MIN_CANVAS_ZOOM = CAMERA_MIN_ZOOM;
export const MAX_CANVAS_ZOOM = CAMERA_MAX_ZOOM;
export const SCREEN_GAP = 120;
/** Room above a screen for its title, in canvas px: what placement, bounds and sections reserve. */
export const TITLE_BAR = 40;
/**
 * Titles keep their size on screen (#1366): a screen's title and a section's name are drawn at
 * `TITLE_HEIGHT` CSS px whatever the zoom, down to `MIN_TITLE_ZOOM`; below that they shrink with
 * the canvas, where they'd be bigger than the screens they name.
 */
export const TITLE_HEIGHT = 28;
export const MIN_TITLE_ZOOM = 0.25;
/** The scale that undoes the canvas zoom for a title: multiply by it inside the zoomed layer. */
export const titleScale = (zoom: number) => 1 / Math.max(zoom, MIN_TITLE_ZOOM);

export const defaultDoc = (): WorkspaceDoc => ({
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
});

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

export const clampZoom = (z: number) => Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, z));

/** Zoom by `factor` keeping the canvas point under (px, py) in place. */
export function zoomAt(cam: Camera, factor: number, px: number, py: number): Camera {
  const zoom = clampZoom(cam.zoom * factor);
  const k = zoom / cam.zoom;
  return { zoom, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
}

/** The box around every screen, title bars and rows of states (#1375) included; null for an empty canvas. */
export function boundsOf(screens: Screen[]): Bounds | null {
  if (!screens.length) return null;
  const x0 = Math.min(...screens.map((s) => s.x));
  const y0 = Math.min(...screens.map((s) => s.y - TITLE_BAR));
  const x1 = Math.max(...screens.map((s) => s.x + extentWidth(s)));
  const y1 = Math.max(...screens.map((s) => s.y + s.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The camera that shows every screen (and any `extra` boxes, e.g. sections #330) in a `vw` × `vh` view, with a margin. */
export function fitCamera(screens: Screen[], vw: number, vh: number, margin = 48, extra: Bounds[] = []): Camera {
  const b = [boundsOf(screens), ...extra].reduce<Bounds | null>((acc, x) => {
    if (!x) return acc;
    if (!acc) return x;
    const x0 = Math.min(acc.x, x.x);
    const y0 = Math.min(acc.y, x.y);
    return { x: x0, y: y0, w: Math.max(acc.x + acc.w, x.x + x.w) - x0, h: Math.max(acc.y + acc.h, x.y + x.h) - y0 };
  }, null);
  if (!b || vw <= 0 || vh <= 0) return { x: margin, y: margin, zoom: 1 };
  // The canvas is the whole window and the panels and islands float over it (E00): fit into what they leave free.
  const c = chromeInsets(vw);
  const aw = vw - c.left - c.right;
  const ah = vh - c.top - c.bottom;
  const zoom = clampZoom(Math.min((aw - margin * 2) / b.w, (ah - margin * 2) / b.h, 1));
  return { zoom, x: c.left + (aw - b.w * zoom) / 2 - b.x * zoom, y: c.top + (ah - b.h * zoom) / 2 - b.y * zoom };
}

/**
 * How much of the window the floating chrome covers: the side panels (or their rails) and the islands' row above and the
 * dock below. Read from the page at the moment of a fit; 0 where there is no page (tests, a server) or no panel.
 */
export function chromeInsets(vw: number): { left: number; right: number; top: number; bottom: number } {
  const none = { left: 0, right: 0, top: 0, bottom: 0 };
  if (typeof document === "undefined" || document.documentElement.hasAttribute("data-chrome-hidden")) return none;
  const edge = (sel: string) => document.querySelector<HTMLElement>(sel)?.getBoundingClientRect();
  const l = edge(".ip-panel--left") ?? edge(".ip-rail--left");
  const r = edge(".ip-panel--right") ?? edge(".ip-rail--right");
  const left = l && l.width > 0 ? l.right + 12 : 0;
  const right = r && r.width > 0 ? vw - r.left + 12 : 0;
  // 12 px off the edge, a 40 px island, 12 px of air; the dock at the bottom is about the same.
  const island = edge(".ip-islands > .v-isl");
  const islands = island && island.width > 0 ? 64 : 0;
  return { left, right, top: islands, bottom: islands ? 76 : 0 };
}

/** Is any part of the screen (with its title bar) inside the `vw` × `vh` view? */
export function isVisible(s: Screen, cam: Camera, vw: number, vh: number): boolean {
  const left = cam.x + s.x * cam.zoom;
  const top = cam.y + (s.y - TITLE_BAR) * cam.zoom;
  const right = cam.x + (s.x + s.w) * cam.zoom;
  const bottom = cam.y + (s.y + s.h) * cam.zoom;
  return right > 0 && bottom > 0 && left < vw && top < vh;
}

/** A fresh id that no screen uses. */
export function newId(screens: Screen[]): string {
  let n = screens.length + 1;
  const ids = new Set(screens.map((s) => s.id));
  while (ids.has(`s${n}`)) n++;
  return `s${n}`;
}

/** A size choice's class and size; an unknown id is the default desktop. */
const chosen = (id: ScreenSizeId) => resolveSize(id) ?? { viewport: "desktop" as const, ...sizeOf("desktop") };

/** Add one screen to the right of everything on the canvas, top-aligned (never over a screen or section, #522). */
export function addScreen(doc: WorkspaceDoc, route: string, size: ScreenSizeId): { doc: WorkspaceDoc; id: string } {
  const b = boundsOf(doc.screens);
  const { viewport, w, h } = chosen(size);
  const id = newId(doc.screens);
  const at = placeScreen(doc, { w, h }, b ? { x: b.x, y: b.y + TITLE_BAR, w: b.w, h: b.h - TITLE_BAR } : null);
  const screen: Screen = { id, route, viewport, ...at, w, h };
  return { doc: { ...doc, screens: [...doc.screens, screen] }, id };
}

/**
 * "Add all pages": one screen per route not on the canvas yet (at this viewport), laid out
 * in a grid below what's already there (each one in free space, #522).
 */
export function addAllPages(doc: WorkspaceDoc, routes: string[], size: ScreenSizeId): WorkspaceDoc {
  const { viewport, w, h } = chosen(size);
  const have = new Set(doc.screens.filter((s) => s.viewport === viewport).map((s) => s.route));
  const todo = [...new Set(routes)].filter((r) => r.startsWith("/") && !have.has(r));
  if (!todo.length) return doc;
  const cols = Math.max(1, Math.ceil(Math.sqrt(todo.length)));
  const b = boundsOf(doc.screens);
  const x0 = b ? b.x : 0;
  const y0 = b ? b.y + b.h + SCREEN_GAP + TITLE_BAR : 0;
  let cur: WorkspaceDoc = doc;
  todo.forEach((route, i) => {
    const want = { x: x0 + (i % cols) * (w + SCREEN_GAP), y: y0 + Math.floor(i / cols) * (h + TITLE_BAR + SCREEN_GAP) };
    const at = placeScreen(cur, { w, h }, { ...want, w, h }, [], want);
    cur = { ...cur, screens: [...cur.screens, { id: newId(cur.screens), route, viewport, ...at, w, h }] };
  });
  return cur;
}

export const moveScreen = (doc: WorkspaceDoc, id: string, x: number, y: number): WorkspaceDoc => ({
  ...doc,
  screens: doc.screens.map((s) => (s.id === id ? { ...s, x: Math.round(x), y: Math.round(y) } : s)),
});

export const renameScreen = (doc: WorkspaceDoc, id: string, label: string): WorkspaceDoc => ({
  ...doc,
  screens: doc.screens.map((s) => {
    if (s.id !== id) return s;
    const { label: _old, ...rest } = s;
    return label.trim() ? { ...rest, label: label.trim() } : rest;
  }),
});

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

/** Smallest and largest custom screen side, in CSS px. */
export const MIN_SCREEN_SIDE = 200;
export const MAX_SCREEN_SIDE = 4000;
const side = (n: number) => Math.round(Math.min(MAX_SCREEN_SIDE, Math.max(MIN_SCREEN_SIDE, n)));

/** What the screen settings menu (#328) changes. `null` clears theme / data state. */
export interface ScreenSettings {
  viewport?: ScreenViewport;
  w?: number;
  h?: number;
  theme?: string | null;
  dataState?: string | null;
  /** `main` = the base branch; `null` = back to the design session (#386). */
  branch?: ScreenBranch | null;
}

/**
 * Apply settings to one screen. A preset takes its size; `custom` keeps the current size
 * unless `w` / `h` say otherwise; a size on its own makes the screen custom.
 */
export function setScreenSettings(doc: WorkspaceDoc, id: string, patch: ScreenSettings): WorkspaceDoc {
  return {
    ...doc,
    screens: doc.screens.map((s0) => {
      if (s0.id !== id) return s0;
      let s: Screen = { ...s0 };
      if (patch.viewport && patch.viewport !== "custom" && patch.w !== undefined && patch.h !== undefined && finite(patch.w) && finite(patch.h))
        s = { ...s, viewport: patch.viewport, w: side(patch.w), h: side(patch.h) };
      else if (patch.viewport && patch.viewport !== "custom") s = { ...s, viewport: patch.viewport, w: sizeOf(patch.viewport).w, h: sizeOf(patch.viewport).h };
      else if (patch.viewport === "custom" || patch.w !== undefined || patch.h !== undefined) {
        s = { ...s, viewport: "custom" };
        if (patch.w !== undefined && finite(patch.w)) s.w = side(patch.w);
        if (patch.h !== undefined && finite(patch.h)) s.h = side(patch.h);
      }
      if (patch.theme !== undefined) {
        const { theme: _t, ...rest } = s;
        s = name(patch.theme) ? { ...rest, theme: patch.theme } : rest;
      }
      if (patch.dataState !== undefined) {
        const { dataState: _d, ...rest } = s;
        s = name(patch.dataState) ? { ...rest, dataState: patch.dataState } : rest;
      }
      if (patch.branch !== undefined) {
        const { branch: _b, ...rest } = s;
        s = patch.branch === "main" ? { ...rest, branch: "main" } : rest;
      }
      return s;
    }),
  };
}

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
 * Where `n` new screens the size of `original` go, in order, each next to the one before
 * (option slots #329, #522): a row to the right of `original` while there's room, never over
 * a screen, a section or each other.
 */
export function placeScreens(doc: WorkspaceDoc, original: Screen, n: number): Array<{ x: number; y: number; w: number; h: number }> {
  const out: Array<{ x: number; y: number; w: number; h: number }> = [];
  let anchor: Bounds = original;
  for (let i = 0; i < n; i++) {
    const p = placeScreen(
      doc,
      original,
      anchor,
      out.map((s) => boxOf(s as Screen)),
    );
    const slot = { ...p, w: original.w, h: original.h };
    out.push(slot);
    anchor = slot;
  }
  return out;
}

/**
 * Duplicate a screen (#328): same route and settings, placed next to it in free space (#522),
 * so the copy never covers another screen or section.
 */
export function duplicateScreen(doc: WorkspaceDoc, id: string): { doc: WorkspaceDoc; id: string } | null {
  const src = doc.screens.find((s) => s.id === id);
  if (!src) return null;
  const copy: Screen = { ...src, id: newId(doc.screens), ...placeScreen(doc, src, src) };
  const { label: _l, ...unlabelled } = copy;
  const next: Screen = src.label ? { ...unlabelled, label: `${src.label} copy` } : unlabelled;
  const at = doc.screens.indexOf(src) + 1;
  return { doc: { ...doc, screens: [...doc.screens.slice(0, at), next, ...doc.screens.slice(at)] }, id: next.id };
}

/** The data states a screen can show (#328): live data, the app's declared ones (#291), then Loading / Request error (#307). */
export function dataStateOptions(decl: DataStates | null): Array<{ id: string; label: string }> {
  const declared = decl?.values ?? [];
  const out = [
    { id: "", label: "Default (live data)" },
    ...declared.map((v) => ({ id: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/[-_]/g, " ") })),
  ];
  if (!declared.includes("loading")) out.push({ id: "loading", label: "Loading" });
  if (!declared.includes("request-error")) out.push({ id: "request-error", label: "Request error" });
  return out;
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
    // DA-7: a saved state or Signed out is a fixtures folder; the data worker reads it from the frame URL's `__inspa_state`.
    if (v !== "empty" && v !== "error" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v)) return withDataState(s.route, "__inspa_state", v);
  } catch {
    return s.route;
  }
  return s.route;
}

/** Below this zoom a screen is too small to read: flow arrows rest (a screen's live frame keeps running, see below). */
export const MIN_LIVE_ZOOM = 0.2;

/** At most this many screens' live frames load at once (preload): the app's dev server is not asked for every page at once. */
export const MAX_LOADING = 5;

/**
 * Preload (founder: "preload the damn screens"): every screen runs a live frame for as long as the canvas is open,
 * whatever the camera does, so no screen loads when it is panned or zoomed to (an unmounted frame reloads its app, a
 * white screen). This says which frames to start next: of `want` not yet `started`, as many as MAX_LOADING leaves free
 * beside the `loading` ones, nearest the middle of the view first (measured in canvas units, so the order is the same at
 * every zoom).
 */
export function framesToStart(
  want: readonly Screen[],
  started: ReadonlySet<string>,
  loading: number,
  cam: Camera,
  vw: number,
  vh: number,
  max = MAX_LOADING,
): string[] {
  const free = max - loading;
  if (free <= 0) return [];
  const cx = (Math.max(0, vw) / 2 - cam.x) / cam.zoom;
  const cy = (Math.max(0, vh) / 2 - cam.y) / cam.zoom;
  return want
    .filter((s) => !started.has(s.id))
    .map((s) => ({ id: s.id, d: Math.hypot(s.x + s.w / 2 - cx, s.y + s.h / 2 - cy) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, free)
    .map((k) => k.id);
}

/** A wheel event, as far as telling a mouse from a trackpad goes. */
export interface WheelLike {
  deltaX: number;
  deltaY: number;
  /** 0 = pixels, 1 = lines, 2 = pages. */
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** Wheel events closer together than this are one stream (one flick of a trackpad, one spin of a wheel), in ms. */
export const WHEEL_STREAM_MS = 300;

/**
 * What a wheel event on the canvas does (founder: "ctrl is not great with web browser"): a mouse wheel zooms at the
 * pointer with no key held; a trackpad's two-finger scroll pans and its pinch (which browsers send as a Ctrl + wheel)
 * zooms; Ctrl/⌘ + any wheel zooms; Shift + a mouse wheel pans sideways. A mouse is told from a trackpad by its notches:
 * lines or pages (`deltaMode` 1 or 2), or a pixel step of 50 or more straight up or down. A trackpad scrolls in small
 * steps, often with some sideways; its inertia can end in a big step, so an event keeps the kind of the stream it is in
 * (`prev`, the kind of the last event, if it came less than WHEEL_STREAM_MS before).
 */
export function wheelIntent(
  e: WheelLike,
  prev: { kind: "mouse" | "trackpad"; at: number } | null,
  now: number,
): { kind: "mouse" | "trackpad"; act: "zoom" | "pan" } {
  const ax = Math.abs(e.deltaX);
  const ay = Math.abs(e.deltaY);
  let kind: "mouse" | "trackpad";
  if (e.deltaMode !== 0) kind = "mouse";
  else if (prev && now - prev.at < WHEEL_STREAM_MS) kind = prev.kind;
  else kind = ax === 0 && ay >= 50 ? "mouse" : "trackpad";
  if (e.ctrlKey || e.metaKey) return { kind, act: "zoom" };
  return { kind, act: kind === "mouse" && !e.shiftKey ? "zoom" : "pan" };
}

/**
 * The zoom factor for a wheel event that zooms: a pinch (small pixel steps) as before, exp(-deltaY / 100); a mouse notch
 * (about 100px, or 3 lines) about 15%, whatever the browser's scroll step.
 */
export function wheelZoomFactor(e: Pick<WheelLike, "deltaY" | "deltaMode">, kind: "mouse" | "trackpad"): number {
  const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY;
  if (kind === "trackpad") return Math.exp(-px * 0.01);
  // A notch is clamped to one notch's worth, so a fast spin zooms in steps the glide can follow.
  return Math.exp(-Math.max(-200, Math.min(200, px)) * 0.0016);
}

/**
 * One frame of a smoothed zoom or pan (the wheel's): move the drawn camera `shown` a fraction `a` (0..1) of the way to
 * `target`. The zoom moves on a log scale, and the canvas point under the pointer (px, py) moves in a straight line
 * from the one under it now to the one under it at the target, so a zoom about the pointer keeps that point exactly
 * under it all the way. Returns `target` itself once within a quarter pixel and a tenth of a percent of it.
 */
export function glideStep(shown: Camera, target: Camera, px: number, py: number, a: number): Camera {
  const zoom = shown.zoom * Math.pow(target.zoom / shown.zoom, a);
  const fromX = (px - shown.x) / shown.zoom;
  const fromY = (py - shown.y) / shown.zoom;
  const toX = (px - target.x) / target.zoom;
  const toY = (py - target.y) / target.zoom;
  const next = { zoom, x: px - (fromX + (toX - fromX) * a) * zoom, y: py - (fromY + (toY - fromY) * a) * zoom };
  const close = Math.abs(Math.log(next.zoom / target.zoom)) < 1e-3 && Math.abs(next.x - target.x) < 0.25 && Math.abs(next.y - target.y) < 0.25;
  return close ? target : next;
}

/** "Desktop" (a class at its default size), "Full HD", "iPad landscape", "Desktop 16:9", "Tablet 900×1200", "Custom 1000×600". */
export function viewportLabel(s: Screen): string {
  if (s.viewport === "custom") return `Custom ${s.w}×${s.h}`;
  const cls = SCREEN_VIEWPORTS.find((v) => v.id === s.viewport);
  if (!cls) return s.viewport;
  if (s.w === cls.w && s.h === cls.h) return cls.label;
  const m = presetOf(s);
  if (m) return m.landscape ? `${m.preset.label} landscape` : m.preset.label;
  const d = s.viewport === "desktop" ? desktopSize(s) : undefined;
  return d ? `Desktop ${d.label}` : `${cls.label} ${s.w}×${s.h}`;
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
/**
 * Room kept inside a section's top edge for its name, in canvas px. None since #1366: the name is
 * drawn above the section at one size on screen, like a screen's title. (A section saved before
 * that keeps its taller box until it is tidied or its screens move.)
 */
export const SECTION_LABEL = 0;
/** Size of a section drawn with nothing selected. */
export const EMPTY_SECTION = { w: 1600, h: 1000 };
/** Smallest section the Section tool or a resize makes, in canvas px. */
export const MIN_SECTION = { w: 240, h: 160 };

const withSections = (doc: WorkspaceDoc, sections: Section[]): WorkspaceDoc => {
  const { sections: _old, ...rest } = doc;
  return sections.length ? { ...rest, sections } : rest;
};
export const sectionsOf = (doc: WorkspaceDoc): Section[] => doc.sections ?? [];

/** The section a screen belongs to, if any. */
export const sectionOf = (doc: WorkspaceDoc, screenId: string): Section | undefined => sectionsOf(doc).find((s) => s.screens.includes(screenId));
/** The section a Scratch item belongs to, if any. */
export const scratchSectionOf = (doc: WorkspaceDoc, itemId: string): Section | undefined => sectionsOf(doc).find((s) => s.scratch?.includes(itemId));

/** The box a section needs around these screens (title bars, padding and its label included). */
export function sectionBoxFor(screens: Screen[]): Bounds | null {
  const b = boundsOf(screens);
  if (!b) return null;
  return { x: b.x - SECTION_PAD, y: b.y - SECTION_PAD - SECTION_LABEL, w: b.w + SECTION_PAD * 2, h: b.h + SECTION_PAD * 2 + SECTION_LABEL };
}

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

/** Move these items by (dx, dy) (rounded), then apply the drop rule. */
export function moveItems(doc: WorkspaceDoc, moved: Moved, dx: number, dy: number): WorkspaceDoc {
  const ddx = Math.round(dx);
  const ddy = Math.round(dy);
  if (!ddx && !ddy) return doc;
  const by =
    <T extends { id: string; x: number; y: number }>(list: readonly string[] | undefined) =>
    (i: T): T =>
      list?.includes(i.id) ? { ...i, x: i.x + ddx, y: i.y + ddy } : i;
  let next: WorkspaceDoc = { ...doc, screens: doc.screens.map(by(moved.screens)) };
  if (moved.components?.length && doc.components) next = { ...next, components: doc.components.map(by(moved.components)) };
  if (moved.scratch?.length && doc.scratch) next = { ...next, scratch: doc.scratch.map(by(moved.scratch)) };
  return dropItems(next, moved);
}

/** Which section each moved item would be in after `dropItems`: the drop target to highlight while dragging. */
export function dropTargets(doc: WorkspaceDoc, moved: Moved): string[] {
  return sectionsOf(doc)
    .filter(
      (s) =>
        s.screens.some((m) => moved.screens?.includes(m)) ||
        !!s.components?.some((m) => moved.components?.includes(m)) ||
        !!s.scratch?.some((m) => moved.scratch?.includes(m)),
    )
    .map((s) => s.id);
}

function newSectionId(doc: WorkspaceDoc): string {
  const ids = new Set(sectionsOf(doc).map((s) => s.id));
  let n = ids.size + 1;
  while (ids.has(`sec${n}`)) n++;
  return `sec${n}`;
}

/** What no section holds and has its centre in `box`: what a new or resized section takes in. */
function looseIn(doc: WorkspaceDoc, box: Bounds, except: Moved = {}): Moved {
  const secs = sectionsOf(doc);
  const inAny = (kind: "screens" | "components" | "scratch", id: string) => secs.some((s) => (s[kind] ?? []).includes(id));
  const inside = (b: Bounds) => contains(box, centre(b).x, centre(b).y);
  return {
    screens: doc.screens
      .filter((s) => !inAny("screens", s.id) && !except.screens?.includes(s.id) && inside({ x: s.x, y: s.y, w: s.w, h: s.h }))
      .map((s) => s.id),
    components: componentsOf(doc)
      .filter((c) => !inAny("components", c.id) && inside(c))
      .map((c) => c.id),
    scratch: (doc.scratch ?? []).filter((i) => !inAny("scratch", i.id) && inside(i)).map((i) => i.id),
  };
}

/**
 * **Wrap in section** (#330): a new section around these screens (taken out of any other section), hugging them; what
 * no section holds and sits inside it joins too, so nothing is left inside a section without being in it. With no
 * screens, an empty section of `EMPTY_SECTION` size centred on `at` (in free space). Returns the new section's id.
 */
export function createSection(
  doc: WorkspaceDoc,
  screenIds: string[],
  name = "Section",
  at: { x: number; y: number } = { x: 0, y: 0 },
): { doc: WorkspaceDoc; id: string } {
  const members = doc.screens.filter((s) => screenIds.includes(s.id));
  const id = newSectionId(doc);
  if (!members.length) {
    const want = { x: Math.round(at.x - EMPTY_SECTION.w / 2), y: Math.round(at.y - EMPTY_SECTION.h / 2) };
    // An empty section goes where asked if that's free, else the nearest free spot (#522).
    const box = { ...placeBox(obstaclesOf(doc), EMPTY_SECTION, { ...want, ...EMPTY_SECTION }, want), ...EMPTY_SECTION };
    return { doc: withSections(doc, [...sectionsOf(doc), { id, name: name.trim() || "Section", ...box, screens: [] }]), id };
  }
  const ids = members.map((s) => s.id);
  // A section whose screens all moved into the new one goes away, not left behind empty (#1137).
  const others = sectionsOf(doc)
    .map((sec) => ({ had: sec.screens.length > 0 || !!sec.components?.length || !!sec.scratch?.length, sec: without(sec, { screens: ids }) }))
    .filter((o) => o.sec.screens.length > 0 || !!o.sec.components?.length || !!o.sec.scratch?.length || !o.had)
    .map((o) => o.sec);
  const base = withSections(doc, others);
  const box = sectionBoxFor(members)!;
  const section: Section = adding({ id, name: name.trim() || "Section", ...box, screens: ids, hug: true }, looseIn(base, box, { screens: ids }));
  return { doc: layoutSections(withSections(base, [...others, section])), id };
}

/**
 * The **Section tool**: a section drawn over `rect` (any corner first), at least `MIN_SECTION`; what no section holds
 * and has its centre inside joins it. It keeps the size drawn (it only grows to fit what it holds).
 */
export function drawSection(doc: WorkspaceDoc, rect: Bounds, name = "Section"): { doc: WorkspaceDoc; id: string } {
  const x = Math.round(Math.min(rect.x, rect.x + rect.w));
  const y = Math.round(Math.min(rect.y, rect.y + rect.h));
  const box = { x, y, w: Math.max(MIN_SECTION.w, Math.round(Math.abs(rect.w))), h: Math.max(MIN_SECTION.h, Math.round(Math.abs(rect.h))) };
  const id = newSectionId(doc);
  const section = adding({ id, name: name.trim() || "Section", ...box, screens: [] }, looseIn(doc, box));
  return { doc: layoutSections(withSections(doc, [...sectionsOf(doc), section])), id };
}

/**
 * Resize a section by hand (its handles) to `box`: never smaller than what it holds plus `SECTION_PAD` (nor than
 * `MIN_SECTION`), and from then on it keeps its size (no longer hugging). What no section holds and now has its centre
 * inside joins it.
 */
export function resizeSection(doc: WorkspaceDoc, id: string, box: Bounds): WorkspaceDoc {
  const sec = sectionsOf(doc).find((s) => s.id === id);
  if (!sec) return doc;
  let x0 = Math.round(Math.min(box.x, box.x + box.w));
  let y0 = Math.round(Math.min(box.y, box.y + box.h));
  let x1 = Math.round(Math.max(box.x, box.x + box.w));
  let y1 = Math.round(Math.max(box.y, box.y + box.h));
  const c = sectionContentBox(doc, sec);
  if (c) {
    x0 = Math.min(x0, c.x);
    y0 = Math.min(y0, c.y);
    x1 = Math.max(x1, c.x + c.w);
    y1 = Math.max(y1, c.y + c.h);
  }
  // Too small: grow away from the edge that stayed (the right or bottom edge when the left or top moved past it).
  if (x1 - x0 < MIN_SECTION.w) {
    if (box.x !== sec.x) x0 = x1 - MIN_SECTION.w;
    else x1 = x0 + MIN_SECTION.w;
  }
  if (y1 - y0 < MIN_SECTION.h) {
    if (box.y !== sec.y) y0 = y1 - MIN_SECTION.h;
    else y1 = y0 + MIN_SECTION.h;
  }
  const { hug: _hug, ...rest } = sec;
  const next: Section = { ...rest, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const grown = adding(
    next,
    looseIn(
      withSections(
        doc,
        sectionsOf(doc).map((s) => (s.id === id ? next : s)),
      ),
      next,
    ),
  );
  return layoutSections(
    withSections(
      doc,
      sectionsOf(doc).map((s) => (s.id === id ? grown : s)),
    ),
  );
}

/** **Fit to content**: the section hugs what it holds again (an empty one keeps its box). */
export function fitSection(doc: WorkspaceDoc, id: string): WorkspaceDoc {
  return layoutSections(
    withSections(
      doc,
      sectionsOf(doc).map((s) => (s.id === id ? { ...s, hug: true } : s)),
    ),
  );
}

export const renameSection = (doc: WorkspaceDoc, id: string, name: string): WorkspaceDoc =>
  withSections(
    doc,
    sectionsOf(doc).map((s) => (s.id === id && name.trim() ? { ...s, name: name.trim().slice(0, 200) } : s)),
  );

/** Remove a section (Ungroup); what it held stays where it is, in no section. */
export const removeSection = (doc: WorkspaceDoc, id: string): WorkspaceDoc =>
  withSections(
    doc,
    sectionsOf(doc).filter((s) => s.id !== id),
  );

/** Drag a section: it and everything it holds (screens, nodes, Scratch items) move by (dx, dy). */
export function moveSection(doc: WorkspaceDoc, id: string, dx: number, dy: number): WorkspaceDoc {
  const sec = sectionsOf(doc).find((s) => s.id === id);
  if (!sec) return doc;
  const ddx = Math.round(dx);
  const ddy = Math.round(dy);
  if (!ddx && !ddy) return doc;
  const by =
    <T extends { id: string; x: number; y: number }>(list: readonly string[] | undefined) =>
    (i: T): T =>
      list?.includes(i.id) ? { ...i, x: i.x + ddx, y: i.y + ddy } : i;
  let next: WorkspaceDoc = { ...doc, screens: doc.screens.map(by(sec.screens)) };
  if (sec.components?.length && doc.components) next = { ...next, components: doc.components.map(by(sec.components)) };
  if (sec.scratch?.length && doc.scratch) next = { ...next, scratch: doc.scratch.map(by(sec.scratch)) };
  return withSections(
    next,
    sectionsOf(doc).map((s) => (s.id === id ? { ...s, x: s.x + ddx, y: s.y + ddy } : s)),
  );
}

/**
 * Put screens in a section from outside the canvas (the sidebar's drag and drop): into `sectionId`, in a row to the
 * right of what it holds (or at its top-left when it is empty), and it grows; with `null`, out of their section to the
 * nearest free spot beside it. Membership follows the canvas, so the screens are moved where they belong.
 */
export function putInSection(doc: WorkspaceDoc, screenIds: string[], sectionId: string | null): WorkspaceDoc {
  const ids = doc.screens.filter((s) => screenIds.includes(s.id) && sectionOf(doc, s.id)?.id !== (sectionId ?? undefined)).map((s) => s.id);
  if (!ids.length) return doc;
  const gone: Moved = { screens: ids };
  if (sectionId) {
    const sec = sectionsOf(doc).find((s) => s.id === sectionId);
    if (!sec) return doc;
    const inner = unionAll(memberBoxes(doc, sec, gone));
    let x = inner ? inner.x + inner.w + SCREEN_GAP : sec.x + SECTION_PAD;
    const y = (inner ? inner.y : sec.y + SECTION_PAD) + TITLE_BAR;
    const at = new Map<string, { x: number; y: number }>();
    for (const s of doc.screens.filter((s) => ids.includes(s.id))) {
      at.set(s.id, { x, y });
      x += extentWidth(s) + SCREEN_GAP;
    }
    const screens = doc.screens.map((s) => (at.has(s.id) ? { ...s, ...at.get(s.id)! } : s));
    return layoutSections(
      withSections(
        { ...doc, screens },
        sectionsOf(doc).map((s) => (s.id === sectionId ? adding(without(s, gone), gone) : without(s, gone))),
      ),
    );
  }
  // Out: each screen to the nearest free spot beside the section it was in.
  let cur = layoutSections(
    withSections(
      doc,
      sectionsOf(doc).map((s) => without(s, gone)),
    ),
  );
  for (const id of ids) {
    const s = cur.screens.find((x) => x.id === id)!;
    const from = sectionOf(doc, id);
    const rest: WorkspaceDoc = { ...cur, screens: cur.screens.filter((x) => x.id !== id) };
    const anchor: Bounds = from ? { x: from.x + from.w + SCREEN_GAP, y: from.y + TITLE_BAR, w: s.w, h: s.h } : s;
    const p = placeScreen(rest, s, anchor);
    cur = { ...cur, screens: cur.screens.map((x) => (x.id === id ? { ...x, ...p } : x)) };
  }
  return cur;
}

/**
 * After screens moved (#330): the drop rule for them (`dropItems`): each belongs to the section its centre is now in,
 * or to none, and the sections are sized for what they hold.
 */
export const assignSections = (doc: WorkspaceDoc, movedIds: string[]): WorkspaceDoc => dropItems(doc, { screens: movedIds });

/** Move several screens together by (dx, dy), then update which section each is in. */
export function moveScreens(doc: WorkspaceDoc, ids: string[], dx: number, dy: number): WorkspaceDoc {
  const ddx = Math.round(dx);
  const ddy = Math.round(dy);
  const moved = { ...doc, screens: doc.screens.map((s) => (ids.includes(s.id) ? { ...s, x: s.x + ddx, y: s.y + ddy } : s)) };
  return assignSections(moved, ids);
}

export type AlignMode = "left" | "top";
export type DistributeAxis = "horizontal" | "vertical";

/** Align the screens' left edges (or tops) to the leftmost (topmost) one. */
export function alignScreens(doc: WorkspaceDoc, ids: string[], mode: AlignMode): WorkspaceDoc {
  const sel = doc.screens.filter((s) => ids.includes(s.id));
  if (sel.length < 2) return doc;
  const to = Math.min(...sel.map((s) => (mode === "left" ? s.x : s.y)));
  const next = { ...doc, screens: doc.screens.map((s) => (ids.includes(s.id) ? (mode === "left" ? { ...s, x: to } : { ...s, y: to }) : s)) };
  return assignSections(next, ids);
}

/**
 * Even spacing: the first and last screens (by position along the axis) stay put and the
 * others are spaced with equal gaps between them. Screens that don't fit (they'd overlap)
 * are laid out from the first one with the default gap instead.
 */
export function distributeScreens(doc: WorkspaceDoc, ids: string[], axis: DistributeAxis): WorkspaceDoc {
  const h = axis === "horizontal";
  const pos = (s: Screen) => (h ? s.x : s.y - TITLE_BAR);
  const len = (s: Screen) => (h ? s.w : s.h + TITLE_BAR);
  const sel = doc.screens.filter((s) => ids.includes(s.id)).sort((a, b) => pos(a) - pos(b));
  if (sel.length < 2) return doc;
  const first = sel[0]!;
  const last = sel[sel.length - 1]!;
  const span = pos(last) + len(last) - pos(first);
  const free = span - sel.reduce((n, s) => n + len(s), 0);
  const gap = free >= 0 ? free / (sel.length - 1) : SCREEN_GAP;
  const at = new Map<string, number>();
  let cur = pos(first);
  for (const s of sel) {
    at.set(s.id, Math.round(cur));
    cur += len(s) + gap;
  }
  const next = {
    ...doc,
    screens: doc.screens.map((s) => {
      const p = at.get(s.id);
      if (p === undefined) return s;
      return h ? { ...s, x: p } : { ...s, y: p + TITLE_BAR };
    }),
  };
  return assignSections(next, ids);
}

/** Screens whose box (title bar included) touches the rectangle: the marquee selection. */
export function screensInRect(doc: WorkspaceDoc, r: Bounds): string[] {
  const n = { x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h) };
  return doc.screens.filter((s) => overlaps(boxOf(s), n)).map((s) => s.id);
}

// ---- Flows (#331): screens linked in presenting order ----

const withFlows = (doc: WorkspaceDoc, flows: Flow[]): WorkspaceDoc => {
  const { flows: _old, ...rest } = doc;
  return flows.length ? { ...rest, flows } : rest;
};
export const flowsOf = (doc: WorkspaceDoc): Flow[] => doc.flows ?? [];

function newFlowId(doc: WorkspaceDoc): string {
  const ids = new Set(flowsOf(doc).map((f) => f.id));
  let n = ids.size + 1;
  while (ids.has(`flow${n}`)) n++;
  return `flow${n}`;
}

/** A name no flow has yet: "Flow 1", "Flow 2", … */
export function nextFlowName(doc: WorkspaceDoc): string {
  const names = new Set(flowsOf(doc).map((f) => f.name));
  let n = flowsOf(doc).length + 1;
  while (names.has(`Flow ${n}`)) n++;
  return `Flow ${n}`;
}

/** Create a flow (#331) of these screens, in this order (unknown ids and repeats dropped). */
export function createFlow(doc: WorkspaceDoc, name: string, screenIds: string[] = []): { doc: WorkspaceDoc; id: string } {
  const known = new Set(doc.screens.map((s) => s.id));
  const id = newFlowId(doc);
  const flow: Flow = { id, name: name.trim().slice(0, 200) || nextFlowName(doc), screens: [...new Set(screenIds.filter((s) => known.has(s)))] };
  return { doc: withFlows(doc, [...flowsOf(doc), flow]), id };
}

export const renameFlow = (doc: WorkspaceDoc, id: string, name: string): WorkspaceDoc =>
  withFlows(
    doc,
    flowsOf(doc).map((f) => (f.id === id && name.trim() ? { ...f, name: name.trim().slice(0, 200) } : f)),
  );

export const removeFlow = (doc: WorkspaceDoc, id: string): WorkspaceDoc =>
  withFlows(
    doc,
    flowsOf(doc).filter((f) => f.id !== id),
  );

/** Add a screen at the end of a flow (no-op when it's already in it). */
export function addToFlow(doc: WorkspaceDoc, id: string, screenId: string): WorkspaceDoc {
  if (!doc.screens.some((s) => s.id === screenId)) return doc;
  const f = flowsOf(doc).find((x) => x.id === id);
  if (!f || f.screens.includes(screenId)) return doc;
  return withFlows(
    doc,
    flowsOf(doc).map((x) => (x.id === id ? { ...x, screens: [...x.screens, screenId] } : x)),
  );
}

export const removeFromFlow = (doc: WorkspaceDoc, id: string, screenId: string): WorkspaceDoc =>
  withFlows(
    doc,
    flowsOf(doc).map((f) => (f.id === id ? { ...f, screens: f.screens.filter((m) => m !== screenId) } : f)),
  );

/** Move a flow's screen one step earlier (-1) or later (+1) in its order. */
export function moveInFlow(doc: WorkspaceDoc, id: string, screenId: string, dir: -1 | 1): WorkspaceDoc {
  const f = flowsOf(doc).find((x) => x.id === id);
  if (!f) return doc;
  const i = f.screens.indexOf(screenId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= f.screens.length) return doc;
  const screens = [...f.screens];
  [screens[i], screens[j]] = [screens[j]!, screens[i]!];
  return withFlows(
    doc,
    flowsOf(doc).map((x) => (x.id === id ? { ...x, screens } : x)),
  );
}

/**
 * Connect two screens with an arrow (#331): `to` goes after `from` in a flow. A flow that ends at
 * `from` (and doesn't have `to` yet) grows; otherwise a new flow `[from, to]` starts.
 */
export function connectScreens(doc: WorkspaceDoc, from: string, to: string): { doc: WorkspaceDoc; id: string } | null {
  if (from === to || !doc.screens.some((s) => s.id === from) || !doc.screens.some((s) => s.id === to)) return null;
  const tail = flowsOf(doc).find((f) => f.screens[f.screens.length - 1] === from && !f.screens.includes(to));
  if (tail) return { doc: addToFlow(doc, tail.id, to), id: tail.id };
  return createFlow(doc, nextFlowName(doc), [from, to]);
}

/** The screens of a flow, in order (ids that no longer exist skipped). */
export const flowScreens = (doc: WorkspaceDoc, flow: Flow): Screen[] =>
  flow.screens.map((id) => doc.screens.find((s) => s.id === id)).filter((s): s is Screen => !!s);

/** Where a line from a box's centre towards (tx, ty) leaves the box. */
function exitPoint(b: Bounds, tx: number, ty: number): { x: number; y: number } {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const k = Math.min(dx ? b.w / 2 / Math.abs(dx) : Infinity, dy ? b.h / 2 / Math.abs(dy) : Infinity);
  return { x: cx + dx * k, y: cy + dy * k };
}

/** One arrow on the canvas (#331): from one screen's edge to the next one's, in canvas px. */
export interface FlowArrow {
  flow: string;
  from: string;
  to: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Every flow's arrows, between consecutive screens (title bars included in the boxes). */
export function flowArrows(doc: WorkspaceDoc, moved?: { ids: string[]; dx: number; dy: number } | null): FlowArrow[] {
  const at = (s: Screen) => (moved?.ids.includes(s.id) ? { ...s, x: s.x + moved.dx, y: s.y + moved.dy } : s);
  const out: FlowArrow[] = [];
  for (const f of flowsOf(doc)) {
    const list = flowScreens(doc, f).map(at);
    for (let i = 1; i < list.length; i++) {
      const a = boxOf(list[i - 1]!);
      const b = boxOf(list[i]!);
      const p = exitPoint(a, b.x + b.w / 2, b.y + b.h / 2);
      const q = exitPoint(b, a.x + a.w / 2, a.y + a.h / 2);
      out.push({ flow: f.id, from: list[i - 1]!.id, to: list[i]!.id, x1: p.x, y1: p.y, x2: q.x, y2: q.y });
    }
  }
  return out;
}

/** A screen's route for Present mode (#331): its data state, plus the flag that starts the overlay presenting. */
export function presentRoute(s: Screen, decl: DataStates | null): string {
  try {
    const u = new URL(screenRoute(s, decl), "http://x");
    u.searchParams.set(PRESENT_QUERY, "1");
    return u.pathname + u.search + u.hash;
  } catch {
    return s.route;
  }
}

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

/**
 * The states the States control shows for a screen (#1375): every data state the app declared,
 * then Loading and Request error (#307), without the state the screen itself is in.
 */
export function statesFor(s: Pick<Screen, "dataState">, decl: DataStates | null): string[] {
  return dataStateOptions(decl)
    .map((o) => o.id)
    .filter((id) => id && id !== s.dataState)
    .slice(0, MAX_SCREEN_STATES);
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

/** The route a state frame loads: its screen's route in that state. */
export const stateRoute = (s: Screen, state: string, decl: DataStates | null): string => screenRoute({ ...s, dataState: state }, decl);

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

/** The name "Pin this state" offers (#234): the screen's title and the open dialog's ("Invoices · New invoice"). */
export function defaultPinnedName(s: Screen, title: string | null | undefined): string {
  const t = pinnedName(title);
  return `${screenTitle(s)} · ${t ?? "Pinned state"}`.slice(0, MAX_PINNED_NAME);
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

/** Rename a pinned state (#234); an empty name keeps the old one. */
export function renamePinnedState(doc: WorkspaceDoc, id: string, pinId: string, name: string): WorkspaceDoc {
  const label = pinnedName(name);
  const s = doc.screens.find((x) => x.id === id);
  const pin = s?.pinned?.find((p) => p.id === pinId);
  if (!label || !pin || pin.name === label) return doc;
  return {
    ...doc,
    screens: doc.screens.map((x) => (x.id === id ? { ...x, pinned: (x.pinned ?? []).map((p) => (p.id === pinId ? { ...p, name: label } : p)) } : x)),
  };
}

/** Remove a pinned state (#234). */
export function removePinnedState(doc: WorkspaceDoc, id: string, pinId: string): WorkspaceDoc {
  const s = doc.screens.find((x) => x.id === id);
  if (!s?.pinned?.some((p) => p.id === pinId)) return doc;
  return {
    ...doc,
    screens: doc.screens.map((x): Screen => {
      if (x.id !== id) return x;
      const { pinned: _old, ...rest } = x;
      const left = (x.pinned ?? []).filter((p) => p.id !== pinId);
      return left.length ? { ...rest, pinned: left } : rest;
    }),
  };
}

// ---- Token nodes (design-system canvas, the Design system canvas docs page) ----

/**
 * What a token group node draws, beside the component nodes: colour swatches, the type ramp, spacing, radius and
 * shadow scales, and the rest as text. Each token in it is edited in place (./tokenEdits.ts). Token nodes are laid out
 * by ./systemCanvasModel.ts on the Design system page and are never saved: the tokens file is their truth.
 */
export type TokenGroupKind = "color" | "type" | "spacing" | "radius" | "shadow" | "other";

/** One token node: a group of tokens of one kind (`tokens` are their names) and where it is drawn. */
export interface TokenGroupNode extends Bounds {
  id: string;
  kind: TokenGroupKind;
  tokens: string[];
}

/** The editor a token of each group gets in place: a colour picker, a length bar, a shadow or type field, or text. */
export const TOKEN_EDITORS: Record<TokenGroupKind, "color" | "length" | "shadow" | "type" | "text"> = {
  color: "color",
  type: "type",
  spacing: "length",
  radius: "length",
  shadow: "shadow",
  other: "text",
};

// ---- Component nodes (#1377) ----

/** Most rows a component node's grid shows. */
export const MAX_COMPONENT_ROWS = 24;
/** One grid cell, the row-label column, the card's head (file, usage, check, the rows bar) and its padding, in canvas px. */
export const COMPONENT_CELL = { w: 260, h: 120 };
export const COMPONENT_LABEL_W = 180;
export const COMPONENT_HEAD_H = 148;
export const COMPONENT_PAD = 24;

const withComponents = (doc: WorkspaceDoc, components: ComponentNode[]): WorkspaceDoc => {
  const { components: _old, ...rest } = doc;
  return components.length ? { ...rest, components } : rest;
};
export const componentsOf = (doc: WorkspaceDoc): ComponentNode[] => doc.components ?? [];

/** A node's box with its title bar, like a screen's. */
export const componentBox = (c: Pick<ComponentNode, "x" | "y" | "w" | "h">): Bounds => ({ x: c.x, y: c.y - TITLE_BAR, w: c.w, h: c.h + TITLE_BAR });

/** How big a node's card is for a grid of `rows` × `cols` (at least one of each). */
export function componentNodeSize(rows: number, cols: number): { w: number; h: number } {
  const r = Math.max(1, Math.min(MAX_COMPONENT_ROWS, rows));
  const c = Math.max(1, cols);
  return { w: COMPONENT_PAD * 2 + COMPONENT_LABEL_W + c * COMPONENT_CELL.w, h: COMPONENT_PAD + COMPONENT_HEAD_H + r * COMPONENT_CELL.h };
}

function newComponentId(doc: WorkspaceDoc): string {
  const ids = new Set(componentsOf(doc).map((c) => c.id));
  let n = ids.size + 1;
  while (ids.has(`c${n}`)) n++;
  return `c${n}`;
}

/** The node of a component already on the canvas, if any (a component has one node). */
export const componentNodeFor = (doc: WorkspaceDoc, c: { name: string; file: string }): ComponentNode | undefined =>
  componentsOf(doc).find((x) => x.name === c.name && x.file === c.file);

/**
 * Put a component on the canvas (#1377): at `at` (the card's top-left, e.g. where it was dropped)
 * when no screen or node is there, else in the free spot nearest to it; with no `at`, to the right
 * of everything. A component that is already there is not added twice: its node's id comes back.
 * A node dropped inside a section joins it.
 */
export function addComponent(
  doc: WorkspaceDoc,
  c: { name: string; file: string },
  size: { w: number; h: number },
  at?: { x: number; y: number },
): { doc: WorkspaceDoc; id: string } {
  const have = componentNodeFor(doc, c);
  if (have) return { doc, id: have.id };
  const box = { w: size.w, h: size.h + TITLE_BAR };
  const all = [boundsOf(doc.screens), ...sectionsOf(doc), ...componentsOf(doc).map(componentBox)].filter((b): b is Bounds => !!b);
  const right = all.length ? Math.max(...all.map((b) => b.x + b.w)) : 0;
  const top = all.length ? Math.min(...all.map((b) => b.y)) : -TITLE_BAR;
  const anchor: Bounds = at ? { x: at.x, y: at.y - TITLE_BAR, ...box } : { x: all.length ? right + SCREEN_GAP : 0, y: top, ...box };
  // A drop may land inside a section (the node joins it), so sections are not obstacles for it.
  const obstacles = at ? [...doc.screens.map(boxOf), ...componentsOf(doc).map(componentBox)] : obstaclesOf(doc);
  const p = placeBox(obstacles, box, anchor, { x: anchor.x, y: anchor.y });
  const id = newComponentId(doc);
  const node: ComponentNode = { id, name: c.name, file: c.file, x: p.x, y: p.y + TITLE_BAR, w: size.w, h: size.h };
  return { doc: assignComponentSection(withComponents(doc, [...componentsOf(doc), node]), id), id };
}

/** After a node moved, grew or was added: the drop rule for it (`dropItems`). */
export const assignComponentSection = (doc: WorkspaceDoc, id: string): WorkspaceDoc => dropItems(doc, { components: [id] });

/** The section a component node sits in, if any. */
export const componentSectionOf = (doc: WorkspaceDoc, id: string): Section | undefined => sectionsOf(doc).find((s) => s.components?.includes(id));

/** Drag a node by (dx, dy), then update which section it is in. */
export function moveComponent(doc: WorkspaceDoc, id: string, dx: number, dy: number): WorkspaceDoc {
  if (!componentsOf(doc).some((c) => c.id === id)) return doc;
  const moved = withComponents(
    doc,
    componentsOf(doc).map((c) => (c.id === id ? { ...c, x: c.x + Math.round(dx), y: c.y + Math.round(dy) } : c)),
  );
  return assignComponentSection(moved, id);
}

export function removeComponent(doc: WorkspaceDoc, id: string): WorkspaceDoc {
  const next = withComponents(
    doc,
    componentsOf(doc).filter((c) => c.id !== id),
  );
  return withSections(
    next,
    sectionsOf(next).map((sec): Section => {
      if (!sec.components?.includes(id)) return sec;
      const { components, ...rest } = sec;
      const left = components.filter((m) => m !== id);
      return left.length ? { ...rest, components: left } : rest;
    }),
  );
}

/** The designer confirmed or edited a node's rows (#1377): they are saved, and the card takes the grid's size. */
export function setComponentRows(doc: WorkspaceDoc, id: string, rows: ComponentRow[], size: { w: number; h: number }): WorkspaceDoc {
  const clean = rows.filter((r) => r.prop && r.values.length).map((r) => ({ prop: r.prop, values: [...new Set(r.values)] }));
  const next = withComponents(
    doc,
    componentsOf(doc).map((c) => (c.id === id ? { ...c, rows: clean, w: size.w, h: size.h } : c)),
  );
  return assignComponentSection(next, id);
}

/** A node's card resized to its grid (the detected rows are only known once its component has loaded). */
export function resizeComponent(doc: WorkspaceDoc, id: string, size: { w: number; h: number }): WorkspaceDoc {
  const c = componentsOf(doc).find((x) => x.id === id);
  if (!c || (c.w === size.w && c.h === size.h)) return doc;
  return assignComponentSection(
    withComponents(
      doc,
      componentsOf(doc).map((x) => (x.id === id ? { ...x, w: size.w, h: size.h } : x)),
    ),
    id,
  );
}

/** Sections and component nodes: what Zoom to fit shows besides the screens. */
export const extraBounds = (doc: WorkspaceDoc): Bounds[] => [
  ...sectionsOf(doc),
  ...componentsOf(doc).map(componentBox),
  ...(doc.scratch ?? []).map(({ x, y, w, h }) => ({ x, y, w, h })),
  ...(doc.blankDrafts ?? []).map(({ x, y, w, h }) => ({ x, y, w, h })),
];
