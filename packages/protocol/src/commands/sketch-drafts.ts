/**
 * Commands: "make this" on sketch marks (cli `sketch-drafts-api.ts` over core `draft-sketch.ts`, #449). The designer
 * selects sketch marks and notes and asks for a lo-fi draft built from the project's own components. No agent runs:
 * the takes are core's deterministic layout, every gap a spacing token.
 *
 * - `GET /api/sketch-drafts/library` lists the components a draft may use (core `sketchLibrary`).
 * - `POST /api/sketch-drafts` answers the takes' code, the draft's files relative to its folder and its intent
 *   record, and keeps each take as one lo-fi explore draft (#656; the starter kit when the project has no library).
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false` and a `reason`: 400 `invalid-request` (a malformed body),
 * 422 `nothing-to-make` (the selection has no box), 405 for another
 * method, 500 `sketch-failed`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { ExploreDraftIdSchema, ExploreDraftRecordSchema, ExploreParentSchema } from "../explore.js";
import { defineCommand, NoRequestSchema } from "./command.js";

/** Cli `MAX_SKETCH_MARKS`, `MAX_STROKE_POINTS`, `MAX_NOTE_TEXT`; core `MAX_SKETCH_TAKES`. */
const MAX_SKETCH_MARKS = 200;
const MAX_STROKE_POINTS = 2000;
const MAX_NOTE_TEXT = 300;
const MAX_SKETCH_TAKES = 3;
/** Canvas coordinates beyond this are not a sketch (cli `MAX_COORD`). */
const MAX_COORD = 1_000_000;

const CoordSchema = z.number().finite().min(-MAX_COORD).max(MAX_COORD);
const SketchPointSchema = z.object({ x: CoordSchema, y: CoordSchema });

/** One selected sketch mark or note, in canvas px (core `SketchMark`). */
export const SketchDraftMarkSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("box"), x: CoordSchema, y: CoordSchema, w: CoordSchema.positive(), h: CoordSchema.positive() }),
  z.object({ kind: z.literal("arrow"), from: SketchPointSchema, to: SketchPointSchema }),
  z.object({ kind: z.literal("pen"), points: z.array(SketchPointSchema).max(MAX_STROKE_POINTS) }),
  z.object({ kind: z.literal("note"), at: SketchPointSchema, text: z.string().max(MAX_NOTE_TEXT) }),
  /** A drawn text (#1795): text in the draft where it was drawn; inside a box it labels the box. */
  z.object({ kind: z.literal("text"), x: CoordSchema, y: CoordSchema, w: CoordSchema.min(0), h: CoordSchema.min(0), text: z.string().max(MAX_NOTE_TEXT) }),
]);

/** A component a sketch draft may use (core `SketchLibraryComponent`). */
const SketchLibraryEntrySchema = z.object({
  name: z.string().min(1),
  /** Root-relative, POSIX: `src/components/Button.tsx`. */
  importPath: z.string().min(1),
  /** The prop a box's label goes into (`children`, `label`, `placeholder`); none: the label is kept as a note. */
  textProp: z.string().min(1).optional(),
});

/** A draft's intent record as core makes it (core `IntentRecord`, status `sketch`). */
const SketchIntentSchema = z.object({
  draft: z.string(),
  status: z.string().optional(),
  by: z.string().optional(),
  references: z.array(z.string()),
  asked: z.string().optional(),
  takes: z.array(z.object({ letter: z.string().regex(/^[A-Z]$/), summary: z.string(), shot: z.string().optional(), note: z.string().optional() })),
  offSystem: z.array(z.object({ token: z.string(), value: z.string(), note: z.string().optional() })),
});

export const sketchDraftLibraryCommand = defineCommand({
  name: "canvas.sketchLibrary",
  group: "canvas",
  method: "GET",
  path: "/api/sketch-drafts/library",
  summary: 'The project\'s components a "make this" draft is built from, each with the prop its label goes into.',
  request: NoRequestSchema,
  response: z.object({ components: z.array(SketchLibraryEntrySchema) }),
});

export const sketchDraftCommand = defineCommand({
  name: "canvas.makeSketchDraft",
  group: "canvas",
  method: "POST",
  path: "/api/sketch-drafts",
  summary:
    '"Make this": lo-fi draft takes from selected sketch marks and notes, built from the project\'s components (1 take, or up to 3). Each take is kept as one explore draft.',
  request: z.object({
    marks: z.array(SketchDraftMarkSchema).min(1).max(MAX_SKETCH_MARKS),
    /** A draft folder name (core `isDraftName`); default `sketch`. */
    name: ExploreDraftIdSchema.optional(),
    takes: z.number().int().min(1).max(MAX_SKETCH_TAKES).optional(),
    /** The real screen the marks were drawn over (FR-19, #775): each take starts from its file. */
    parent: ExploreParentSchema.nullable().optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    name: z.string(),
    takes: z
      .array(
        z.object({
          letter: z.string().regex(/^[A-Z]$/),
          summary: z.string(),
          /** The component of each box, in the sketch's reading order. */
          components: z.array(z.string()),
          code: z.string(),
          cssFile: z.string().optional(),
          css: z.string().optional(),
        }),
      )
      .min(1)
      .max(MAX_SKETCH_TAKES),
    /** Draft-relative path → contents (`A.tsx`, `A.module.css`): what an explore draft keeps. */
    files: z.record(z.string(), z.string()),
    intent: SketchIntentSchema,
    /** What the intent keeps of the sketch (core `SketchSummary`). */
    sketch: z.object({
      boxes: z.number().int().min(1),
      flows: z.array(z.string()),
      notes: z.array(z.string()),
      strokes: z.number().int().min(0),
      /** Drawn texts outside a box, sticky notes, and how each mark was read (#1795). */
      texts: z.number().int().min(0).optional(),
      stickies: z.number().int().min(0).optional(),
      readings: z.array(z.string()).optional(),
    }),
    /**
     * What the takes are built from: the project's own components, the inspa starter kit (P0-12), or the real screen
     * the marks were drawn over (`screen`, FR-19: each take is that screen changed where the marks are).
     */
    library: z.enum(["repo", "starter", "screen"]),
    /** The explore drafts the takes were kept as, one per take; empty with no design open. */
    explore: z.array(ExploreDraftRecordSchema),
  }),
});

/** The "make this" commands, for `COMMANDS`. */
export const sketchDraftsCommands = [sketchDraftLibraryCommand, sketchDraftCommand];
