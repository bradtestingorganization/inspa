/**
 * Commands: the repo's components. The Library (cli `routes/components.ts`, `edit-routes/usages.ts`,
 * `add-variant-api.ts`), the instance's props and slots (`edit-routes/prop-edit.ts`, `slot-api.ts`), swap, detach
 * and create component (`swap-api.ts`, `edit-routes/detach.ts`, `edit-routes/insert-move.ts`), and the
 * component-scope preview (`api.ts`, #260).
 *
 * The direct edits need no agent: each rewrites one call site and is one session step (one Undo). They refuse with
 * {@link ErrorReplySchema}: 400 `invalid-request`, 409 `busy`, 422 with the edit's own `reason` (`not-found`,
 * `stale`, `name-clash`, …), and change nothing when they do.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import {
  DesignFindingSchema,
  DirectEditReplyShape,
  ElementSelectionSchema,
  FileDiffSchema,
  LibraryComponentRefSchema,
  PageRouteSchema,
  PngImageSchema,
  ReadyContextSchema,
  SourceLocationSchema,
} from "./shapes.js";
import { AddedStepSchema, SessionSnapshotSchema } from "./session.js";
import { NeedsApprovalSchema } from "./runs.js";

/** One declared prop of a component (core `ComponentProp`). */
export const ComponentPropSchema = z.object({
  name: z.string(),
  /** As written: `"primary" | "secondary"`, `ReactNode`. Empty when `inherited`. */
  type: z.string(),
  optional: z.boolean(),
  /** The literal values of a union type. */
  values: z.array(z.string()).optional(),
  /** Which of `values` are numbers in the type. */
  numbers: z.array(z.string()).optional(),
  /** The default from the destructuring, as written (strings unquoted). */
  default: z.string().optional(),
  description: z.string().optional(),
  /** Only seen in the destructuring: it comes from an `extends` type. */
  inherited: z.boolean().optional(),
  /** The prop takes JSX: `node` (`ReactNode`, `children`) or `render` (a render prop). */
  slot: z.enum(["node", "render"]).optional(),
  /** Catalogue (#1607): not optional, no default and not inherited. Set on the list's props. */
  required: z.boolean().optional(),
});

/** A fixture prop value: a literal the component harness renders (never app data). */
export const FixtureValueSchema = z.union([z.string(), z.number(), z.boolean()]);

/** One variant of a component in the catalogue (core `CatalogueVariant`, #1607): its still's props. */
export const ComponentVariantSchema = z.object({
  /** `primary`, `size: sm`, a story's name, or `Default`. */
  label: z.string(),
  /** Where the props come from when not the component's own types: `src/components/Button.stories.tsx#Primary`. */
  fixture: z.string().optional(),
  props: z.record(z.string(), FixtureValueSchema),
});

/** A route that renders a component, with how many of its call sites reach it (core `CatalogueUse`, SR-1). */
export const ComponentUseSchema = z.object({ route: z.string(), count: z.number() });

/** A component of the Library (core `CatalogComponent`). */
export const LibraryComponentSchema = z.object({
  name: z.string(),
  /** Root-relative, POSIX. */
  file: z.string(),
  line: z.number(),
  folder: z.string(),
  /** In a configured shared components folder (default `src/components`); listed first. */
  shared: z.boolean(),
  props: z.array(ComponentPropSchema),
  /** Prop types it extends that aren't declared in its file: `ButtonHTMLAttributes<HTMLButtonElement>`. */
  extends: z.array(z.string()),
  description: z.string().optional(),
  /** JSX call sites in the app. */
  uses: z.number(),
  /** Catalogue (#1607), on the list: how its file exports it (`default`, else its name). */
  exportName: z.string().optional(),
  /** Catalogue: its variants, each with a still at `/api/components/:id/still?variant=<label>`. */
  variants: z.array(ComponentVariantSchema).optional(),
  /** Catalogue: the routes that render it (Used on). */
  usedOn: z.array(ComponentUseSchema).optional(),
  /** Catalogue: the first variant's still; absent when the app serves no component harness. */
  stillUrl: z.string().optional(),
});

/** One JSX use of a component (core `CallSite`). */
export const ComponentCallSiteSchema = z.object({
  /** As written: `Button`, `Ui.Button`. */
  tag: z.string(),
  file: z.string(),
  line: z.number(),
  column: z.number(),
  /** `file:line:column`, the overlay's `data-inspa-usage`. */
  src: z.string(),
  props: z.array(z.object({ name: z.string(), value: z.string(), literal: z.boolean() })),
  spreads: z.array(z.string()),
  /** The opening tag on one line. */
  text: z.string(),
});

