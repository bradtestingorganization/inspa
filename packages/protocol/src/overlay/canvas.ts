/** Overlay protocol: canvas tools: measure, grid, notes, insert, eyedropper, present, file drop. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** One distance of a measurement (#280). */
export const MeasureLineSchema = z.object({
  /** The side of the selected element (or, for token hover, of the hovered one) the distance is on. */
  side: z.enum(["top", "right", "bottom", "left"]),
  /** CSS px, rounded to 2 decimals. */
  px: z.number(),
  /** The spacing token (`--space-3`) the distance equals, if any. */
  token: z.string().optional(),
  /** True when the distance equals no spacing token. */
  offScale: z.boolean(),
  /** For an off-scale distance: the nearest spacing token. */
  nearest: z.string().optional(),
});
export type MeasureLine = z.infer<typeof MeasureLineSchema>;

/**
 * App → UI (#280): what the overlay is measuring, or `measure: null` when it
 * stopped (Alt released, pointer left). `distance`: from the selection to the
 * hovered element. `spacing`: token hover over an element's padding side or gap.
 */
export const MeasureMessageSchema = z.object({
  type: z.literal("inspa:measure"),
  version: VersionSchema,
  measure: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("distance"), from: z.string(), to: z.string(), lines: z.array(MeasureLineSchema) }),
      z.object({ kind: z.literal("spacing"), src: z.string(), region: z.enum(["padding", "gap"]), line: MeasureLineSchema }),
    ])
    .nullable(),
});
export type MeasureMessage = z.infer<typeof MeasureMessageSchema>;

/** UI → app (#280): show or hide the layout grid / baseline overlay. */
export const GridMessageSchema = z.object({
  type: z.literal("inspa:grid"),
  version: VersionSchema,
  on: z.boolean(),
});
export type GridMessage = z.infer<typeof GridMessageSchema>;

/** One note marker (#299). */
export const NoteMarkerSchema = z.object({
  id: z.string(),
  /** The number on the marker. */
  n: z.number(),
  /** The element's `data-inspa-src` (`file:line:col`, or `file:line` = any column). */
  src: z.string(),
});
export type NoteMarker = z.infer<typeof NoteMarkerSchema>;

/** UI → app (#299): draw these note markers (replaces the previous set; `[]` removes them). */
export const NoteMarkersMessageSchema = z.object({
  type: z.literal("inspa:note-markers"),
  version: VersionSchema,
  notes: z.array(NoteMarkerSchema),
});
export type NoteMarkersMessage = z.infer<typeof NoteMarkersMessageSchema>;

/**
 * UI → app (Ink v8): the elements locked from the agent, by `data-inspa-src` (`file:line` matches any column). The
 * overlay draws a dashed outline with a "Locked" tag on each, kept through scroll, resize and hot reloads;
 * `locks: []` removes them.
 */
export const LockMarkersMessageSchema = z.object({
  type: z.literal("inspa:lock-markers"),
  version: VersionSchema,
  locks: z.array(z.string()),
});
export type LockMarkersMessage = z.infer<typeof LockMarkersMessageSchema>;

/** One component proposal's origin (Ink's Scratch rule): the element it was made from and the proposal's name. */
export const ProposedMarkerSchema = z.object({
  /** The element's `data-inspa-src`, or its `data-inspa-usage` for a component instance (`file:line` matches any column). */
  src: z.string(),
  name: z.string(),
});
export type ProposedMarker = z.infer<typeof ProposedMarkerSchema>;

/**
 * UI → app: the elements component proposals were made from. The overlay draws a dashed outline in the component
 * colour with a "proposed <Name>" tag on each, kept through scroll, resize and hot reloads; `proposals: []` removes them.
 */
export const ProposedMarkersMessageSchema = z.object({
  type: z.literal("inspa:proposed-markers"),
  version: VersionSchema,
  proposals: z.array(ProposedMarkerSchema),
});
export type ProposedMarkersMessage = z.infer<typeof ProposedMarkersMessageSchema>;

/**
 * Insert from the Library (#339). UI → app: `inspa:insert-begin` puts the overlay in insert
 * mode (whatever the overlay mode): hovering shows where `label` (e.g. `<Button>`) would go, a
 * line before/after the element or a dashed box for inside, and the app's own clicks are
 * blocked. A click answers `inspa:insert-drop` and ends insert mode; Esc answers
 * `inspa:insert-cancel`. The UI ends it with `inspa:insert-cancel` too.
 */
export const InsertBeginMessageSchema = z.object({
  type: z.literal("inspa:insert-begin"),
  version: VersionSchema,
  label: z.string(),
});
export type InsertBeginMessage = z.infer<typeof InsertBeginMessageSchema>;

