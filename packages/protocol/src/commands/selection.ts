/**
 * Commands: the element the designer has selected in Inspa (`/api/selection`, cli `selection-api.ts`),
 * extracted from the removed `presence.ts` so selection continues to work for MCP `get_selection`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */
import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** A `data-inspa-src` value (`src/App.tsx:12:5`, or `file:line`), maybe with its selection token (`#<rev>.<mark>`). */
const SelectionLocationSchema = z
  .string()
  .refine((v) => /^.+:\d+(?::\d+)?$/.test(v.trim().replace(/#[0-9a-f]{16}\.[0-9a-f]{16}$/, "")), "a data-inspa-src value like src/App.tsx:12:5");

/** An optional name or route of the selection: blank or null is the same as left out; at most 2048 characters. */
const SelectionTextSchema = z.string().max(2048).nullable().optional();

/** The page's `revs`: file → `hashSource` of the text its stamps are true of. */
const SelectionRevsSchema = z
  .record(z.string().max(2048), z.string().regex(/^[0-9a-f]{16}$/))
  .refine((revs) => Object.keys(revs).length <= 102, "at most 102 files");

/** The selection as the server keeps it (cli `SharedSelection`): each location without its token. */
const SharedSelectionShape = {
  /** `data-inspa-src`: `file:line[:column]`. */
  src: z.string().min(1),
  component: z.string().optional(),
  /** The call site of a composite, if any. */
  usage: z.string().optional(),
  /** The other `src`s of a multi-selection (oldest first, at most 50), empty for a single one. */
  also: z.array(z.string()),
  /** The app page the element is on. */
  page: z.string().optional(),
  /** When the UI shared it (ISO). */
  updatedAt: z.iso.datetime(),
};

/** Why GET has no selection although one was shared (the edit routes' `stale-source` refusal, #1422). */
const StaleSelectionSchema = z.object({
  reason: z.literal("stale-source"),
  /** core `StaleWhy`: `rev`, `mark` and `changed` mean the preview is behind the file. */
  why: z.enum(["location", "outside", "no-token", "rev", "mark", "changed"]),
  /** The location that no longer names the selected element. */
  at: z.string(),
  file: z.string().optional(),
  error: z.string(),
});

export const getSelectionCommand = defineCommand({
  name: "presence.selection",
  group: "presence",
  method: "GET",
  path: "/api/selection",
  summary:
    "The element the designer has selected in Inspa (null when none), with each location's selection token for its file as it is; `selection: null` and `stale` once a location no longer names that element.",
  request: NoRequestSchema,
  response: z
    .object({
      selection: z
        .object({
          ...SharedSelectionShape,
          /** Location → its selection token for the file as it is now (with a project root only). */
          tokens: z.record(z.string(), z.string()).optional(),
        })
        .nullable(),
      stale: StaleSelectionSchema.optional(),
    })
    .refine((r) => !r.stale || r.selection === null, "a stale selection is answered as null"),
});

export const putSelectionCommand = defineCommand({
  name: "presence.select",
  group: "presence",
  method: "PUT",
  path: "/api/selection",
  summary:
    "Share the selected element (null clears it): its location, component, call site, the rest of a multi-selection, the page, and `revs`, the text of each file the page's stamps are true of.",
  request: z
    .object({
      src: SelectionLocationSchema,
      component: SelectionTextSchema,
      usage: SelectionTextSchema,
      /** More than 50 are cut to the first 50. */
      also: z.array(SelectionLocationSchema).nullable().optional(),
      page: SelectionTextSchema,
      revs: SelectionRevsSchema.nullable().optional(),
    })
    .nullable(),
  response: z.object({ ok: z.literal(true), selection: z.object(SharedSelectionShape).nullable() }),
});

export const selectionCommands = [getSelectionCommand, putSelectionCommand] as const;