export const listComponentsCommand = defineCommand({
  name: "components.list",
  group: "components",
  method: "GET",
  path: "/api/components",
  summary: "The Library: the repo's React components and their props. `harness`: the app serves the component harness page (not a Next app).",
  request: NoRequestSchema,
  response: z.object({ components: z.array(LibraryComponentSchema), harness: z.boolean() }),
});

export const componentDetailCommand = defineCommand({
  name: "components.detail",
  group: "components",
  method: "GET",
  path: "/api/components/:id",
  summary: "One component with every call site and the tokens its source uses. `id` is `Name`, or `file#Name` URL-encoded when names clash; 404 when none.",
  request: NoRequestSchema,
  response: LibraryComponentSchema.extend({
    callSites: z.array(ComponentCallSiteSchema),
    /** CSS custom properties its file and its local stylesheets use, in order of first use. */
    tokens: z.array(z.string()),
  }),
});

export const componentStillCommand = defineCommand({
  name: "components.still",
  group: "components",
  method: "GET",
  path: "/api/components/:id/still",
  summary:
    "A still of one variant (#1607): the component alone in the harness with the variant's fixture props, never app data; cached by the component file's hash. 404 `not-found` / `no-variant`, 501 `no-harness` (Next).",
  /** `variant`: the variant's label; default the first. */
  request: z.object({ variant: z.string().optional() }),
  response: PngImageSchema,
});

export const componentUsesCommand = defineCommand({
  name: "components.uses",
  group: "components",
  method: "GET",
  path: "/api/usages",
  summary:
    'How many JSX uses a component has: the count on "affects N uses". With `src`, the component whose code holds that line, and the routes that show it.',
  request: z.object({ component: z.string().optional(), src: z.string().optional() }),
  response: z.object({ component: z.string().nullable(), uses: z.number(), file: z.string().optional(), pages: z.array(z.string()).optional() }),
});

export const addVariantContextCommand = defineCommand({
  name: "components.addVariant",
  group: "components",
  method: "GET",
  path: "/api/add-variant",
  summary:
    "Dry run of Add variant: the prompt for one agent edit that adds `value` to a union prop, run through `POST /api/edit` on `src`. 422 `invalid`, `not-found`, `no-prop`, `exists`, `no-base`.",
  request: z.object({
    /** `Name` or `file#Name`, as `components.detail` takes it. */
    component: z.string().min(1),
    prop: z.string().min(1),
    value: z.string().optional(),
    /** The existing value the new one starts from. */
    base: z.string().optional(),
    description: z.string().optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    prompt: z.string(),
    /** The component's definition (`file:line:1`): the selection the edit runs on. */
    src: z.string(),
    component: z.string(),
    file: z.string(),
    stylesheets: z.array(z.string()),
    prop: z.string(),
    /** The prop's values today. */
    values: z.array(z.string()),
    value: z.string(),
    base: z.string(),
  }),
});

/** One JSX attribute of a call site (core `JsxPropInfo`). */
export const InstancePropSchema = z.object({
  kind: z.enum(["string", "boolean", "number", "expression"]),
  name: z.string(),
  /** String text, `"true"`/`"false"`, the number, or the expression's source. */
  value: z.string(),
  line: z.number(),
});

export const instancePropsCommand = defineCommand({
  name: "components.props",
  group: "components",
  method: "GET",
  path: "/api/props",
  summary: "The props a call site writes, as the Props panel edits them. 422 `not-found` when `src` is no JSX element.",
  /** `src`: the call site (the selection's `usage`). */
  request: z.object({ src: SourceLocationSchema }),
  response: z.object({ tag: z.string(), props: z.array(InstancePropSchema), spreads: z.array(z.string()), src: z.string() }),
});

