/**
 * The doc store (docs/architecture.md, "The editor's three stores"): the canvas document as the editor draws it. In
 * this slice (#312, part 2) it is the frames and the flow arrows between them, and nothing else: **no screen groups**
 * (master doc › E00: "Frames are free on the infinite canvas, arranged by flow"; no sections, no Section tool).
 * Drafts are frames with a Draft badge.
 *
 * Like the session store it is a mirror the host feeds (`mirror`), from the workspace file until the canvas document
 * is a Yjs doc; the editor reads it in slices and never writes it. Moving a frame and Arrange by flow need the write
 * path, and come with it.
 *
 * Also here: the canvas geometry the editor needs and can test without a DOM, in canvas px (the world): the camera,
 * fit, zoom about a point, and where a flow arrow runs between two frames.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { CAMERA_MAX_ZOOM, CAMERA_MIN_ZOOM } from "./camera.js";
import type { CanvasNote, Flow } from "./flow/flows.js";

/** A screen on the canvas: a live frame of the app at `route`, or a draft (no app behind it yet). */
export interface Frame {
  id: string;
  /** The screen's name in its header ("Invoices"). */
  name: string;
  /** Its route, shown in the header after the name ("/invoices"); empty for a draft. */
  route: string;
  /** Its top-left corner and size, in canvas px. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** What the frame loads: the app's URL for `route`, or null (no app yet, or a draft). The host builds it. */
  src: string | null;
  /** A draft (a screen that is not in the app yet): no live frame, a Draft badge in its header. */
  draft?: boolean;
  /** A spread state or a pinned state of this screen (FR-7, FR-10): it sits in the row right of it, and moves with it. */
  stateOf?: string;
  /** A pinned state's recipe: after the app says ready, the host puts the frame back in this state (opaque JSON). */
  recipe?: unknown;
  /** The screen crashed on its last load (the minimap outlines it in danger; the frame status is FR-8). */
  crashed?: boolean;
}

/** A flow arrow: `to` comes after `from` when a person goes through the app. */
export interface Arrow {
  from: string;
  to: string;
  /**
   * Set only for a link the engine found (FR-12, engine #314): which kind, the navigating element's text and where it
   * sits in the source frame. An arrow without it (a flow step the document orders) is drawn plain and unlabelled.
   */
  kind?: "link" | "redirect" | "opens" | "seen";
  text?: string;
  at?: { x: number; y: number; w: number; h: number };
  /** Where the link is in the code, for Go to source. */
  source?: { file: string; line: number };
}

/**
 * A shared section of an HTML/CSS project (#1413, master doc › C07-HtmlCss): a partial every page that includes it
 * shows (`components/site-header.html`), from the host's `GET /api/sections`. `pages` are page files (`index.html`).
 */
export interface SharedSection {
  /** `site-header`: the chip reads `<site-header>`. */
  name: string;
  /** The partial's file, relative to the project (`components/site-header.html`). */
  file: string;
  /** The page files that include it, in the project's page order. */
  pages: readonly string[];
  /** C07's count: "2 pages", or "5 uses" when a page uses it more than once. */
  label: string;
}

export interface DocData {
  /** Every frame, in flow order (the order the Screens panel lists them). */
  frames: readonly Frame[];
  arrows: readonly Arrow[];
  /** Canvas notes (E05 FR-16): stickies in the shared doc, never in the code; an anchored one moves with its frame. */
  notes: readonly CanvasNote[];
  /** Flows (E05 FR-14): named paths through screens, from `inspa/canvas.json`; the Screens panel lists them first. */
  flows: readonly Flow[];
  /** An HTML/CSS project's shared sections (Screens › Shared sections, C07); none (or unset) for any other project. */
  sections?: readonly SharedSection[];
  /** False until the host has read the document once: the canvas fits the frames when they first arrive. */
  loaded: boolean;
  /** "Pin this state" (FR-10): asking the app what is open in a frame, then for a name. Null when no dialog is open. */
  pin: null | { frameId: string; status: "capturing" | "ready" | "failed"; name: string; reason?: string };
  /** Pages of the app with no frame yet ("Add N more"), and routes with parameters that need an example URL. */
  pages: {
    missing: readonly string[];
    needExample: readonly string[] /** Bumped when the first run lays the frames out: the camera fits them again unless the person moved it. */;
    fit?: number;
    /** SR-4: the layout files the app's routes share (`GET /api/routes` `layouts`), the shell until frames report theirs. */
    layouts?: readonly string[];
    /**
     * SH-6 (#1543): the first open of an app with no routes inspa can open (no saved layout, no pages from `GET
     * /api/routes`). The canvas shows the app's one screen with the no-routes card over it until the card is closed.
     */
    noRoutes?: boolean;
  };
}

