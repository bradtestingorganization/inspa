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
 * - `POST /api/drafts/make-page` is Make it real on a new screen (SR-6, #1142; core `makeDraftPage`): its page at
 *   `promotionTarget` and its route through SR-5's codemod (`project.addRoute`), both or neither, as one session step.
 *   Its own refusals are SR-5's: 400 `invalid` or `unnamed-param`; 409 `duplicate` or `taken` (the page file is
 *   already there); 422 `no-router` (a hand-rolled router: nothing is written), `unsupported`, `no-export` or
 *   `name-taken`. With `existing: true` it is Make it a page (#1462; SR-3's "no page of its own yet" card): the route
 *   is one the app declares already with no page of its own, and its declaration is pointed at the new page (core
 *   `repointRouteDeclaration`) instead of a route being added; it needs `route`, and also refuses 404 `not-found` (no
 *   such route) and 409 `has-page` (the route has a page of its own).
 *   In an HTML/CSS project (C07, #1452; core `makeHtmlPage`) the page is `<slug>.html` beside the
 *   others, made from them (stylesheets, shared sections), its route the file (`/pricing.html`); `menu: true` also
 *   links it from the shared menu, in the same step. It refuses only `invalid` and `taken`.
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
  .refine((props) => Object.keys(props).length <= MAX_PROPS, {
    message: `at most ${MAX_PROPS} props`,
  })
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
  | {
      kind: "grid";
      columns: number;
      gap: string | null;
      padding?: string;
      children: LayoutNode[];
    }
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
const OffTokenSchema = z.object({
  path: z.array(z.number().int().min(0)),
  property: z.enum(["gap", "padding"]),
  px: z.number().finite(),
});

/** The draft's take, root-relative: `inspa/drafts/<name>/A.tsx`. */
const DraftFileSchema = z.string().regex(/^inspa\/drafts\/[a-z0-9-]+\/A\.tsx$/);

export const newBlankDraftCommand = defineCommand({
  name: "edit.newBlankDraft",
  group: "edit",
  method: "POST",
  path: "/api/drafts/blank",
  summary: "Make an empty blank-canvas draft (named `blank`, `blank-2`, ... when no name is given), as one session step.",
  /** An empty body is `{}`. */
  request: z.object({
    name: ExploreDraftIdSchema.or(z.literal("")).nullable().optional(),
  }),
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
  response: z.object({
    name: ExploreDraftIdSchema,
    placements: z.array(StoredPlacementSchema).max(MAX_BLANK_PLACEMENTS),
  }),
});

export const arrangeBlankDraftCommand = defineCommand({
  name: "edit.arrangeBlankDraft",
  group: "edit",
  method: "PUT",
  path: "/api/drafts/:name/arrangement",
  summary: "Store a blank draft's placements and rewrite its code from them (on-system layout), as one session step.",
  request: z.union([
    z.object({
      placements: z.array(BlankPlacementSchema).max(MAX_BLANK_PLACEMENTS),
    }),
    z.object({
      draft: z.string().optional(),
      items: z.array(BlankLayoutItemSchema).max(MAX_BLANK_PLACEMENTS),
    }),
  ]),
  response: z.object({
    ok: z.literal(true),
    name: ExploreDraftIdSchema,
    file: DraftFileSchema,
    files: z.array(z.string()),
    layout: z.object({
      root: LayoutNodeSchema,
      offToken: z.array(OffTokenSchema),
    }),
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

export const makeDraftPageCommand = defineCommand({
  name: "edit.makeDraftPage",
  group: "edit",
  method: "POST",
  path: "/api/drafts/make-page",
  summary:
    "Make it real on a new screen (SR-6): write its page at the promotion target and add its route (SR-5's codemod), both or neither, as one session step; with `existing`, Make it a page points a declared route with no page of its own at it instead. Refuses a hand-rolled router (`no-router`) and writes nothing.",
  /** A name, a route, or both; the route is the name's (`Pricing` → `/pricing`) when left out. */
  request: z
    .object({
      /** The screen's name as the designer typed it: the page's title and component name (cut to 80 characters). */
      name: z.string().optional(),
      /** Its route, `/pricing`; static segments only. */
      route: z.string().optional(),
      /** A screen draft (`inspa/drafts/<draft>/A.tsx`) whose code becomes the page; a titled placeholder without one. */
      draft: ExploreDraftIdSchema.or(z.literal("")).optional(),
      /** Make it a page (#1462): the route is declared already with no page of its own; point it at the new page. */
      existing: z.boolean().optional(),
      /** An HTML/CSS project's "Add to the menu" (C07, #1452): also link the page from the menu its pages share, in the same step. */
      menu: z.boolean().optional(),
      /** A drawn top-level frame on this canvas (#1932): its scene, made real on the project's components and tokens, becomes the page. */
      frame: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/)
        .optional(),
    })
    .refine((o) => Boolean(o.name?.trim() || o.route?.trim()), { message: "name the screen, or give its route" })
    .refine((o) => !o.existing || Boolean(o.route?.trim()), { message: "Make it a page needs the route" }),
  response: z.object({
    ok: z.literal(true),
    route: z.string().min(1),
    /** The page file, root-relative (core `promotionTarget`, `src/pages/Pricing.tsx`). */
    file: z.string().min(1),
    /** The page's default export, which the router renders. */
    component: z.string().min(1),
    router: z.enum(["react-router", "file-routes", "links", "none"]),
    /** The router file the route was added to; unset for a file router, where the page file is the route. */
    routerFile: z.string().optional(),
    /** Root-relative files written: the page, and the router file when one changed. */
    files: z.array(z.string()),
    /** From a drawn frame: the values that stayed off the project's tokens (none means the page is all on-token). */
    offToken: z.array(z.object({ layer: z.string(), field: z.string(), value: z.string() })).optional(),
    message: z.string(),
    step: z.number().int().min(0).optional(),
  }),
});

/** The blank-canvas draft commands, for `COMMANDS`. */
export const blankDraftsCommands = [newBlankDraftCommand, blankArrangementCommand, arrangeBlankDraftCommand, draftFileDepthCommand, makeDraftPageCommand];
