/**
 * Commands: the inspector's writes that need no agent (cli `style-edit-api.ts`, `motion-api.ts`, `tailwind-api.ts`, `set-attr-api.ts`,
 * `replace-text-api.ts`, `revert-element-api.ts`, `selection-colours-api.ts`). A style change into the element's own
 * CSS rule, Tailwind classes, Add label, find and replace text, reset element to session start, and the selection's
 * colours swapped for a token.
 *
 * Each write is one session step (one Undo) and answers the changed `files`, their `diffs`, the History `message` and
 * the `step` it became, if any. They refuse with {@link ErrorReplySchema}: 400 `invalid` / `invalid-request`, 409
 * `busy`, 422 with the edit's own `reason` (listed on each command), and change no file when they do. On the style and
 * Tailwind writes a 422 carries `agent: true` (except `unchanged`): the UI then hands the change to the agent.
 *
 * Deliberately stricter than the routes (as in `shapes.ts`): `route` must be a same-origin path here, where the routes
 * drop a bad one; `src` / `target` are refused when blank, where some routes trim them first; the find-and-replace
 * flags in a query string are `1`/`0`/`true`/`false` (the UI sends `1`/`0`), where the route reads any other value as
 * off; a replace with an empty `ids` list is refused here, where the route answers it 422 `invalid`; a Tailwind
 * change's `state` is a string or null, where the route ignores any other value.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { TextSourceSchema } from "./direct-edits.js";
import { FileDiffSchema, PageRouteSchema, SourceLocationSchema } from "./shapes.js";

/** What every write here answers, besides its own fields. */
const WriteReplyShape = {
  ok: z.literal(true),
  files: z.array(z.string()),
  diffs: z.array(FileDiffSchema),
  /** The step's line in History. */
  message: z.string(),
  step: z.number().optional(),
};

/** A typed request the UI recognised ("more padding"): the step's headline, marked "Direct write" in History. The route trims it and keeps 400 characters. */
const DirectTextSchema = z.string();

/** One CSS property change for the element's own rule (core `StyleRuleChange`). */
const StyleRuleChangeSchema = z.object({
  prop: z.string().regex(/^[a-z][a-z-]{1,40}$/),
  /** The value to write: `var(--space-3)`. One declaration's value, no `;`, braces, comments or `!important`. */
  value: z
    .string()
    .max(300)
    .refine((v) => v.trim() !== "" && !/[;{}<>\n\r\\]|\/\*|!important/i.test(v), "a single CSS value"),
  token: z.string().optional(),
  /** What the browser computed for the element before the change (`8px`, `rgb(14, 15, 18)`). */
  from: z.string().refine((v) => v.trim() !== "", "the element's computed value"),
  /** The element's computed font size (`32px`), which `line-height: 1.2` and `1em` are measured by. */
  fontSize: z.string().optional(),
  /** What the page's CSS says there, where the browser computes something else (`width: 50%` is `640px`). */
  authored: z.string().optional(),
});

/** A media condition from the scope chip (IN-3): `(min-width: 768px)`, `(min-width: 768px) and (max-width: 1023px)` (core `MEDIA`). */
const MediaConditionSchema = z
  .string()
  .max(200)
  .refine((v) => v.trim() !== "" && /^[a-z0-9 ().:,-]+$/i.test(v), "a media condition");