/** One component at a place in the code, with what can be picked for it (core `VariantGroup`). */
export const VariantGroupSchema = z.object({
  /** As written: `Button`, `Tabs.Root`. */
  component: z.string(),
  /** Where it is used: what a pick is written at (`components.setProp`). */
  src: z.string(),
  /** `src` as a selection token, when it isn't the place asked about. */
  token: z.string().optional(),
  /** Props are also spread in there. */
  spreads: z.boolean(),
  /** The component itself, `file#Name`, when it is the project's own. */
  definition: z.string().optional(),
  props: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["choice", "switch"]),
      /** Empty for a switch. */
      values: z.array(z.string()),
      /** Which of `values` are written as numbers. */
      numbers: z.array(z.string()).optional(),
      default: z.string().optional(),
      description: z.string().optional(),
      /** What is written there now. */
      current: InstancePropSchema.optional(),
    }),
  ),
});

export const instanceVariantsCommand = defineCommand({
  name: "components.instanceVariants",
  group: "components",
  method: "GET",
  path: "/api/instance-variants",
  summary:
    "The props that pick a component's look (`variant`, `size`, a switch) at a place in the code, with what is written there, and those of the component it is drawn as (`<Button asChild>`). `groups` is empty when there are none. 422 `not-found`.",
  request: z.object({ src: SourceLocationSchema }),
  response: z.object({ src: z.string(), groups: z.array(VariantGroupSchema) }),
});

/** A prop's new value (core `PropValue`). */
export const InstancePropValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("string"), value: z.string() }),
  z.object({ kind: z.literal("boolean"), value: z.boolean() }),
  z.object({ kind: z.literal("number"), value: z.number() }),
  z.object({ kind: z.literal("expression"), code: z.string() }),
  z.object({ kind: z.literal("remove") }),
]);

export const setInstancePropCommand = defineCommand({
  name: "components.setProp",
  group: "components",
  method: "POST",
  path: "/api/prop-edit",
  summary: "Set or remove one prop on a call site, in place. 422 `not-found`, `invalid`, `unchanged`, `stale`.",
  request: z.object({
    src: SourceLocationSchema,
    name: z.string().trim().min(1),
    value: InstancePropValueSchema,
    /** The value the designer saw (null: not set); refused as `stale` when the source differs. */
    expect: z.string().nullable().optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object(DirectEditReplyShape),
});

/** One child of a slot (core `SlotItem`). */
export const SlotItemSchema = z.object({
  kind: z.enum(["element", "text", "expression"]),
  /** element: its tag; empty for a fragment. */
  tag: z.string().optional(),
  /** text: as it renders. expression: its source on one line. */
  text: z.string().optional(),
  /** element: `file:line:col` of its tag. */
  src: z.string().optional(),
  /** element: a component (PascalCase tag). */
  component: z.boolean().optional(),
});

/** One slot of an instance: `children` or a prop that takes JSX (core `SlotInfo`). */
export const InstanceSlotSchema = z.object({
  name: z.string(),
  kind: z.enum(["children", "prop"]),
  /** A render prop: code, edited by the agent. */
  render: z.boolean(),
  declared: z.boolean(),
  type: z.string().optional(),
  description: z.string().optional(),
  /** Not optional and no default: Clear is refused. */
  required: z.boolean(),
  written: z.enum(["empty", "jsx", "text", "code"]),
  items: z.array(SlotItemSchema),
  /** Fill, Add, Replace, Edit text and Move are written in place (false: ask the agent). */
  editable: z.boolean(),
  line: z.number().optional(),
});

export const instanceSlotsCommand = defineCommand({
  name: "components.slots",
  group: "components",
  method: "GET",
  path: "/api/slots",
  summary: "An instance's slots and what fills them, with its Library component when it has one.",
  request: z.object({ src: SourceLocationSchema }),
  response: z.object({
    tag: z.string(),
    slots: z.array(InstanceSlotSchema),
    src: z.string(),
    component: LibraryComponentRefSchema.optional(),
  }),
});

const SlotNameSchema = z.string().regex(/^[A-Za-z_$][\w$]*$/);
const SlotIndexSchema = z.number().int().min(0).max(9_999);

/** One slot edit (core `SlotRequestOp`): a fill names a Library component, never raw JSX. */
export const SlotEditOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("fill"), slot: SlotNameSchema, component: LibraryComponentRefSchema }),
  z.object({ op: z.literal("insert"), slot: SlotNameSchema, component: LibraryComponentRefSchema }),
  z.object({ op: z.literal("replace"), slot: SlotNameSchema, index: SlotIndexSchema, component: LibraryComponentRefSchema }),
  z.object({ op: z.literal("text"), slot: SlotNameSchema, text: z.string().max(2000), index: SlotIndexSchema.optional() }),
  z.object({ op: z.literal("clear"), slot: SlotNameSchema, index: SlotIndexSchema.optional() }),
  /** Moves one item by one place: `to` is `index ± 1`. */
  z
    .object({ op: z.literal("move"), slot: SlotNameSchema, index: SlotIndexSchema, to: SlotIndexSchema })
    .refine((o) => Math.abs(o.index - o.to) === 1, "move goes one place"),
]);

