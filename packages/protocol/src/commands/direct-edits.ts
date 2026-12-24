/**
 * Commands: the direct edits on the canvas, the ones that need no agent (cli `edit-routes/insert-move.ts`,
 * `text-edit.ts`, `wrap.ts`, `prop-edit.ts` for the link, `undo.ts`). Insert from the Library, drag to reorder,
 * duplicate and delete, inline text, wrap in stack and unwrap, link to screen, and the plain undo.
 *
 * Each write rewrites the source in place and is one session step (one Undo); it answers {@link DirectEditReplyShape}
 * plus its own fields. They refuse with {@link ErrorReplySchema}: 400 `invalid-request`, 409 `busy`, 422 with the
 * edit's own `reason` (listed on each command), and change no file when they do. Create component, prop edits and
 * detach are the components area's (`components.ts`); the agent edit and the inspector's style edits are a later
 * part of #10.
 *
 * Deliberately stricter than the routes (as in `shapes.ts`): `route` must be a same-origin path here, where the routes
 * drop a bad one; `src` / `target` are refused when blank, where the routes trim them first.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { undoSessionCommand } from "./session.js";
import { DirectEditReplyShape, LibraryComponentRefSchema, PageRouteSchema, SourceLocationSchema } from "./shapes.js";

/** How many elements one multi-select edit takes (core `MAX_SELECTED`). */
const MAX_SELECTED = 20;

/** A value an inserted component's prop can be written with (core `InsertPropValue`). */
const InsertPropValueSchema = z.union([z.string(), z.boolean(), z.number().finite()]);

export const insertElementCommand = defineCommand({
  name: "edit.insert",
  group: "edit",
  method: "POST",
  path: "/api/insert",
  summary:
    "Insert a Library component (and its import) before, after or inside an element, as one `insert` step. 422 `list`, `inside`, `name-clash` (the agent can still do these), `void`, `not-found`, `invalid`.",
  request: z.object({
    /** The element it was dropped on: its call site when it is a component instance. */
    target: SourceLocationSchema,
    where: z.enum(["before", "after", "inside"]),
    /** `file` is the package's name for a part of a library that is no file of the project. */
    component: LibraryComponentRefSchema,
    props: z.record(z.string(), InsertPropValueSchema).nullable().optional(),
    children: z.string().optional(),
    /** The Library's id of it: its whole example goes in, with `props` on the part itself. */
    part: z.string().optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...DirectEditReplyShape,
    /** The JSX that was written. */
    jsx: z.string(),
    /** True when the component's import was added too. */
    imported: z.boolean(),
  }),
});

export const moveElementCommand = defineCommand({
  name: "edit.move",
  group: "edit",
  method: "POST",
  path: "/api/move",
  summary:
    "Drag to reorder: cut an element and paste it before or after a sibling in the same file, as one `move` step. 422 `list`, `expression`, `scope`, `mixed`, `cross-file` (handed to the agent), `nested`, `not-found`, `unchanged`, `invalid`.",
  request: z.object({
    /** The moved element's call site. */
    src: SourceLocationSchema,
    /** The sibling it now sits next to. */
    target: SourceLocationSchema,
    where: z.enum(["before", "after"]),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...DirectEditReplyShape,
    /** The element's call site before the move; `src` is where it starts now. */
    from: z.string(),
  }),
});

export const structureEditCommand = defineCommand({
  name: "edit.structure",
  group: "edit",
  method: "POST",
  path: "/api/structure",
  summary:
    "Duplicate or delete the selected elements, as one `duplicate` / `delete` step naming each. 422 `root`, `list`, `expression`, `nested`, `not-found`, `empty`, `too-many`.",
  request: z.object({
    op: z.enum(["duplicate", "delete"]),
    /** The selected elements' call sites; a multi-selection is one request. */
    srcs: z.array(SourceLocationSchema).min(1).max(MAX_SELECTED),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...DirectEditReplyShape,
    op: z.enum(["duplicate", "delete"]),
    /** For a duplicate: where the copies start. Empty for a delete. */
    srcs: z.array(z.string()),
  }),
});

/** Where an element's text lives (core `TextSourceKind`): its own JSX, a prop at a call site, a constant, seed data, a locale file string (#1005). */
const TextSourceKindSchema = z.enum(["jsx-text", "prop", "constant", "data", "locale"]);

/** One literal that renders as the text (core `TextSource`). */
export const TextSourceSchema = z.object({
  kind: TextSourceKindSchema,
  file: z.string(),
  line: z.number(),
  column: z.number(),
  /** `file:line:col` of the literal. */
  at: z.string(),
  text: z.string(),
  /** How the tracer got there: `<PageHeader title>`, `STATUS_LABEL`. */
  via: z.string().optional(),
});

/** Whether an element's text can be edited in place (core `TextInspection`). */
export const TextInspectionSchema = z.discriminatedUnion("editable", [
  z.object({
    editable: z.literal(true),
    /** As it renders. */
    text: z.string(),
    form: z.enum(["jsx-text", "string-literal"]),
    /** 1-based line of the text. */
    line: z.number(),
    /** Where the text was read: `src`, or the `usage` call site. */
    src: z.string(),
    kind: TextSourceKindSchema.optional(),
    /** The literal that will change; send it back as `at`. */
    at: z.string().optional(),
    file: z.string().optional(),
    via: z.string().optional(),
  }),
  z.object({
    editable: z.literal(false),
    reason: z.enum(["expression", "mixed", "empty", "not-found", "untraced", "ambiguous"]),
    /** For `expression`: the source of the expression, e.g. `invoice.title`. */
    expr: z.string().optional(),
    message: z.string(),
    /** `untraced` / `ambiguous`: no single literal, so the agent makes the change. */
    agent: z.literal(true).optional(),
    candidates: z.array(TextSourceSchema).optional(),
    src: z.string(),
  }),
]);

