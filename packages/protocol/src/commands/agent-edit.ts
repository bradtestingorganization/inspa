/**
 * Commands: the agent edit, the one that runs the coding agent on a prompt (cli `edit-api.ts`, `prototypes.ts`,
 * `api.ts` `postEditPlan`, `routes/direct-support.ts`). Plan first, run the edit, stop it, make a new screen, tell
 * the edit its hot reload was seen, and ask beforehand whether Inspa could write a change itself.
 *
 * - `POST /api/edit` and `POST /api/prototypes` answer in one of two ways, by the `Accept` header. Anything but
 *   `application/x-ndjson`: they wait and answer one JSON object, the `response` here ({@link EditReplySchema}), or a
 *   failure ({@link EditFailureSchema}: 400 `invalid-request`, 409 `busy`, 422 `token-refused`, 499 `cancelled`,
 *   504 `timeout`, 500, 403 `out-of-scope`). With `Accept: application/x-ndjson` they answer 200 and a stream, one JSON
 *   object per line ({@link EditStreamLineSchema}): `thread` first, `prototype` next for a new screen, then the edit's
 *   events (core `EditEvent`), ending with `done` or `error`. Closing the stream does not stop the edit:
 *   `POST /api/edit/cancel` does. A request refused before the edit starts answers its JSON failure in both modes.
 * - `POST /api/edit-plan` runs the planner only (no file changes); it shares the variants routes' busy flag
 *   (409 `{ error }`) and answers 422 when the agent's plan can't be read.
 * - `GET /api/direct-support` runs in an edit-request context, so a stale `src` answers 409 `stale-source`.
 * - `POST /api/prototypes { slug }` writes one more take of that screen draft (#138); `POST /api/prototypes/pick`
 *   records which take won, and no agent runs for it.
 *
 * Deliberately stricter than the routes (as in `shapes.ts`): a `route` or `view` the route would drop, a `fresh` or
 * `replaces` of the wrong type, a mark of an unknown shape and a sketch box out of range are refused here; the routes
 * ignore them. `n` of a drawn mark is optional, since the route numbers the marks itself. What a schema can't know is
 * refused by the route alone: an image `ref` to a thread entry that is gone, a token that already exists.
 *
 * Schemas, plus the few types other packages infer from them (`EditEvent`, `EditDoneEvent`, `EditErrorEvent`: core's
 * `EditEvent` is this type, #1771; `EditStreamItem`). `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { ReviewAskSchema } from "./reviews.js";
import { PrototypeDocSchema } from "./prototype-doc.js";
import { base64Of } from "../base64.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { SessionStepTimingSchema } from "./session.js";
import { BehaviourChangeSchema } from "../history.js";
import { FrameStateIdSchema } from "../frame-state-id.js";
import {
  DesignFindingSchema,
  DraftImportWarningSchema,
  EditTargetSchema,
  ElementSelectionSchema,
  FileDiffSchema,
  OpenPlanItemSchema,
  PageRouteSchema,
  ReadyContextSchema,
  SourceLocationSchema,
} from "./shapes.js";
import { ChatIdSchema, NeedsApprovalSchema, ReachSchema, RunFailureSchema, RunIdSchema, RunLeashSchema } from "./runs.js";
import { StepCheckSchema } from "../check.js";
import { DrawingAnswerSchema } from "../drawing.js";
import { NewTokenSchema } from "./tokens.js";
import { ApprovedEditPlanSchema } from "./variants.js";

// ── what an edit request carries ──

/** At most this many elements in one multi-selection edit, the primary included (core `MAX_SELECTED`). */
const MAX_SELECTED = 20;
/** Reference images per prompt, and the size of each one decoded (core `MAX_EDIT_IMAGES`, `MAX_EDIT_IMAGE_BYTES`). */
const MAX_EDIT_IMAGES = 4;
const MAX_EDIT_IMAGE_BYTES = 4 * 1024 * 1024;
/** A dropped asset's size, decoded (core `MAX_ASSET_BYTES`). */
const MAX_ASSET_BYTES = 2 * 1024 * 1024;
/** Drawn marks per edit (cli `MAX_DRAWN_MARKS`) and numbered boxes per sketch (cli `MAX_SKETCH_BLOCKS`). */
export const MAX_DRAWN_MARKS = 20;
const MAX_SKETCH_BLOCKS = 200;

