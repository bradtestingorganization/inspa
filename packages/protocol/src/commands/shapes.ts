/**
 * Shapes several command areas share: a file's diff, an off-system finding, the selected element, the page a write
 * was made on, and a PNG answer. Kept apart from `command.ts` (the framework) so each area file imports only shapes.
 */

import { z } from "zod";

/** One changed file of an edit (core `FileDiff`). */
export const FileDiffSchema = z.object({
  /** Root-relative, forward slashes. */
  file: z.string(),
  status: z.enum(["added", "modified", "deleted"]),
  /** Unified diff hunks from the first `@@` line; empty for a binary or too-large file. */
  diff: z.string(),
  added: z.number(),
  removed: z.number(),
  /** First changed line of the new file (1-based). */
  line: z.number().optional(),
  binary: z.boolean().optional(),
  /** Too large to diff, or cut at 64 KB. */
  truncated: z.boolean().optional(),
});
export type FileDiff = z.infer<typeof FileDiffSchema>;

/** A hard-coded value an edit added where the design system has a token (core `Finding`). */
export const DesignFindingSchema = z.object({
  file: z.string(),
  /** 1-based, in the file after the edit. */
  line: z.number(),
  kind: z.enum(["color", "spacing", "font-size", "radius", "rebuilt-component", "client-boundary"]),
  /** The value as written: `#3a5bff`, `12px`. */
  value: z.string(),
  /** The nearest token, when there is one. */
  suggestion: z.string().optional(),
  /** Plain words, for kinds whose value alone doesn't say what's wrong. */
  message: z.string().optional(),
});
export type DesignFinding = z.infer<typeof DesignFindingSchema>;

/** A source location as the Vite plugin stamps it: `file:line:col`, maybe with its selection token (`#<rev>.<mark>`). */
export const SourceLocationSchema = z.string().trim().min(1);

/**
 * The page a write was made on (`/invoices`), kept on its session step. The routes drop a value that isn't a
 * same-origin path rather than refuse the request.
 */
export const PageRouteSchema = z.string().max(500).regex(/^\/(?![/\\])/);

/** A repo component as the Library names it: what an insert, swap or slot fill writes. */
export const LibraryComponentRefSchema = z.object({ name: z.string().min(1), file: z.string().min(1) });

/** The overlay's selection (core `Selection`): the element, and what the designer chose to edit when it's shared. */
const SelectedShape = {
  src: SourceLocationSchema,
  component: z.string().optional(),
  /** Where a composite element is used, when stamped. */
  usage: z.string().optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  /** A shared component: just this use (`src` is the call site) or the definition (every use). */
  scope: z.enum(["instance", "component"]).optional(),
  /** With `scope: "instance"`: where the component is defined. */
  definition: z.string().optional(),
  /** How many uses the UI counted (`GET /api/usages`). */
  uses: z.number().optional(),
};

export const ElementSelectionSchema = z.object({
  ...SelectedShape,
  /** The element has no source of its own and `src` is the usage that rendered it. */
  usageOf: z
    .object({
      component: z.string(),
      from: z.enum(["outside", "package", "unknown"]),
      definedIn: z.string().optional(),
      package: z.string().optional(),
    })
    .optional(),
  /** Computed styles, as the overlay read them. */
  styles: z.record(z.string(), z.string()).optional(),
  /** Multi-select: the other selected elements; the same request applies to each. */
  also: z.array(z.object(SelectedShape)).optional(),
  /** Select matching: how many elements the selection covers. */
  count: z.number().optional(),
});
export type ElementSelection = z.infer<typeof ElementSelectionSchema>;

/**
 * A ready-made agent context (core `EditContext`) in place of a `selection`: the server reads only its `target`
 * here; the rest is the context builder's own shape. Refused when the session reads locations at run time.
 */
export const ReadyContextSchema = z.looseObject({
  target: z.looseObject({ file: z.string().min(1), line: z.number().int().positive(), component: z.string().optional() }),
});

/**
 * The design session as a write that adds a step answers it (cli `publicSession`): its steps, oldest first, and
 * `cur`, the step the working tree is at. Each step's own fields are the session area's to describe.
 */
export const DesignSessionStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  cur: z.number(),
  steps: z.array(z.looseObject({ n: z.number(), kind: z.string(), at: z.string() })),
});

/** The step a pick or a kept preview added: its number, kind and what History shows for it. */
export const AddedStepSchema = z.object({
  n: z.number(),
  kind: z.string(),
  prompt: z.string().optional(),
  summary: z.string().optional(),
});

/** What a direct edit (no agent) answers besides its own fields. `step` is the session step it became, if any. */
export const DirectEditReplyShape = {
  ok: z.literal(true),
  /** The changed file, root-relative. */
  file: z.string(),
  /** Where the element starts after the edit: what to select. */
  src: z.string(),
  files: z.array(z.string()),
  diffs: z.array(FileDiffSchema),
  /** The step's line in History. */
  message: z.string(),
  step: z.number().optional(),
};

/** A 200 answer that is an `image/png` body, not JSON. */
export const PngImageSchema = z.instanceof(Uint8Array);

/** A whole number written in a query string, from `min` to `max`. */
export function intParam(min: number, max: number) {
  return z.string().regex(/^\d+$/).refine((s) => Number(s) >= min && Number(s) <= max, `a whole number from ${min} to ${max}`);
}