export const editSlotCommand = defineCommand({
  name: "components.editSlot",
  group: "components",
  method: "POST",
  path: "/api/slot-edit",
  summary: "One structured slot edit on a call site. 422 `code`, `not-text`, `required`, `name-clash`, `unchanged`, `not-found`, `invalid`.",
  request: z.object({ src: SourceLocationSchema, op: SlotEditOpSchema, route: PageRouteSchema.optional() }),
  response: z.object({
    ...DirectEditReplyShape,
    /** Required props of an inserted component that couldn't be defaulted: set them in Props. */
    missing: z.array(z.string()),
    importAdded: z.string().optional(),
  }),
});

/** What swapping an element for another component does (core `SwapPlan`). */
const SwapPlanShape = {
  file: z.string(),
  /** The call site that changes. */
  target: z.string(),
  /** Where the swapped element starts afterwards. */
  src: z.string(),
  fromTag: z.string(),
  toTag: z.string(),
  kept: z.array(z.string()),
  dropped: z.array(z.string()),
  /** Required props of the new component the element doesn't set. */
  missing: z.array(z.string()),
  /** The element has children (kept) that the new component may not show. */
  childrenHidden: z.boolean(),
  children: z.boolean(),
  importAdded: z.string().optional(),
  importRemoved: z.string().optional(),
};

export const previewSwapCommand = defineCommand({
  name: "components.previewSwap",
  group: "components",
  method: "GET",
  path: "/api/swap",
  summary: "What swapping a call site for another Library component would keep, drop and import. Writes nothing.",
  request: z.object({ target: SourceLocationSchema, name: z.string().min(1), file: z.string().min(1) }),
  response: z.object(SwapPlanShape),
});

export const swapComponentCommand = defineCommand({
  name: "components.swap",
  group: "components",
  method: "POST",
  path: "/api/swap",
  summary: "Swap a call site for another Library component, as one `swap` step. 422 `same`, `name-clash`, `definition`, `not-found`, `invalid`.",
  request: z.object({ target: SourceLocationSchema, component: LibraryComponentRefSchema, route: PageRouteSchema.optional() }),
  response: z.object({ ...SwapPlanShape, ...DirectEditReplyShape }),
});

export const detachInstanceCommand = defineCommand({
  name: "components.detach",
  group: "components",
  method: "POST",
  path: "/api/detach",
  summary:
    "Inline a repo component's JSX at one call site, props substituted; other uses are untouched. 422 `hooks`, `early-return`, `logic`, `spread`, `props`, `local`, `name-clash`, `not-instance`, `not-repo`, `not-found`, `invalid`.",
  request: z.object({ src: SourceLocationSchema, route: PageRouteSchema.optional() }),
  response: z.object({
    ...DirectEditReplyShape,
    tag: z.string(),
    componentFile: z.string(),
    /** Props that had no place in the inlined JSX. */
    dropped: z.array(z.string()),
    importsAdded: z.array(z.string()),
    /** The component's import, when nothing else in the file uses it. */
    importRemoved: z.string().optional(),
  }),
});

export const createComponentCommand = defineCommand({
  name: "components.create",
  group: "components",
  method: "POST",
  path: "/api/create-component",
  summary:
    "Create component from selection: move the element into `<components folder>/<name>.tsx` and use it in its place, one `component` step. 422 `invalid-name`, `exists`, `unsafe`, `not-found`, `invalid`.",
  request: z.object({ src: SourceLocationSchema, name: z.string().trim().min(1), route: PageRouteSchema.optional() }),
  response: z.object({
    ...DirectEditReplyShape,
    /** The new component's file. */
    componentFile: z.string(),
    name: z.string(),
    /** Where the element was. */
    from: z.string(),
    /** The props the new component takes. */
    props: z.array(z.string()),
    tag: z.string(),
  }),
});