/** A reference image's own type (core `EDIT_IMAGE_TYPES`). */
const EditImageTypeSchema = z.enum(["image/png", "image/jpeg", "image/webp"]);

/** A reference image's bytes, as an edit sends them. */
const EditImageBytesSchema = z.object({
  mediaType: EditImageTypeSchema,
  data: base64Of(MAX_EDIT_IMAGE_BYTES),
  /** Kept to 200 characters. */
  name: z.string().optional(),
});

/** A reference image: its bytes, or `ref`, an earlier thread entry's image sent again (`t3/0`: entry 3, image 0). */
export const EditImageSchema = z.union([z.object({ ref: z.string().regex(/^t\d+\/\d+$/) }), EditImageBytesSchema]);

/** A dropped icon or image ("Use here"): written into the assets folder under a new name as part of the edit. */
export const EditAssetSchema = z.object({
  /** The file's own name; only used to name the new file. */
  name: z.string().optional(),
  mediaType: z.enum(["image/svg+xml", "image/png", "image/jpeg", "image/webp"]),
  data: base64Of(MAX_ASSET_BYTES),
});

/** One mark the designer drew on the page (core `DrawnMark`), with the element under it. */
export const DrawnMarkSchema = z.object({
  n: z.number().int().positive().optional(),
  kind: z.enum(["pen", "box", "arrow", "note"]),
  /** A note's text; spaces are collapsed and it is cut to 300 characters. */
  text: z.string().optional(),
  /** The element under the mark: `file:line[:col]`. */
  src: z
    .string()
    .max(1000)
    .regex(/^[^:]+:\d+(:\d+)?$/)
    .optional(),
  component: z.string().max(100).optional(),
  tag: z.string().max(40).optional(),
  /** The mark's box on the annotated screenshot, CSS px. */
  rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
});

/**
 * The most other states of the run's frame an edit names for the check pass to render (RN-11 › Render; the daemon
 * renders at most 4 views in all, so more would never be looked at).
 */
const MAX_EDIT_VIEW_STATES = 4;

/**
 * The most other screens Used on (IN-11) names for the check pass to render (RN-11 › Render: "plus any screen Used on
 * names"; the daemon renders at most 4 views in all, the run's own frame first).
 */
const MAX_EDIT_VIEW_USED_ON = 3;

/** A same-origin path (`/clients?tab=2`): not `//host`, `/\host`, a full URL or a control character. */
const EditViewRouteSchema = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])/)
  .refine((s) => ![...s].some((c) => c.charCodeAt(0) < 0x20), "no control characters");

/**
 * The designer's frame (the step's shots are taken at it): its size in CSS px and the theme forced in it. `state`:
 * the frame state it shows (`empty`; none for the app's own data), and `states`: the frame's other states on the
 * canvas. The check pass (RN-11 › Render, #444) renders the step in each of them; a pinned state (`pin-…`) by
 * replaying its recipe from the canvas workspace. `usedOn`: the routes of the other canvas screens the selection's component is on (Used on, IN-11: the
 * editor's `usedOn()`); the check pass renders the step on each of them too.
 */
const EditViewSchema = z.object({
  width: z.number().min(100).max(4000),
  height: z.number().min(100).max(4000),
  theme: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  state: FrameStateIdSchema.optional(),
  states: z.array(FrameStateIdSchema).max(MAX_EDIT_VIEW_STATES).optional(),
  usedOn: z.array(EditViewRouteSchema).max(MAX_EDIT_VIEW_USED_ON).optional(),
});

/**
 * Make token: the token an edit writes to the tokens file first, held to core `parseNewToken`'s rules (the routes trim
 * the name and the value): `--`, a letter or digit, then up to 62 more letters, digits, `-` or `_`; a value of at most 200 characters with no
 * `;`, braces, line break or comment.
 */