export const styleEditCommand = defineCommand({
  name: "edit.style",
  group: "edit",
  method: "POST",
  path: "/api/style-edit",
  summary:
    "Write CSS property changes into the element's own stylesheet rule (a CSS-token project), or the scope chip's `@media` / dark rule, or for a component instance (`usage`) a rule of its own, as one `inspector` step. 422 `no-class`, `no-rule`, `ambiguous`, `shared`, `mismatch`, `not-found`, `no-dark` (with `agent: true`), `unchanged`.",
  request: z.object({
    /** The element (its JSX start). */
    src: SourceLocationSchema,
    changes: z
      .array(StyleRuleChangeSchema)
      .min(1)
      .max(20)
      .refine((cs) => new Set(cs.map((c) => c.prop)).size === cs.length, "one change per property"),
    /** Write into `@media <media> { .class { … } }`: an existing one for the class, else a new one after its rule. */
    media: MediaConditionSchema.optional(),
    /**
     * The themes the write is for. `["dark"]` writes the project's dark rule (`.dark .class`, `[data-theme=dark] .class` or
     * `@media (prefers-color-scheme: dark)`), 422 `no-dark` when it has none; both themes also update a dark rule that sets
     * the property; light alone (or none) is the element's own rule.
     */
    themes: z
      .array(z.enum(["light", "dark"]))
      .min(1)
      .max(2)
      .optional(),
    /**
     * #995: the call site of the component instance (`data-inspa-usage`). When `src`'s className is built at run time
     * from a `className` the component forwards (`<Button>`), the change is written for this instance only: the call
     * site's own class rule, or a new class on the call site with a rule of its own; never the component's shared rule.
     */
    usage: SourceLocationSchema.optional(),
    /** With `usage`: only this instance may change; 422 when it can't be written apart from the others. */
    only: z.boolean().optional(),
    direct: DirectTextSchema.optional(),
    /** What the step is called ("Button · Fill · brand → ink"); left out, the rule and its declarations. */
    title: DirectTextSchema.optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...WriteReplyShape,
    /** One per change: the rule it went into, and the declaration before (null: added) and after. */
    changes: z.array(
      z.object({
        prop: z.string(),
        file: z.string(),
        /** The rule's selector: `.card`, `.dark .card`. */
        selector: z.string(),
        /** The `@media` condition the rule sits in, when it does. */
        media: z.string().optional(),
        before: z.string().nullable(),
        after: z.string(),
      }),
    ),
  }),
});

export const tailwindInfoCommand = defineCommand({
  name: "edit.tailwind",
  group: "edit",
  method: "GET",
  path: "/api/tailwind",
  summary: "Whether the project is styled with Tailwind: its version, the file that showed it, and where its scale came from.",
  request: NoRequestSchema,
  response: z.object({
    tailwind: z
      .object({
        version: z.union([z.literal(3), z.literal(4)]),
        /** Repo-relative: the CSS entry (v4) or the config (v3). */
        file: z.string(),
        scaleFrom: z.enum(["installed", "built-in"]),
      })
      .nullable(),
  }),
});

/** One utility change on an element's `className` (core `ClassChange`). */
const ClassChangeSchema = z.object({
  prop: z.string(),
  value: z.string(),
  /** The design token the value came from (`--spacing-6`). */
  token: z.string().optional(),
  /** What the browser computed before the change. */
  from: z.string().optional(),
  /** A forced state: `hover`, `focus-visible`, `expanded`. */
  state: z.string().nullable().optional(),
});

export const tailwindEditCommand = defineCommand({
  name: "edit.tailwindEdit",
  group: "edit",
  method: "POST",
  path: "/api/tailwind-edit",
  summary:
    "Write the Inspector's changes into each element's `className` as Tailwind utilities, all or nothing, as one `inspector` step. 422 `not-tailwind`, `expression`, `no-classname`, `unsupported`, `not-found` (with `agent: true`), `unchanged`.",
  request: z.object({
    items: z
      .array(
        z.object({
          src: SourceLocationSchema,
          /** For a call site (`<Button>`): the element inside the component, which must pass its `className` on. */
          definition: SourceLocationSchema.optional(),
          /** How wide the page is shown: a change goes to the size's class in effect there (`md:px-6`). */
          width: z.number().optional(),
          changes: z.array(ClassChangeSchema).min(1),
        }),
      )
      .min(1)
      .max(50),
    direct: DirectTextSchema.optional(),
    /** What the step is called, as for a style edit. */
    title: DirectTextSchema.optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...WriteReplyShape,
    items: z.array(
      z.object({
        src: z.string(),
        file: z.string(),
        tag: z.string(),
        /** The class list before and after. */
        before: z.string(),
        after: z.string(),
        added: z.array(z.string()),
        removed: z.array(z.string()),
        /** Arbitrary values off the theme's scale (`p-[13px]`). */
        offSystem: z.array(z.string()),
      }),
    ),
    /** Every item's `offSystem`, together. */
    offSystem: z.array(z.string()),
  }),
});

/** The attributes Add label writes: accessible names only (cli `SETTABLE_ATTRS`). */
const LabelAttrSchema = z.enum(["alt", "aria-label", "title"]);

