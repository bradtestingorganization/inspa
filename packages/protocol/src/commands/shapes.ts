/**
 * Shapes several command areas share: a file's diff, an off-system finding, the selected element, the page a write
 * was made on, and a PNG answer. Kept apart from `command.ts` (the framework) so each area file imports only shapes.
 * The design session and its steps are the session area's (`session.ts`: `SessionSnapshotSchema`,
 * `AddedStepSchema`); an area whose write adds a step imports them from there.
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
export const PageRouteSchema = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])/);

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
  return z
    .string()
    .regex(/^\d+$/)
    .refine((s) => Number(s) >= min && Number(s) <= max, `a whole number from ${min} to ${max}`);
}

/**
 * A draft that crosses the import boundary (#392, cli `DraftImportWarning`): the draft imports something the app
 * couldn't (`draft-imports-outside`), or an app file imports the draft (`app-imports-draft`). A clean draft's reply
 * has no `draftImports`. `findings` are core `checkDraftImports` for that draft only; `lines` is one Pro line per
 * finding (`file:line specifier (rule: why)`); `sentence` is Simple's one plain sentence, with no path or file name.
 */
export const DraftImportWarningSchema = z.object({
  findings: z.array(
    z.object({
      /** The importing file, root-relative, POSIX. */
      file: z.string(),
      /** 1-based line of the import specifier. */
      line: z.number().int().positive(),
      /** The specifier as written. */
      specifier: z.string(),
      rule: z.enum(["app-imports-draft", "draft-imports-outside"]),
    }),
  ),
  lines: z.array(z.string()),
  sentence: z.string(),
});

// ── open runs (#1133), moved from agent-edit.ts for the variants commands (#1308) ──

/** At most this many routes an open run names as on the canvas (agents `MAX_LISTED_SCREENS`). */
const MAX_OPEN_VISIBLE = 40;

/**
 * What a prompt is about (#1133). `open`: nothing is selected, and the agent finds what to change. It is told the
 * project's screens (the daemon finds them by route discovery), `visible`: the routes of the screens on the canvas, and
 * `focus`: the one in focus. It states its plan first (the `plan` event) and edits only the files the plan names.
 * An edit with a selection and no `target` is about the selected elements, as before.
 */
export const EditTargetSchema = z.object({
  kind: z.literal("open"),
  visible: z.array(PageRouteSchema).max(MAX_OPEN_VISIBLE).optional(),
  focus: PageRouteSchema.optional(),
});

/** One line of an open run's plan (agents `OpenPlanItem`): a file it will change, and for which screen (`*`: every one). */
export const OpenPlanItemSchema = z.object({
  file: z.string().min(1),
  screen: z.string().optional(),
  why: z.string().optional(),
});