const EditNewTokenSchema = NewTokenSchema.extend({
  name: z
    .string()
    .trim()
    .regex(/^--[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/),
  value: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((v) => !/[;{}\n\r]|\/\*|\*\//.test(v), "no ; { } line breaks or comments"),
});

/** What the designer asks for: not blank. The route trims it. */
const PromptSchema = z.string().refine((s) => s.trim() !== "", "a prompt");

// ── what an edit answers ──

/** Why an edit failed (core `EditErrorReason`). */
export const EditErrorReasonSchema = z.enum(["busy", "timeout", "cancelled", "invalid-request", "context-failed", "agent-failed", "git-failed"]);

/** What the agent run cost, as the provider reported it (core `AgentUsage`); a field it didn't report is absent. */
export const AgentUsageSchema = z.object({
  /** `claude`, `openai`, `cursor`, `fake` (`a+b` for a sum of runs). */
  provider: z.string(),
  model: z.string().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  /** Dollars, only when the provider reports it. */
  costUsd: z.number().optional(),
});

/** What one call of a multi-file multi-selection did (core `EditGroupResult`). */
export const EditGroupResultSchema = z.object({
  file: z.string(),
  elements: z.number(),
  ok: z.boolean(),
  /** Its files in the step: empty for a failed call, whose changes were put back. */
  changed: z.array(z.string()),
  summary: z.string().optional(),
  error: z.string().optional(),
  durationMs: z.number(),
});

/** Files the agent changed outside the designer scope: put back (not in `files`), or kept because they couldn't be. */
const OutOfScopeSchema = z.object({ reverted: z.array(z.string()), kept: z.array(z.string()) });

/** A new screen: its slug, its file (`inspa/drafts/<slug>/A.tsx`) and where the dev server shows it. */
export const PrototypeInfoSchema = z.object({
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
  file: z.string(),
  /** `/__inspa/proto/<slug>`. */
  route: z.string(),
  /** Its takes' letters, A first (#138); ×3 adds B and C beside A. */
  takes: z.array(z.string().regex(/^[A-Z]$/)).optional(),
  /** The picked take's letter, when one is picked. */
  picked: z
    .string()
    .regex(/^[A-Z]$/)
    .optional(),
  /** Its steps and links. */
  doc: PrototypeDocSchema.optional(),
});

/** One progress event of the agent, passed through (core `AgentEvent`). */
export const AgentEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), message: z.string() }),
  z.object({ type: z.literal("text"), message: z.string() }),
  z.object({ type: z.literal("tool"), message: z.string(), tool: z.string() }),
  z.object({ type: z.literal("file-changed"), message: z.string(), file: z.string() }),
]);

const DoneEventShape = {
  type: z.literal("done"),
  jobId: z.string(),
  files: z.array(z.string()),
  diffs: z.array(FileDiffSchema).optional(),
  /** Off-system values the edit added: `[]` is on-system, absent when the check couldn't run. */
  findings: z.array(DesignFindingSchema).optional(),
  /** Visual only (#239): the change touches logic; absent for a visual one. */
  behaviourChange: BehaviourChangeSchema.optional(),
  summary: z.string(),
  /** Files an agent that can't announce its writes also changed outside the selected element. */
  alsoChanged: z.array(z.string()).optional(),
  headline: z.string().optional(),
  outOfScope: OutOfScopeSchema.optional(),
  usage: AgentUsageSchema.optional(),
  /**
   * Credit (#141): the adapter that ran (`claude`, `openai`, `cursor`, `fake`) and the model it ran on (the provider's
   * report first, else the one it was asked for). The session adds the person to the step.
   */
  author: z.object({ agent: z.string(), model: z.string().optional() }).optional(),
  timing: SessionStepTimingSchema.optional(),
  /** The scoped run was retried as the open task. */
  widened: z.boolean().optional(),
  groups: z.array(EditGroupResultSchema).optional(),
  /** With `groups`: at least one call failed. */
  partial: z.boolean().optional(),
  /** Ask first: the step did not land; it is held for approval (`runs.approve` / `runs.reject`). */
  needsApproval: NeedsApprovalSchema.optional(),
  /** Every page the change shows on, as far as the code tells. */
  pages: z.array(z.string()).optional(),
  /** The History step the change landed as. */
  step: z.number().int().positive().optional(),
  /** The check pass (#444): what the step lands with, when it ran. */
  check: StepCheckSchema.optional(),
  /** A new screen's or a draft's edit whose draft now crosses the import boundary (#392, cli edit-api); absent when clean. */
  draftImports: DraftImportWarningSchema.optional(),
  durationMs: z.number(),
};