export const attrInfoCommand = defineCommand({
  name: "edit.attr",
  group: "edit",
  method: "GET",
  path: "/api/set-attr",
  summary:
    "The element's accessible-name attribute as written now, whether it can be set in place, and text to offer. 422 `expression`, `dependency`, `not-found`, `invalid`.",
  request: z.object({ target: SourceLocationSchema, name: LabelAttrSchema }),
  response: z.object({
    /** The tag as written: `button`, `IconButton`. */
    tag: z.string(),
    name: z.string(),
    /** The attribute now (the last one, as React uses); absent when it isn't set. */
    current: z.object({ kind: z.enum(["string", "boolean", "number", "expression"]), value: z.string() }).optional(),
    /** False when the attribute is an expression (or the file is a dependency); `reason` says why. */
    editable: z.boolean(),
    reason: z.string().optional(),
    /** From an icon child's name (`TrashIcon` → "Delete") or an image's file name. */
    suggestion: z.string().optional(),
    file: z.string(),
    src: z.string(),
  }),
});

export const setAttrCommand = defineCommand({
  name: "edit.setAttr",
  group: "edit",
  method: "POST",
  path: "/api/set-attr",
  summary:
    "Add label: write `alt`, `aria-label` or `title` as a string on the element's JSX, as one `inspector` step. 422 `expression`, `dependency`, `stale`, `unchanged`, `not-found`, `invalid`.",
  request: z.object({
    target: SourceLocationSchema,
    name: LabelAttrSchema,
    value: z.string().max(500),
    /** The value the designer saw, or null for "not set": refused as `stale` when the code moved on. */
    expect: z.string().nullable().optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...WriteReplyShape,
    /** The changed file. */
    file: z.string(),
    /** The element; adding an attribute doesn't move its start. */
    src: z.string(),
    tag: z.string(),
    name: z.string(),
    value: z.string(),
    /** The string it had before, when it had one. */
    old: z.string().optional(),
  }),
});

/** A find-and-replace flag in a query string. */
const QueryFlagSchema = z.enum(["1", "0", "true", "false"]);

/** One occurrence of the search text in one literal (core `TextMatch`). */
const TextMatchSchema = z.object({
  /** `file:line:col#n`: the literal and which occurrence in it. Send these back as `ids`. */
  id: z.string(),
  file: z.string(),
  line: z.number(),
  column: z.number(),
  /** `file:line:col` of the literal. */
  at: z.string(),
  kind: TextSourceSchema.shape.kind,
  via: z.string().optional(),
  /** The literal's whole value as it renders. */
  text: z.string(),
  index: z.number(),
  length: z.number(),
  /** The row: `…before`, the match, `after…`. */
  before: z.string(),
  match: z.string(),
  after: z.string(),
  /** An element that renders this text, to outline on the canvas. */
  src: z.string().optional(),
});

export const findTextCommand = defineCommand({
  name: "edit.findText",
  group: "edit",
  method: "GET",
  path: "/api/replace-text",
  summary: "Every match of the search in the app's visible copy (at most 500; `truncated` when there are more).",
  request: z.object({
    /** Empty finds nothing. */
    find: z.string().max(200),
    matchCase: QueryFlagSchema.optional(),
    wholeWord: QueryFlagSchema.optional(),
  }),
  response: z.object({ matches: z.array(TextMatchSchema), truncated: z.boolean() }),
});

export const replaceTextCommand = defineCommand({
  name: "edit.replaceText",
  group: "edit",
  method: "POST",
  path: "/api/replace-text",
  summary: "Replace the ticked matches (all when `ids` is left out) in every file, as one `text` step. 422 `invalid`, `no-matches`, `stale` (search again).",
  request: z.object({
    find: z
      .string()
      .max(200)
      .refine((s) => s.trim() !== "", "the text to find"),
    replace: z.string().max(200),
    matchCase: z.boolean().optional(),
    wholeWord: z.boolean().optional(),
    /** Match ids from the search. */
    ids: z.array(z.string()).min(1).optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...WriteReplyShape,
    /** How many occurrences changed. */
    count: z.number(),
  }),
});

/** One of the element's own CSS rules a reset puts back (core `RevertCssChange`). */
const RevertCssChangeSchema = z.object({
  file: z.string(),
  selector: z.string(),
  change: z.enum(["restored", "removed", "re-added"]),
});