export interface DocState extends DocData {
  /** The host's feed: what the document now says. Fields left out keep their value; the same values change nothing. */
  mirror: (next: Partial<DocData>) => void;
}

export const DOC_EMPTY: DocData = { frames: [], arrows: [], notes: [], flows: [], loaded: false, pin: null, pages: { missing: [], needExample: [] } };

export type DocStore = StoreApi<DocState>;

export function createDocStore(init: Partial<DocData> = {}): DocStore {
  return createStore<DocState>((set) => ({
    ...DOC_EMPTY,
    ...init,
    mirror: (next) =>
      set((s) => {
        const changed: Partial<DocData> = {};
        for (const key of Object.keys(next) as Array<keyof DocData>) {
          const value = next[key];
          if (value === undefined || same(value, s[key])) continue;
          (changed as Record<string, unknown>)[key] = value;
        }
        return Object.keys(changed).length ? changed : s;
      }),
  }));
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---- Canvas geometry (canvas px) ----

/** The camera: a point at canvas (cx, cy) is drawn at screen (cx * zoom + x, cy * zoom + y). */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The camera's range (master doc › E03, SH-2): 4% to 400%, camera.ts's. */
export const MIN_ZOOM = CAMERA_MIN_ZOOM;
export const MAX_ZOOM = CAMERA_MAX_ZOOM;
/** Fit never zooms in past 100%: a small project opens at its real size. */
export const FIT_MAX_ZOOM = 1;
/**
 * The room above a frame its header takes, in canvas px at 100%. The header keeps its size on screen (it is scaled by
 * 1 / zoom, down to MIN_CHROME_ZOOM), so fit and the arrows leave it this much room.
 */
export const HEADER_ROOM = 32;
/** Below this zoom the frame headers shrink with the canvas, where they would be bigger than the frames they name. */
export const MIN_CHROME_ZOOM = 0.25;

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** How much a header (and any chrome drawn on the canvas) is scaled to keep its size on screen at `zoom`. */
export const chromeScale = (zoom: number) => 1 / Math.max(zoom, MIN_CHROME_ZOOM);

/** The camera after zooming by `factor` about the screen point (px, py): the point under it stays put. */
export function zoomAt(cam: Camera, factor: number, px: number, py: number): Camera {
  const zoom = clampZoom(cam.zoom * factor);
  const k = zoom / cam.zoom;
  return { zoom, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
}

/** The box round every frame and its header, or null when there are none. */
export function frameBounds(frames: readonly Box[]): Box | null {
  if (!frames.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const f of frames) {
    x0 = Math.min(x0, f.x);
    y0 = Math.min(y0, f.y - HEADER_ROOM);
    x1 = Math.max(x1, f.x + f.w);
    y1 = Math.max(y1, f.y + f.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The window's edges the islands keep: the canvas fits its frames inside what is left. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Under the top islands, clear of the command bar, with a margin at the sides. */
export const FIT_INSETS: Insets = { top: 72, right: 48, bottom: 88, left: 48 };

/** The camera that shows every frame (and its header) in a `vw` × `vh` window, centred, at most at 100%. */
export function fitCamera(frames: readonly Box[], vw: number, vh: number, insets: Insets = FIT_INSETS): Camera {
  const b = frameBounds(frames);
  if (!b) return { x: vw / 2, y: vh / 2, zoom: 1 };
  const aw = Math.max(1, vw - insets.left - insets.right);
  const ah = Math.max(1, vh - insets.top - insets.bottom);
  const zoom = clampZoom(Math.min(FIT_MAX_ZOOM, aw / Math.max(1, b.w), ah / Math.max(1, b.h)));
  return {
    zoom,
    x: insets.left + (aw - b.w * zoom) / 2 - b.x * zoom,
    y: insets.top + (ah - b.h * zoom) / 2 - b.y * zoom,
  };
}

/**
 * Where a flow arrow runs, in canvas px: from (x, y), `length` long, at `angle` radians (0 points right), as laid out
 * at 100%. An end at a frame's header gives it HEADER_ROOM there, but the header grows in canvas px as the camera
 * zooms out (it is scaled by chromeScale): `trimStart` / `trimEnd` are how far that end moves in along the arrow per
 * unit of chromeScale above 1, so the arrow stops above the header at any zoom. The canvas applies them in CSS
 * (`--ed-chrome`), never through React; arrowEnds is the same sum.
 */
export interface ArrowPath {
  x: number;
  y: number;
  length: number;
  angle: number;
  trimStart: number;
  trimEnd: number;
}

/** Where an arrow's ends are drawn with the headers scaled by `chrome` (chromeScale of the zoom), in canvas px. */
export function arrowEnds(p: ArrowPath, chrome: number) {
  const k = Math.max(0, chrome - 1);
  const cos = Math.cos(p.angle);
  const sin = Math.sin(p.angle);
  const s = Math.min(p.length, p.trimStart * k);
  const e = Math.max(s, p.length - p.trimEnd * k);
  return { x0: p.x + cos * s, y0: p.y + sin * s, x1: p.x + cos * e, y1: p.y + sin * e };
}

/** The gap between a frame's edge and the arrow's ends, in canvas px. */
export const ARROW_GAP = 6;
/** An arrow shorter than this is not drawn (the frames touch or overlap). */
export const MIN_ARROW = 12;

/**
 * The arrow from frame `a` to frame `b`. Along the axis the frames are further apart on: side by side, it runs from
 * one frame's side to the facing side of the other, at the height of their overlap (or from centre to centre when
 * they don't overlap); one above the other, from the bottom of the upper one to the top of the lower one's header,
 * or back up. Null when the frames are too close for an arrow.
 */
export function arrowBetween(a: Box, b: Box): ArrowPath | null {
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  const dx = bcx - acx;
  const dy = bcy - acy;
  let x0: number, y0: number, x1: number, y1: number;
  // Which end sits above a frame's header (only one above the other).
  let headAtStart = false;
  let headAtEnd = false;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const top = Math.max(a.y, b.y);
    const bottom = Math.min(a.y + a.h, b.y + b.h);
    const overlap = bottom > top ? (top + bottom) / 2 : null;
    y0 = overlap ?? acy;
    y1 = overlap ?? bcy;
    if (dx >= 0) {
      x0 = a.x + a.w + ARROW_GAP;
      x1 = b.x - ARROW_GAP;
    } else {
      x0 = a.x - ARROW_GAP;
      x1 = b.x + b.w + ARROW_GAP;
    }
  } else {
    const left = Math.max(a.x, b.x);
    const right = Math.min(a.x + a.w, b.x + b.w);
    const overlap = right > left ? (left + right) / 2 : null;
    x0 = overlap ?? acx;
    x1 = overlap ?? bcx;
    if (dy >= 0) {
      y0 = a.y + a.h + ARROW_GAP;
      y1 = b.y - HEADER_ROOM - ARROW_GAP;
      headAtEnd = true;
    } else {
      y0 = a.y - HEADER_ROOM - ARROW_GAP;
      y1 = b.y + b.h + ARROW_GAP;
      headAtStart = true;
    }
  }
  const length = Math.hypot(x1 - x0, y1 - y0);
  // Pointing back past where it starts means the frames overlap on that axis.
  const forward = Math.abs(dx) >= Math.abs(dy) ? Math.sign(x1 - x0) === Math.sign(dx || 1) : Math.sign(y1 - y0) === Math.sign(dy || 1);
  if (!forward || length < MIN_ARROW) return null;
  const angle = Math.atan2(y1 - y0, x1 - x0);
  // Along the arrow, the length that moves an end HEADER_ROOM up or down (more than HEADER_ROOM on a slant).
  const trim = HEADER_ROOM / Math.max(0.1, Math.abs(Math.sin(angle)));
  return { x: x0, y: y0, length, angle, trimStart: headAtStart ? trim : 0, trimEnd: headAtEnd ? trim : 0 };
}