const EditEventSchemas = [
  z.object({
    type: z.literal("started"),
    jobId: z.string(),
    /** The project root, absolute. */
    root: z.string(),
    selection: ElementSelectionSchema,
    prompt: z.string(),
    /** The adapter's name. */
    agent: z.string(),
    at: z.string(),
  }),
  z.object({
    /**
     * An open run's plan (#1133), its first step after `started`: the screens it will change (`*` for every screen) and
     * one line per file. The edit that follows writes only these files and their stylesheets, unless it asks for a wider search.
     */
    type: z.literal("plan"),
    jobId: z.string(),
    screens: z.array(z.string()),
    items: z.array(OpenPlanItemSchema).min(1),
  }),
  /** The request was about the drawing in it: a new drawing for the canvas, and no file changes. */
  z.object({ type: z.literal("drawing"), jobId: z.string(), drawing: DrawingAnswerSchema }),
  z.object({
    type: z.literal("context"),
    jobId: z.string(),
    /** `<InvoiceTable> src/billing/InvoiceTable.tsx:42 · 12 tokens`. */
    summary: z.string(),
    /** What the agent was given (core `EditContext`). */
    context: ReadyContextSchema,
    /** The saved project context (`inspa/context/`) the run was told about, root-relative. */
    used: z.array(z.string()).optional(),
    /** A screen run (#1138, SR-2): the files it may edit (the screen's page, its exclusive imports and their stylesheets). */
    scope: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal("agent-output"),
    jobId: z.string(),
    event: AgentEventSchema,
    /** A multi-file multi-selection: which of the calls said it. */
    group: z.object({ index: z.number(), file: z.string() }).optional(),
  }),
  z.object({
    /** A multi-file multi-selection runs as one agent call per file: each is `queued` up front, then runs and ends. */
    type: z.literal("group"),
    jobId: z.string(),
    index: z.number(),
    of: z.number(),
    file: z.string(),
    elements: z.number(),
    state: z.enum(["queued", "running", "done", "failed"]),
    message: z.string().optional(),
  }),
  z.object({ type: z.literal("files-changed"), jobId: z.string(), files: z.array(z.string()) }),
] as const;

const ErrorEventSchema = z.object({
  type: z.literal("error"),
  jobId: z.string(),
  reason: EditErrorReasonSchema,
  message: z.string(),
  /** With `agent-failed`: what kind of failure, when the adapter could tell (core `AgentErrorKind`). */
  agentErrorKind: z.enum(["not-installed", "auth", "no-credit", "rate-limited", "model-unavailable", "offline", "other"]).optional(),
  /** A one-line fix the UI shows. */
  hint: z.string().optional(),
  /** Files changed before it failed. */
  files: z.array(z.string()),
  /**
   * RN-10: the agent's step was held back (on `failure.ref`) and its files put back, so the session never moves onto
   * broken code. Absent when nothing was held back (it changed nothing, it was cancelled, or a file could not be put back).
   */
  failure: RunFailureSchema.optional(),
  durationMs: z.number(),
});

/** One event of an edit job as core `runEdit` yields it. */
export const EditEventSchema = z.discriminatedUnion("type", [...EditEventSchemas, z.object(DoneEventShape), ErrorEventSchema]);

/** One event of an edit job (core `EditEvent` is this type: one schema, no hand-kept copy, #1771). */
export type EditEvent = z.infer<typeof EditEventSchema>;
/** The last event of an edit that ran to the end. */
export type EditDoneEvent = Extract<EditEvent, { type: "done" }>;
/** The last event of an edit that failed. */
export type EditErrorEvent = z.infer<typeof ErrorEventSchema>;

/** One line of the NDJSON answer: the thread entry's id first, then a new screen's prototype, then the edit's events. */
export const EditStreamLineSchema = z.discriminatedUnion("type", [
  /** `chat`: the chat the message went to. */
  z.object({ type: z.literal("thread"), id: z.string(), chat: ChatIdSchema.optional() }),
  PrototypeInfoSchema.extend({ type: z.literal("prototype") }),
  ...EditEventSchemas,
  /** `history`: how many earlier steps the agent was given. */
  z.object({ ...DoneEventShape, history: z.number() }),
  ErrorEventSchema,
]);