/** What a reset would change (core `RevertElementPlan`). */
const RevertPlanShape = {
  /** The JSX file. */
  file: z.string(),
  /** Where the element starts, before and after the reset. */
  src: z.string(),
  tag: z.string(),
  jsxChanged: z.boolean(),
  cssChanges: z.array(RevertCssChangeSchema),
  /** Every file the reset writes, the JSX file first when it changes. */
  files: z.array(z.string()),
};

export const revertPlanCommand = defineCommand({
  name: "edit.revertPlan",
  group: "edit",
  method: "GET",
  path: "/api/revert-element",
  summary:
    "Whether the element differs from the session start, and what a reset would write. Answers 200 `changed: false` with `reason` and `error` (the tooltip) when it can't: `no-session`, `unchanged`, `new`, `unmapped`, `not-found`, `invalid`.",
  request: z.object({ target: SourceLocationSchema }),
  response: z.union([
    z.object({ ...RevertPlanShape, changed: z.literal(true) }),
    z.object({ ...RevertPlanShape, changed: z.literal(false), reason: z.literal("unchanged"), error: z.string() }),
    z.object({ changed: z.literal(false), reason: z.enum(["no-session", "new", "unmapped", "not-found", "invalid"]), error: z.string() }),
  ]),
});

export const revertElementCommand = defineCommand({
  name: "edit.revertElement",
  group: "edit",
  method: "POST",
  path: "/api/revert-element",
  summary:
    "Reset element to session start: restore its JSX and its own CSS rules, as one `revert` step (Undo brings the edits back). 422 `no-session`, `unchanged`, `new`, `unmapped`, `not-found`, `invalid`.",
  request: z.object({ target: SourceLocationSchema, route: PageRouteSchema.optional() }),
  response: z.object({ ...WriteReplyShape, ...RevertPlanShape, changed: z.literal(true) }),
});

/** A token name (`--color-ink`). */
const TokenNameSchema = z.string().regex(/^--[A-Za-z0-9_-]{1,64}$/);