/** A component-scope edit, run in a scratch worktree, with before/after close-ups of its uses (cli `publicPreview`). */
export const ComponentPreviewSchema = z.object({
  id: z.string(),
  branch: z.string(),
  /** The preview's own dev server. */
  url: z.string(),
  component: z.string(),
  /** Every component the edit changes, `component` first; absent for one. */
  components: z.array(z.string()).optional(),
  file: z.string().optional(),
  prompt: z.string(),
  /** The page the close-ups were taken on. */
  pagePath: z.string(),
  summary: z.string(),
  changedFiles: z.array(z.string()),
  diffs: z.array(FileDiffSchema),
  findings: z.array(DesignFindingSchema).optional(),
  /** Changed files outside the component's own. */
  outsideScope: z.array(z.string()),
  /** Every use; the first few carry close-up URLs (`/api/component-preview/shot/…`). */
  usages: z.array(z.object({ src: z.string(), text: z.string().optional(), before: z.string().optional(), after: z.string().optional() })),
  /** Why there are no close-ups, in plain words. */
  shotsSkipped: z.string().optional(),
  /** The designer's uncommitted work the preview leaves out. */
  uncommittedFiles: z.number().optional(),
  uncommittedNote: z.string().optional(),
});

export const startComponentPreviewCommand = defineCommand({
  name: "components.startPreview",
  group: "components",
  method: "POST",
  path: "/api/component-preview",
  summary: "Run a component edit in a scratch worktree first and shoot its uses before and after; replaces the live preview. 409 while an edit runs.",
  request: z
    .object({
      prompt: z.string().min(1),
      /** The selected component (its `component` is required). */
      selection: ElementSelectionSchema.optional(),
      context: ReadyContextSchema.optional(),
      pagePath: z.string().optional(),
    })
    .refine((r) => r.selection !== undefined || r.context !== undefined, "a selection or a context"),
  response: z.object({ preview: ComponentPreviewSchema }),
});

export const componentPreviewCommand = defineCommand({
  name: "components.preview",
  group: "components",
  method: "GET",
  path: "/api/component-preview",
  summary: "The live component preview, or null.",
  request: NoRequestSchema,
  response: z.object({ preview: ComponentPreviewSchema.nullable() }),
});

export const componentPreviewShotCommand = defineCommand({
  name: "components.previewShot",
  group: "components",
  method: "GET",
  path: "/api/component-preview/shot/:index/:side",
  summary: "One close-up of the live preview: use `index`, `side` `before` or `after`. 404 when there is none.",
  /** `v`: the preview's id, so a new preview misses the browser cache. */
  request: z.object({ v: z.string().optional() }),
  response: PngImageSchema,
});

export const keepComponentPreviewCommand = defineCommand({
  name: "components.keepPreview",
  group: "components",
  method: "POST",
  path: "/api/component-preview/keep",
  summary:
    "Apply the live preview as one session step. With Visual only on and `holdForApproval`, an edit that changes behaviour is held for approval instead (`needsApproval`); without it, it is kept flagged. 404 with no preview; 409 conflict (`files`), the preview stays.",
  /** Visual only (#239): `holdForApproval` says the client can show a held answer (`needsApproval`, no `step`). */
  request: z.object({ holdForApproval: z.boolean().optional() }),
  response: z.union([
    z.object({ ok: z.literal(true), step: AddedStepSchema, session: SessionSnapshotSchema }),
    /** Visual only (#239): held for approval (reason `behaviour`), no step yet; the preview is removed. `runs.approve` lands it. */
    z.object({ ok: z.literal(true), needsApproval: NeedsApprovalSchema, session: SessionSnapshotSchema }),
  ]),
});

export const discardComponentPreviewCommand = defineCommand({
  name: "components.discardPreview",
  group: "components",
  method: "POST",
  path: "/api/component-preview/discard",
  summary: "Remove the preview's worktree, branch and server. Never touches the working tree.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true) }),
});

export const componentsCommands = [
  listComponentsCommand,
  componentDetailCommand,
  componentUsesCommand,
  addVariantContextCommand,
  instancePropsCommand,
  instanceVariantsCommand,
  setInstancePropCommand,
  instanceSlotsCommand,
  editSlotCommand,
  previewSwapCommand,
  swapComponentCommand,
  detachInstanceCommand,
  createComponentCommand,
  startComponentPreviewCommand,
  componentPreviewCommand,
  componentPreviewShotCommand,
  keepComponentPreviewCommand,
  discardComponentPreviewCommand,
] as const;