/** One item of an edit's stream: an event as core `runEdit` yields it, or a line of the NDJSON answer. */
export type EditStreamItem = z.infer<typeof EditEventSchema> | z.infer<typeof EditStreamLineSchema>;

/** The JSON answer of an edit that ran to the end. */
export const EditReplySchema = z.object({
  ok: z.literal(true),
  jobId: z.string(),
  /** The agent's summary. */
  message: z.string(),
  headline: z.string().optional(),
  files: z.array(z.string()),
  diffs: z.array(FileDiffSchema).optional(),
  findings: z.array(DesignFindingSchema).optional(),
  outOfScope: OutOfScopeSchema.optional(),
  groups: z.array(EditGroupResultSchema).optional(),
  partial: z.literal(true).optional(),
  /** Ask first: the step did not land; it is held for approval (`runs.approve` / `runs.reject`). */
  needsApproval: NeedsApprovalSchema.optional(),
  /** As on the stream's `done` line: the check pass (#444), when it ran. */
  check: StepCheckSchema.optional(),
  durationMs: z.number(),
  /** How many earlier steps the agent was given. */
  history: z.number(),
  /** The thread entry, and the chat it is in. */
  thread: z.string(),
  chat: ChatIdSchema.optional(),
  prototype: PrototypeInfoSchema.optional(),
  /** As on the stream's `done` line: the draft crosses the import boundary (#392); absent when clean. */
  draftImports: DraftImportWarningSchema.optional(),
});

/** The JSON answer of an edit that failed or was refused. Refused before it started: no `jobId`, `files` or `thread`. */
export const EditFailureSchema = z.object({
  ok: z.literal(false),
  error: z.string(),
  /** An {@link EditErrorReasonSchema} value, `token-refused`, or a scope refusal (`out-of-scope`). */
  reason: z.string().optional(),
  jobId: z.string().optional(),
  files: z.array(z.string()).optional(),
  thread: z.string().optional(),
});

// ── the commands ──

export const editPlanCommand = defineCommand({
  name: "edit.plan",
  group: "edit",
  method: "POST",
  path: "/api/edit-plan",
  summary:
    "Plan first: the agent reads the code and proposes numbered steps, the files, components and tokens it would touch, and up to 3 questions. Changes no file.",
  request: z
    .object({
      prompt: PromptSchema,
      selection: ElementSelectionSchema.optional(),
      context: ReadyContextSchema.optional(),
      /**
       * Plan first with nothing selected (#1308, OP-3): `open`, and no selection or context. The plan is the open run's
       * plan step alone (screens and files); approve by sending `plan` with its `files` to `POST /api/edit`, same target.
       */
      target: EditTargetSchema.optional(),
      /** Read and checked as for variants (1 to 26), not used. */
      n: z.number().int().min(1).max(26).optional(),
    })
    .refine((r) => r.selection !== undefined || r.context !== undefined || r.target?.kind === "open", "a selection, a context, or target kind open"),
  response: z.object({
    plan: z.object({
      /** At most 12, each one line. */
      steps: z.array(z.string()).min(1),
      files: z.array(z.string()),
      components: z.array(z.string()),
      tokens: z.array(z.string()),
      /** At most 3. */
      questions: z.array(z.string()),
      /** An open target's plan (#1308): each file it will change, for which screen (`*`: every one) and why. */
      open: z.object({ items: z.array(OpenPlanItemSchema).min(1) }).optional(),
    }),
  }),
});

