/**
 * Commands: blank-canvas drafts (cli `prototypes.ts` `createBlankDraftApi` over core `draft-blank.ts`, #227). The
 * editor makes an empty draft and sends it placements; core writes the draft's `A.tsx` from them, so a blank draft is
 * a screen draft like any other (`GET /api/prototypes` lists it, the Vite plugin serves it at its hidden route).
 *
 * - `POST /api/drafts/blank` makes an empty draft (`blank`, `blank-2`, ... when no name is given).
 * - `PUT /api/drafts/:name/arrangement` stores placements and rewrites the draft's code from them. The body is
 *   `{ placements }` (core `DraftPlacement`) or the editor's layout `{ draft, items }` (`draftLayout` in
 *   packages/ui/src/blankDraftModel.ts); the route maps both in one place (`parseBlankPlacements`).
 * - `GET /api/drafts/:name/arrangement` answers the stored placements.
 * - `GET /api/drafts/file` answers the canvas's file depth: `{ repoLinked }`, whether the canvas is linked to a repo
 *   (cli `projectRepoLinked`, #722). The editor's depth follows it; nobody picks it.
 *
 * Each write is one session step (`step` is its number when a session made it). Refusals are
 * {@link ErrorReplySchema} with `ok: false` and a `reason`: 400 `invalid-request`, `invalid-name`,
 * `invalid-placement`, `unknown-component`, `too-many` or `unwritable`; 404 `not-found` (no blank draft of that
 * name); 409 `exists` or `busy`; 403 out of the designer scope; 405 `method`; 500 `blank-draft-failed`.
 *
 * What a schema can't know is refused by the route alone: a component that is not in the project's library.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { ExploreDraftIdSchema } from "../explore.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { DraftImportWarningSchema } from "./shapes.js";

/** Cli `MAX_BLANK_PLACEMENTS`. */
const MAX_BLANK_PLACEMENTS = 200;
/** Cli `MAX_PROPS` and `MAX_PROP_TEXT`. */
const MAX_PROPS = 50;
const MAX_PROP_TEXT = 2000;

const PropsSchema = z
  .record(z.string().regex(/^[A-Za-z_$][\w$-]{0,63}$/), z.union([z.string().max(MAX_PROP_TEXT), z.number().finite(), z.boolean()]))
  .refine((props) => Object.keys(props).length <= MAX_PROPS, { message: `at most ${MAX_PROPS} props` })
  .nullable()
  .optional();

const Finite = z.number().finite();
const Size = z.number().finite().min(0);

/** One component on the blank canvas, as core's `DraftPlacement` (`id` optional on the way in: the route gives `p<n>`). */
export const BlankPlacementSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  /** The component's export name, `StatCard`. */
  component: z.string().min(1),
  /** The file it comes from, a library component's (with or without its extension). */
  importPath: z.string().min(1),
  x: Finite,
  y: Finite,
  width: Size,
  height: Size,
  props: PropsSchema,
});

/** One item of the editor's layout (`draftLayout` in packages/ui/src/blankDraftModel.ts). */
export const BlankLayoutItemSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  component: z.string().min(1),
  import: z.string().min(1),
  x: Finite,
  y: Finite,
  w: Size,
  h: Size,
  props: PropsSchema,
});

/** A placement as the route stores and answers it (core `DraftPlacement`). */
const StoredPlacementSchema = z.object({
  id: z.string().min(1),
  component: z.string().min(1),
  importPath: z.string().min(1),
  x: Finite,
  y: Finite,
  width: Size,
  height: Size,
  props: z.record(z.string(), z.unknown()).optional(),
});

/** Core `DraftLayoutNode`: rows, columns and grids of the placements, every gap a spacing token or none. */
type LayoutNode =
  | {
      kind: "flex";
      direction: "row" | "column";
      gap: string | null;
      padding?: string;
      align: "start" | "center" | "end";
      justify: "start";
      children: LayoutNode[];
    }
  | { kind: "grid"; columns: number; gap: string | null; padding?: string; children: LayoutNode[] }
  | { kind: "item"; placement: z.infer<typeof StoredPlacementSchema> };

const LayoutNodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("flex"),
      direction: z.enum(["row", "column"]),
      gap: z.string().nullable(),
      padding: z.string().optional(),
      align: z.enum(["start", "center", "end"]),
      justify: z.literal("start"),
      children: z.array(LayoutNodeSchema),
    }),
    z.object({
      kind: z.literal("grid"),
      columns: z.number().int().positive(),
      gap: z.string().nullable(),
      padding: z.string().optional(),
      children: z.array(LayoutNodeSchema),
    }),
    z.object({ kind: z.literal("item"), placement: StoredPlacementSchema }),
  ]),
);

/** A space that had no spacing token to snap to (core `DraftOffToken`). */
const OffTokenSchema = z.object({ path: z.array(z.number().int().min(0)), property: z.enum(["gap", "padding"]), px: z.number().finite() });

/** The draft's take, root-relative: `inspa/drafts/<name>/A.tsx`. */
const DraftFileSchema = z.string().regex(/^inspa\/drafts\/[a-z0-9-]+\/A\.tsx$/);

export const newBlankDraftCommand = defineCommand({
  name: "edit.newBlankDraft",
  group: "edit",
  method: "POST",
  path: "/api/drafts/blank",
  summary: "Make an empty blank-canvas draft (named `blank`, `blank-2`, ... when no name is given), as one session step.",
  /** An empty body is `{}`. */
  request: z.object({ name: ExploreDraftIdSchema.or(z.literal("")).nullable().optional() }),
  response: z.object({
    ok: z.literal(true),
    name: ExploreDraftIdSchema,
    /** The draft's hidden harness route (cli `prototypeHref`). */
    href: z.string().min(1),
    file: DraftFileSchema,
    files: z.array(z.string()),
    step: z.number().int().min(0).optional(),
  }),
});

export const blankArrangementCommand = defineCommand({
  name: "edit.blankArrangement",
  group: "edit",
  method: "GET",
  path: "/api/drafts/:name/arrangement",
  summary: "The placements stored for a blank draft.",
  request: NoRequestSchema,
  response: z.object({ name: ExploreDraftIdSchema, placements: z.array(StoredPlacementSchema).max(MAX_BLANK_PLACEMENTS) }),
});

export const arrangeBlankDraftCommand = defineCommand({
  name: "edit.arrangeBlankDraft",
  group: "edit",
  method: "PUT",
  path: "/api/drafts/:name/arrangement",
  summary: "Store a blank draft's placements and rewrite its code from them (on-system layout), as one session step.",
  request: z.union([
    z.object({ placements: z.array(BlankPlacementSchema).max(MAX_BLANK_PLACEMENTS) }),
    z.object({ draft: z.string().optional(), items: z.array(BlankLayoutItemSchema).max(MAX_BLANK_PLACEMENTS) }),
  ]),
  response: z.object({
    ok: z.literal(true),
    name: ExploreDraftIdSchema,
    file: DraftFileSchema,
    files: z.array(z.string()),
    layout: z.object({ root: LayoutNodeSchema, offToken: z.array(OffTokenSchema) }),
    offToken: z.array(OffTokenSchema),
    draftImports: DraftImportWarningSchema.optional(),
    step: z.number().int().min(0).optional(),
  }),
});

export const draftFileDepthCommand = defineCommand({
  name: "edit.draftFileDepth",
  group: "edit",
  method: "GET",
  path: "/api/drafts/file",
  summary: "Whether the canvas is linked to a repo (a repo file) or not (a draft): the fact the editor's depth follows.",
  request: NoRequestSchema,
  response: z.object({ repoLinked: z.boolean() }),
});

/** The blank-canvas draft commands, for `COMMANDS`. */
export const blankDraftsCommands = [newBlankDraftCommand, blankArrangementCommand, arrangeBlankDraftCommand, draftFileDepthCommand];