/** UI → app (#382): turn the eyedropper's pick mode on or off. */
export const EyedropperMessageSchema = z.object({
  type: z.literal("inspa:eyedropper"),
  version: VersionSchema,
  on: z.boolean(),
});
export type EyedropperMessage = z.infer<typeof EyedropperMessageSchema>;

/**
 * UI → app (#331): Present mode. `on: true` turns every Inspa tool off for good in this frame:
 * no overlay elements in the page (they are removed), no hover outlines, selection, text editing
 * or design drags, and edit messages are ignored; the app gets every click and key. Only
 * Esc, ←/→ and `n` (outside the app's own fields, without modifiers) go to the UI, as
 * `inspa:key`. A frame loaded with `?__inspa_present=1` (`PRESENT_QUERY`) starts this way.
 */
export const PresentMessageSchema = z.object({
  type: z.literal("inspa:present"),
  version: VersionSchema,
  on: z.boolean(),
});
export type PresentMessage = z.infer<typeof PresentMessageSchema>;

/** An element's computed colours, as the eyedropper samples them (#382). */
export const ColorSampleSchema = z.object({
  src: z.string(),
  component: z.string(),
  usage: z.string().optional(),
  tag: z.string(),
  /** `<StatusPill> src/components/StatusPill.tsx:16`. */
  label: z.string(),
  /** Computed `color`. */
  text: z.string(),
  /** Computed `background-color` (`rgba(0, 0, 0, 0)` when transparent). */
  background: z.string(),
  /** Computed top border colour, or "" when the element has no visible border. */
  border: z.string(),
});
export type ColorSample = z.infer<typeof ColorSampleSchema>;

/**
 * App → UI (#382): what the eyedropper is over (`hover`, `sample: null` off any
 * stamped element), what was clicked (`pick`, which ends pick mode), or Esc
 * (`cancel`, which ends it too).
 */
export const EyedropperSampleMessageSchema = z.object({
  type: z.literal("inspa:eyedropper-sample"),
  version: VersionSchema,
  event: z.enum(["hover", "pick", "cancel"]),
  sample: ColorSampleSchema.nullable(),
});
export type EyedropperSampleMessage = z.infer<typeof EyedropperSampleMessageSchema>;

/** Insert mode ended without a drop (either direction). */
export const InsertCancelMessageSchema = z.object({
  type: z.literal("inspa:insert-cancel"),
  version: VersionSchema,
});
export type InsertCancelMessage = z.infer<typeof InsertCancelMessageSchema>;

export const InsertWhereSchema = z.enum(["before", "after", "inside"]);
export type InsertWhere = z.infer<typeof InsertWhereSchema>;

/** The element a drop landed on. */
export const InsertDropTargetSchema = z.object({
  src: z.string(),
  /** The component instance's call site, when the element is (the root of) one. */
  usage: z.string().optional(),
  component: z.string(),
  tag: z.string(),
  /** Where to insert in the source: `usage` when known, else `src`. */
  site: z.string(),
});
export type InsertDropTarget = z.infer<typeof InsertDropTargetSchema>;

/** App → UI: the designer clicked where the component goes. */
export const InsertDropMessageSchema = z.object({
  type: z.literal("inspa:insert-drop"),
  version: VersionSchema,
  target: InsertDropTargetSchema,
  where: InsertWhereSchema,
});
export type InsertDropMessage = z.infer<typeof InsertDropMessageSchema>;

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
export const FileDragMessageSchema = z.object({
  type: z.literal("inspa:file-drag"),
  version: VersionSchema,
});
export type FileDragMessage = z.infer<typeof FileDragMessageSchema>;

/** A `File` (it survives postMessage's structured clone). Checked only where the runtime has `File`. */
const FileSchema = z.custom<File>((v) => typeof File !== "undefined" && v instanceof File, { message: "Expected a File" });

export const FileDropMessageSchema = z.object({
  type: z.literal("inspa:file-drop"),
  version: VersionSchema,
  /** The first dropped file (File survives postMessage's structured clone). */
  file: FileSchema,
});
export type FileDropMessage = z.infer<typeof FileDropMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const CanvasToUiMessageSchema = z.discriminatedUnion("type", [
  MeasureMessageSchema,
  InsertDropMessageSchema,
  InsertCancelMessageSchema,
  FileDragMessageSchema,
  FileDropMessageSchema,
  EyedropperSampleMessageSchema,
]);
export type CanvasToUiMessage = z.infer<typeof CanvasToUiMessageSchema>;
export const CanvasToOverlayMessageSchema = z.discriminatedUnion("type", [
  GridMessageSchema,
  NoteMarkersMessageSchema,
  LockMarkersMessageSchema,
  ProposedMarkersMessageSchema,
  InsertBeginMessageSchema,
  InsertCancelMessageSchema,
  EyedropperMessageSchema,
  PresentMessageSchema,
]);
export type CanvasToOverlayMessage = z.infer<typeof CanvasToOverlayMessageSchema>;
