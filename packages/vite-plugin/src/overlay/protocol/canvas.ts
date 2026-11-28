/** Inspa overlay protocol: canvas tools: measure, grid, notes, insert, eyedropper, present, file drop. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/** One distance of a measurement (#280). */
export interface MeasureLine {
  /** The side of the selected element (or, for token hover, of the hovered one) the distance is on. */
  side: "top" | "right" | "bottom" | "left";
  /** CSS px, rounded to 2 decimals. */
  px: number;
  /** The spacing token (`--space-3`) the distance equals, if any. */
  token?: string;
  /** True when the distance equals no spacing token. */
  offScale: boolean;
  /** For an off-scale distance: the nearest spacing token. */
  nearest?: string;
}

/**
 * App → UI (#280): what the overlay is measuring, or `measure: null` when it
 * stopped (Alt released, pointer left). `distance`: from the selection to the
 * hovered element. `spacing`: token hover over an element's padding side or gap.
 */
export interface MeasureMessage {
  type: "inspa:measure";
  version: typeof PROTOCOL_VERSION;
  measure:
    | { kind: "distance"; from: string; to: string; lines: MeasureLine[] }
    | { kind: "spacing"; src: string; region: "padding" | "gap"; line: MeasureLine }
    | null;
}

/** UI → app (#280): show or hide the layout grid / baseline overlay. */
export interface GridMessage {
  type: "inspa:grid";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/** One note marker (#299). */
export interface NoteMarker {
  id: string;
  /** The number on the marker. */
  n: number;
  /** The element's `data-inspa-src` (`file:line:col`, or `file:line` = any column). */
  src: string;
}

/** UI → app (#299): draw these note markers (replaces the previous set; `[]` removes them). */
export interface NoteMarkersMessage {
  type: "inspa:note-markers";
  version: typeof PROTOCOL_VERSION;
  notes: NoteMarker[];
}

/**
 * UI → app (Ink v8): the elements locked from the agent, by `data-inspa-src` (`file:line` matches any column). The
 * overlay draws a dashed outline with a "Locked" tag on each, kept through scroll, resize and hot reloads;
 * `locks: []` removes them.
 */
export interface LockMarkersMessage {
  type: "inspa:lock-markers";
  version: typeof PROTOCOL_VERSION;
  locks: string[];
}

/** One component proposal's origin (Ink's Scratch rule): the element it was made from and the proposal's name. */
export interface ProposedMarker {
  /** The element's `data-inspa-src`, or its `data-inspa-usage` for a component instance (`file:line` matches any column). */
  src: string;
  name: string;
}

/**
 * UI → app: the elements component proposals were made from. The overlay draws a dashed outline in the component
 * colour with a "proposed <Name>" tag on each, kept through scroll, resize and hot reloads; `proposals: []` removes them.
 */
export interface ProposedMarkersMessage {
  type: "inspa:proposed-markers";
  version: typeof PROTOCOL_VERSION;
  proposals: ProposedMarker[];
}

/**
 * Insert from the Library (#339). UI → app: `inspa:insert-begin` puts the overlay in insert
 * mode (whatever the overlay mode): hovering shows where `label` (e.g. `<Button>`) would go, a
 * line before/after the element or a dashed box for inside, and the app's own clicks are
 * blocked. A click answers `inspa:insert-drop` and ends insert mode; Esc answers
 * `inspa:insert-cancel`. The UI ends it with `inspa:insert-cancel` too.
 */
export interface InsertBeginMessage {
  type: "inspa:insert-begin";
  version: typeof PROTOCOL_VERSION;
  label: string;
}

/** UI → app (#382): turn the eyedropper's pick mode on or off. */
export interface EyedropperMessage {
  type: "inspa:eyedropper";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/**
 * UI → app (#331): Present mode. `on: true` turns every Inspa tool off for good in this frame:
 * no overlay elements in the page (they are removed), no hover outlines, selection, text editing
 * or design drags, and edit messages are ignored; the app gets every click and key. Only
 * Esc, ←/→ and `n` (outside the app's own fields, without modifiers) go to the UI, as
 * `inspa:key`. A frame loaded with `?__inspa_present=1` (`PRESENT_QUERY`) starts this way.
 */
export interface PresentMessage {
  type: "inspa:present";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/** The app URL query parameter that starts the overlay in Present mode (#331). */
export const PRESENT_QUERY = "__inspa_present";

/** The keys a presenting frame forwards to the UI (#331). */
export function presentForwardsKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target?: unknown }): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key === "Escape") return true;
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return false;
  return e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "n" || e.key === "N";
}

/** An element's computed colours, as the eyedropper samples them (#382). */
export interface ColorSample {
  src: string;
  component: string;
  usage?: string;
  tag: string;
  /** `<StatusPill> src/components/StatusPill.tsx:16`. */
  label: string;
  /** Computed `color`. */
  text: string;
  /** Computed `background-color` (`rgba(0, 0, 0, 0)` when transparent). */
  background: string;
  /** Computed top border colour, or "" when the element has no visible border. */
  border: string;
}

/**
 * App → UI (#382): what the eyedropper is over (`hover`, `sample: null` off any
 * stamped element), what was clicked (`pick`, which ends pick mode), or Esc
 * (`cancel`, which ends it too).
 */
export interface EyedropperSampleMessage {
  type: "inspa:eyedropper-sample";
  version: typeof PROTOCOL_VERSION;
  event: "hover" | "pick" | "cancel";
  sample: ColorSample | null;
}

/** Insert mode ended without a drop (either direction). */
export interface InsertCancelMessage {
  type: "inspa:insert-cancel";
  version: typeof PROTOCOL_VERSION;
}

export type InsertWhere = "before" | "after" | "inside";

/** The element a drop landed on. */
export interface InsertDropTarget {
  src: string;
  /** The component instance's call site, when the element is (the root of) one. */
  usage?: string;
  component: string;
  tag: string;
  /** Where to insert in the source: `usage` when known, else `src`. */
  site: string;
}

/** App → UI: the designer clicked where the component goes. */
export interface InsertDropMessage {
  type: "inspa:insert-drop";
  version: typeof PROTOCOL_VERSION;
  target: InsertDropTarget;
  where: InsertWhere;
}

/**
 * Asset drop (#314): a file drag that enters the browser window straight over
 * the canvas only reaches the app's document (the frame is cross-origin), so
 * the overlay tells the UI. On `dragenter` with files it posts
 * `inspa:file-drag` to the hello origin; the UI then shows its drop zone
 * above the frame, which takes the rest of the drag (the UI hides it on its
 * own dragleave / drop, so the overlay never says "off"). If the file is
 * dropped in the app before the zone is up, and the app didn't handle the drop
 * itself, the overlay cancels the browser's default (opening the file) and
 * posts `inspa:file-drop` with the first dropped file. Nothing is sent
 * before `inspa:hello`.
 */
export interface FileDragMessage {
  type: "inspa:file-drag";
  version: typeof PROTOCOL_VERSION;
}

export interface FileDropMessage {
  type: "inspa:file-drop";
  version: typeof PROTOCOL_VERSION;
  /** The first dropped file (File survives postMessage's structured clone). */
  file: File;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type CanvasToUiMessage = MeasureMessage | InsertDropMessage | InsertCancelMessage | FileDragMessage | FileDropMessage | EyedropperSampleMessage;
export type CanvasToOverlayMessage = GridMessage | NoteMarkersMessage | LockMarkersMessage | ProposedMarkersMessage | InsertBeginMessage | InsertCancelMessage | EyedropperMessage | PresentMessage;