/** A colour as a stylesheet writes it: hex, `rgb()` / `rgba()`, `hsl()` / `hsla()`, `white` or `black`. */
const RawColourSchema = z.string().regex(/^(#[0-9a-f]{3,8}|(rgba?|hsla?)\(.+\)|white|black)$/i);

export const selectionColoursCommand = defineCommand({
  name: "edit.selectionColours",
  group: "edit",
  method: "POST",
  path: "/api/selection-colours",
  summary: "Swap a colour (a token or a raw value) for a token in the style rules that colour the selection, as one `inspector` step. 422 `not-found`.",
  request: z
    .object({
      from: z
        .string()
        .trim()
        .max(80)
        .pipe(z.union([TokenNameSchema, RawColourSchema])),
      to: z.string().trim().pipe(TokenNameSchema),
      /** The rules the overlay found colouring the selection: file root-relative (or absolute inside the root). */
      rules: z
        .array(z.object({ file: z.string().min(1), selector: z.string().min(1).max(1000) }))
        .min(1)
        .max(200),
      route: PageRouteSchema.optional(),
    })
    .refine((s) => s.from !== s.to, "from and to are the same token"),
  response: z.object({
    ...WriteReplyShape,
    /** How many colour uses were rewritten. */
    count: z.number(),
    /** The rules that had a use of `from` (selectors normalised). */
    rewritten: z.array(z.object({ file: z.string(), selector: z.string() })),
  }),
});

/** One transition (core `MotionTransition`): a CSS property (Tailwind also `colors`, `default`), times in ms, a CSS easing or a POL-Motion spring (`spring.pick`). */
const MotionTransitionSchema = z.object({
  property: z.string().min(1),
  durationMs: z.number().min(0).max(60_000),
  easing: z.string().min(1).max(300),
  delayMs: z.number().min(0).max(60_000),
  /** `allow-discrete`: `display` / `overlay` transition too (exit animations, MO-3). */
  behavior: z.literal("allow-discrete").optional(),
});

/** The hidden end of an enter or exit (core `MotionFrom`). */
const MotionFromSchema = z.object({ opacity: z.number().min(0).max(1).optional(), transform: z.string().max(200).optional() });

/** An entrance as read (core `MotionEnter`): a preset, or `custom` for one of the app's own. */
const MotionEnterSchema = z.object({
  preset: z.enum(["fade", "slide-up", "slide-down", "scale", "pop", "custom", "none"]),
  from: MotionFromSchema,
  duration: z.number(),
  easing: z.string(),
  delay: z.number(),
  writable: z.boolean(),
  /** Why it can't be written (inline style, Tailwind, a JS library, nowhere certain). */
  reason: z.string().optional(),
});

/** An exit as read (core `MotionExit`): `supported: false` when nothing hides the element where CSS can see it. */
const MotionExitSchema = MotionEnterSchema.extend({ supported: z.boolean(), hiddenClass: z.string().optional() });

/** An effect under the pointer as read (core `MotionHover`); `others`: a colour or shadow changes too. */
const MotionHoverSchema = z.object({ preset: z.enum(["lift", "grow", "shrink", "dim", "custom", "none"]), others: z.boolean() });

/** An entrance or exit to write (core `MotionAnimPatch`). Without a preset, only the timing changes. */
const MotionAnimPatchSchema = z.object({
  preset: z.enum(["fade", "slide-up", "slide-down", "scale", "pop", "custom"]).optional(),
  duration: z.number().min(0).max(60_000),
  easing: z.string().min(1).max(300),
  delay: z.number().min(0).max(60_000).optional(),
});

/** One declaration in a state; `""` removes it on a write. Tailwind state reads are `{ prop: "class", value: <utility> }`. */
const MotionDeclSchema = z.object({ prop: z.string().min(1), value: z.string().max(300) });

const MotionStatesSchema = z.object({
  hover: z.array(MotionDeclSchema).optional(),
  active: z.array(MotionDeclSchema).optional(),
  focusVisible: z.array(MotionDeclSchema).optional(),
});

/** What the element's motion reads as (core `MotionRead`). */
const MotionReadShape = {
  transition: z.array(MotionTransitionSchema),
  states: MotionStatesSchema,
  /** Where it is written, `file:line`. */
  source: z.string(),
  system: z.enum(["css", "css-module", "tailwind", "inline", "library", "none"]),
  writable: z.boolean(),
  /** Why it can't be written (a JS animation library, nowhere certain to write). */
  why: z.string().optional(),
  hover: MotionHoverSchema.optional(),
  /** How it appears. */
  enter: MotionEnterSchema.optional(),
  /** How it leaves. */
  exit: MotionExitSchema.optional(),
};

export const motionReadCommand = defineCommand({
  name: "edit.motion.read",
  group: "edit",
  method: "GET",
  path: "/api/motion",
  summary:
    "How an element appears, leaves, reacts to the pointer and changes, as its source says (CSS, CSS module, Tailwind; Framer Motion and GSAP read-only with `why`). `definition` with a call site as `sel`: one use of that component. `all`: every use.",
  request: z.object({ sel: SourceLocationSchema, definition: SourceLocationSchema.optional(), all: z.literal("1").optional() }),
  response: z.object({ ok: z.literal(true), ...MotionReadShape }),
});

export const motionWriteCommand = defineCommand({
  name: "edit.motion",
  group: "edit",
  method: "POST",
  path: "/api/motion",
  summary:
    "Write an element's entrance, exit, hover effect, transition and state styles into its own styling as one `inspector` step; null takes one away. 422 `library`, `unchanged`, and `no-rule`, `ambiguous`, `unsupported` (with `agent: true`); 404 `not-found`.",
  request: z.object({
    sel: SourceLocationSchema,
    definition: SourceLocationSchema.optional(),
    all: z.boolean().optional(),
    patch: z
      .object({
        transition: z.array(MotionTransitionSchema).max(12).optional(),
        states: MotionStatesSchema.optional(),
        enter: MotionAnimPatchSchema.nullable().optional(),
        exit: MotionAnimPatchSchema.nullable().optional(),
        hover: z.enum(["lift", "grow", "shrink", "dim"]).nullable().optional(),
      })
      .refine((p) => Object.values(p).some((v) => v !== undefined), "send `transition`, `states`, `enter`, `exit` or `hover`"),
    title: DirectTextSchema.optional(),
    direct: DirectTextSchema.optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({ ...WriteReplyShape, motion: z.object(MotionReadShape) }),
});

export const inspectorWriteCommands = [
  styleEditCommand,
  motionReadCommand,
  motionWriteCommand,
  tailwindInfoCommand,
  tailwindEditCommand,
  attrInfoCommand,
  setAttrCommand,
  findTextCommand,
  replaceTextCommand,
  revertPlanCommand,
  revertElementCommand,
  selectionColoursCommand,
] as const;