export const inspectTextCommand = defineCommand({
  name: "edit.text",
  group: "edit",
  method: "GET",
  path: "/api/text",
  summary: "Whether the element's text is one literal in the source (its own, its usage's, or traced from what it shows).",
  request: z.object({
    src: SourceLocationSchema,
    /** A composite's call site, where `{children}` text is written. */
    usage: z.string().optional(),
    /** What the element shows: traces text that comes from an expression to its literal. */
    text: z.string().optional(),
  }),
  response: TextInspectionSchema,
});

export const textEditCommand = defineCommand({
  name: "edit.textEdit",
  group: "edit",
  method: "POST",
  path: "/api/text-edit",
  summary:
    "Rewrite the element's text where it lives, as one `text` step. 422 `expression` (with `expr`), `mixed`, `empty`, `not-found`, `untraced`, `ambiguous`, `unchanged`, `stale`.",
  request: z.object({
    src: SourceLocationSchema,
    usage: z.string().optional(),
    /** The new text; may be empty. */
    text: z.string(),
    /** The text the designer saw; refused as `stale` when the source differs. Needed to trace text from code. */
    expect: z.string().optional(),
    /** The literal `GET /api/text` named; refused as `stale` when the text now lives elsewhere. */
    at: z.string().optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object(DirectEditReplyShape),
});

/** An element's box on the page, as the overlay measured it. */
const RectSchema = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite(), height: z.number().finite() });

export const wrapElementsCommand = defineCommand({
  name: "edit.wrap",
  group: "edit",
  method: "POST",
  path: "/api/wrap",
  summary:
    "Wrap sibling elements in the repo's layout primitive (or a flex div) with the nearest spacing token as the gap, as one `inspector` step. 422 `too-few`, `different-files`, `not-siblings`, `not-adjacent`, `not-found`, `invalid`.",
  request: z.object({
    /** The elements' call sites, with their boxes (which pick row or column and the gap; all or none count). */
    items: z.array(z.object({ src: SourceLocationSchema, rect: RectSchema.optional() })).max(MAX_SELECTED),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...DirectEditReplyShape,
    /** The container written: `div`, `Stack`. `src` is where it starts. */
    tag: z.string(),
    count: z.number(),
    direction: z.enum(["row", "column"]),
    /** The gap token (`--space-2`), or px without one; absent for no gap. */
    gap: z.string().optional(),
  }),
});

export const unwrapElementCommand = defineCommand({
  name: "edit.unwrap",
  group: "edit",
  method: "POST",
  path: "/api/unwrap",
  summary:
    "Replace a wrapper with its children (a `<>` fragment where it must stay one element), as one `inspector` step. 422 `component`, `empty`, `list`, `not-found`, `invalid`.",
  request: z.object({ src: SourceLocationSchema, route: PageRouteSchema.optional() }),
  response: z.object({
    ...DirectEditReplyShape,
    /** The removed tag. `src` is where the kept content starts. */
    tag: z.string(),
    count: z.number(),
    fragment: z.boolean(),
    /** The import dropped because nothing else uses it. */
    importRemoved: z.string().optional(),
  }),
});

/** A page path a link writes: root-relative, no protocol, quotes or braces (core `validLinkHref`). */
const LinkHrefSchema = z.string().regex(/^\/(?!\/)[A-Za-z0-9\-._~/:?=&#%]*$/);

export const linkElementCommand = defineCommand({
  name: "edit.link",
  group: "edit",
  method: "POST",
  path: "/api/link",
  summary: "Link to screen: set the element's `href` / `to`, or wrap it in an `<a>`, as one `inspector` step. 422 `not-found`, `invalid`.",
  request: z.object({ src: SourceLocationSchema, href: LinkHrefSchema, route: PageRouteSchema.optional() }),
  response: z.object({
    ...DirectEditReplyShape,
    href: z.string(),
    how: z.enum(["href", "to", "click", "wrapped"]),
  }),
});

export const undoEditCommand = defineCommand({
  name: "edit.undo",
  group: "edit",
  method: "POST",
  path: "/api/undo",
  summary: "Undo: `POST /api/session/undo` with a session; without one, reverts the last edit once. 409 `nothing-to-undo`, `busy`, `conflict` (with `files`).",
  request: NoRequestSchema,
  response: z.union([
    undoSessionCommand.response,
    z.object({ ok: z.literal(true), files: z.array(z.string()), restored: z.array(z.string()), removed: z.array(z.string()) }),
  ]),
});

export const directEditCommands = [
  insertElementCommand,
  moveElementCommand,
  structureEditCommand,
  inspectTextCommand,
  textEditCommand,
  wrapElementsCommand,
  unwrapElementCommand,
  linkElementCommand,
  undoEditCommand,
] as const;