export const runEditCommand = defineCommand({
  name: "edit.run",
  group: "edit",
  method: "POST",
  path: "/api/edit",
  summary:
    "Run the agent on a prompt for the selected element (and the rest of a multi-selection), as one session step and one Undo. JSON answer, or an NDJSON stream of progress with `Accept: application/x-ndjson`.",
  request: z
    .object({
      /** Absent only for an open run (`target: { kind: "open" }`, #1133). */
      selection: ElementSelectionSchema.refine((s) => (s.also?.length ?? 0) <= MAX_SELECTED - 1, `at most ${MAX_SELECTED} elements`).optional(),
      /** `open`: nothing is selected and the agent finds what to change (#1133). */
      target: EditTargetSchema.optional(),
      prompt: PromptSchema,
      /** Forget the earlier steps first ("start fresh"): the agent gets no history. */
      fresh: z.boolean().optional(),
      /** RN-10 (#443): when the agent's step fails, send it back once with the error before the failure card shows. */
      oneFix: z.boolean().optional(),
      /**
       * The agent works in its own copy of the app, beside whatever else is going, and its change lands when it is done.
       * 409 `busy` when as many as are allowed work already. Ignored where a copy can't be made: a prototype's own page,
       * the fix of a held step, or a project with no history yet.
       */
      background: z.boolean().optional(),
      /** The chat this message goes to; the agent gets that chat's earlier messages. Default: the design's most recent chat. */
      chat: ChatIdSchema.optional(),
      /** "Edit and rerun": the thread entry this one replaces. */
      replaces: z.string().max(64).optional(),
      images: z.array(EditImageSchema).max(MAX_EDIT_IMAGES).optional(),
      asset: EditAssetSchema.optional(),
      route: PageRouteSchema.optional(),
      /** Make token: a token the edit writes to the tokens file first (422 `token-refused` for a duplicate). */
      token: EditNewTokenSchema.optional(),
      marks: z.array(DrawnMarkSchema).max(MAX_DRAWN_MARKS).nullable().optional(),
      /** The plan the designer approved after `POST /api/edit-plan`. */
      plan: ApprovedEditPlanSchema.optional(),
      view: EditViewSchema.optional(),
      /**
       * RN-10 `fix`: the failed run whose held step this edit starts from. Only after `runs.resolve` picked `fix` on that
       * run's failure card, and once (409 `not-fixed` otherwise).
       */
      fromHeldStep: RunIdSchema.optional(),
      /** CM-3e (#1009): this run's leash, over the project's controls for this run only (never saved). Ignored on a guest's run. */
      mode: RunLeashSchema.optional(),
      /** What a change to a shared part may reach. Left out, one is held until the person says. */
      reach: ReachSchema.optional(),
      /** The pull request comment the message asks to fix. One on a line of a file is where the run starts. */
      review: ReviewAskSchema.optional(),
    })
    .refine((r) => r.selection !== undefined || r.target?.kind === "open", "a selection, or target kind open"),
  response: EditReplySchema,
});

export const cancelEditCommand = defineCommand({
  name: "edit.cancel",
  group: "edit",
  method: "POST",
  path: "/api/edit/cancel",
  summary: "Stop the running edit (or the one being set up). `cancelled` is its job id, or null when none had started.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), cancelled: z.string().nullable() }),
});

export const listPrototypesCommand = defineCommand({
  name: "edit.prototypes",
  group: "edit",
  method: "GET",
  path: "/api/prototypes",
  summary: "The new screens made with Inspa, by slug, each with where the handoff would put it in the app by default.",
  request: NoRequestSchema,
  response: z.object({
    prototypes: z.array(PrototypeInfoSchema.extend({ promote: z.object({ file: z.string(), route: z.string() }) })),
  }),
});

/** One numbered box of a sketch: its number on the picture, its label, and where it is in % of the sketch. */
const SketchBlockSchema = z.object({
  n: z.number().int().positive(),
  /** Kept to 300 characters. */
  label: z.string().optional(),
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  w: z.number().min(0).max(100),
  h: z.number().min(0).max(100),
});

export const newPrototypeCommand = defineCommand({
  name: "edit.newPrototype",
  group: "edit",
  method: "POST",
  path: "/api/prototypes",
  summary:
    "New screen: write a placeholder page under `inspa/drafts/` and run the agent on it to build the described screen (from a sketch, with `sketch`). Answers as `POST /api/edit`, with the prototype.",
  request: z.object({
    prompt: PromptSchema,
    /** The slug comes from it; default the prompt's first words. Kept to 80 characters. */
    name: z.string().optional(),
    /**
     * More takes (#138): an existing screen draft's slug. The run writes that draft's next take (`B.tsx`, then `C.tsx`...)
     * from this prompt instead of a new screen; 422 `not-found` (no such screen) or `full` (past take Z).
     */
    slug: z.string().optional(),
    /** Keep changing: the prototype this message is about. Its screens, steps and links change; the app doesn't. */
    change: z.string().optional(),
    /** The page it is about: a new prototype starts there. */
    over: z.string().optional(),
    /** What was attached to the message, and drawn over the pages. */
    images: z.array(EditImageBytesSchema).max(MAX_EDIT_IMAGES).optional(),
    marks: z.array(DrawnMarkSchema).max(MAX_DRAWN_MARKS).optional(),
    /** The chat this message goes to, as for `POST /api/edit`. */
    chat: ChatIdSchema.optional(),
    /** Build from a sketch: the drawing, checked as a reference image, and its numbered boxes. */
    sketch: EditImageBytesSchema.extend({ blocks: z.array(SketchBlockSchema).max(MAX_SKETCH_BLOCKS).optional() }).optional(),
  }),
  response: EditReplySchema.extend({ prototype: PrototypeInfoSchema }),
});

/** A take of a screen draft: one capital letter (core `isTakeLetter`). */
const TakeLetterSchema = z.string().regex(/^[A-Z]$/, "one capital letter, A to Z");

export const pickPrototypeTakeCommand = defineCommand({
  name: "edit.pickPrototypeTake",
  group: "edit",
  method: "POST",
  path: "/api/prototypes/pick",
  summary:
    "Pick take `take` of screen draft `slug` (#138), as one session step: its intent.md says `status: picked <take>` and the other takes are marked rejected (with `rejected`'s reasons where given); every take's file stays. 400 `invalid-request`, 422 `not-found` (no such screen) or `no-take`, 409 `busy`.",
  request: z.object({
    slug: z.string().min(1),
    take: TakeLetterSchema,
    /** Why this take won. Trimmed, kept to 300 characters. */
    why: z.string().optional(),
    /** Why each other take lost, by letter. Each trimmed, kept to 300 characters. */
    rejected: z.record(TakeLetterSchema, z.string()).optional(),
    /** What the pick was judged on (RN-13, #657): written to intent.md's `criteria:`. At most 12. */
    criteria: z.array(z.string()).max(12).optional(),
    /** The votes, each with an optional reason (E15 › RN-13 "A vote", #657): written to `## Votes`. At most 100. */
    votes: z
      .array(z.object({ letter: TakeLetterSchema, who: z.string().optional(), reason: z.string().optional() }))
      .max(100)
      .optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    slug: z.string(),
    take: TakeLetterSchema,
    /** The draft's takes, all still on disk. */
    takes: z.array(TakeLetterSchema),
    /** `inspa/drafts/<slug>/intent.md`. */
    files: z.array(z.string()),
    /** The step's line in History. */
    message: z.string(),
    step: z.number().int().optional(),
  }),
});

export const reloadSeenCommand = defineCommand({
  name: "edit.reloaded",
  group: "edit",
  method: "POST",
  path: "/api/timing/reloaded",
  summary: "The UI saw the app hot-reload: it counts for the last edit's timing (the server's own clock is the time). `recorded` once it is on the step.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), recorded: z.boolean() }),
});

/** Which write a direct edit makes: Tailwind classes in a Tailwind project, else the element's CSS rule. */
const DirectViaSchema = z.enum(["tailwind", "css-rule"]);

export const directSupportCommand = defineCommand({
  name: "edit.directSupport",
  group: "edit",
  method: "GET",
  path: "/api/direct-support",
  summary:
    "Whether Inspa can write a change to this element itself or only the agent can, asked before the designer types: the refusal the direct edit would give, or `direct: null` when the element can't be read.",
  request: z.object({ src: SourceLocationSchema }),
  response: z.union([
    z.object({ direct: z.literal(true), via: DirectViaSchema }),
    z.object({ direct: z.literal(false), via: DirectViaSchema, reason: z.string(), why: z.string() }),
    z.object({ direct: z.null(), via: DirectViaSchema }),
  ]),
});

/** The agent edit's commands, for `COMMANDS`. */
export const agentEditCommands = [
  editPlanCommand,
  runEditCommand,
  cancelEditCommand,
  listPrototypesCommand,
  newPrototypeCommand,
  pickPrototypeTakeCommand,
  reloadSeenCommand,
  directSupportCommand,
];
