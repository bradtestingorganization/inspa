/**
 * Overlay protocol: capture and restore a pinned state (#440; master doc › Canvas screens › E04 Frames › FR-10
 * Pinned state, FR-3 State chip and menu).
 *
 * A pinned state is an open modal, drawer or wizard step the designer saved with ⌘⇧S in Interact mode. The overlay
 * records the clicks and keys since the page loaded; on capture it answers a **recipe** (the route, the fixture or
 * state the frame was showing, and those steps), which the editor stores with the canvas and hands back on restore.
 * The overlay replays it once the app has rendered; a step whose element is gone answers `ok: false`,
 * `reason: "unreachable"` and that step's index, so the frame says "Couldn't reach this state" with Re-record.
 *
 *   capture  UI → app  `inspa:capture-state`  { id }
 *            app → UI  `inspa:state-captured` { id, ok, recipe?, title?, url?, reason? }
 *   restore  UI → app  `inspa:restore-state`  { id, recipe }
 *            app → UI  `inspa:state-restored` { id, ok, reason?, step? }
 *
 * These replace the editor's typed stub (`packages/ui/src/stateRecipe.ts`, #234).
 */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/**
 * Most steps a recipe replays. Equal to `MAX_PIN_STEPS` of the frame-state contract (#330, still open when this
 * landed); that file should import this one rather than keep its own.
 */
export const MAX_RECIPE_STEPS = 8;
/** Largest recipe kept, in bytes of its JSON (UTF-8): a canvas file stays small. */
export const MAX_RECIPE_BYTES = 16 * 1024;

/** The element a step acts on: found again by its stable selector, then checked against its source location. */
export const RecipeTargetSchema = z.object({
  /** A selector that survives re-renders (`[data-testid=…]`, an id, else a short structural path). */
  selector: z.string().min(1).max(512),
  /** The element's `file:line:column` from inspa's source stamp, when it has one. */
  src: z.string().min(1).max(512).nullable(),
  /** Its visible text, trimmed, to tell same-selector elements apart. */
  text: z.string().max(120).optional(),
});
export type RecipeTarget = z.infer<typeof RecipeTargetSchema>;

const ModifiersSchema = z.object({
  alt: z.boolean().optional(),
  ctrl: z.boolean().optional(),
  meta: z.boolean().optional(),
  shift: z.boolean().optional(),
});

/** One recorded interaction: a click on an element, or a key pressed (on the focused element when there was one). */
export const RecipeStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("click"), target: RecipeTargetSchema }),
  z.object({
    action: z.literal("key"),
    /** `KeyboardEvent.key`: `Enter`, `Escape`, `a`. */
    key: z.string().min(1).max(32),
    mods: ModifiersSchema.optional(),
    target: RecipeTargetSchema.nullable(),
  }),
]);
export type RecipeStep = z.infer<typeof RecipeStepSchema>;

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** What the overlay needs to put a state back: where, over which state, and the steps since load. */
export const StateRecipeSchema = z
  .object({
    /** The route the steps start on (path, query and hash), e.g. `/invoices?tab=overdue`. */
    route: z.string().startsWith("/").max(2048),
    /** The fixture or frame state the steps ran over (`default`, `no-invoices`), or null for the app's live data. */
    state: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
      .nullable(),
    steps: z.array(RecipeStepSchema).max(MAX_RECIPE_STEPS),
  })
  .refine((r) => jsonBytes(r) <= MAX_RECIPE_BYTES, { message: `a recipe is at most ${MAX_RECIPE_BYTES} bytes of JSON` });
export type StateRecipe = z.infer<typeof StateRecipeSchema>;

const RequestIdSchema = z.string().min(1).max(128);

/** UI → app: capture the state the app is in now. Answered with `inspa:state-captured` carrying the same `id`. */
export const CaptureStateMessageSchema = z.object({
  type: z.literal("inspa:capture-state"),
  version: VersionSchema,
  id: RequestIdSchema,
});
export type CaptureStateMessage = z.infer<typeof CaptureStateMessageSchema>;

/**
 * App → UI: the captured recipe (`ok: true`), or why there is none (`ok: false`: more steps than a recipe keeps, a
 * recipe over its size). `title` is the open dialog's title, for the name the editor offers; `url` the page's URL.
 */
export const StateCapturedMessageSchema = z
  .object({
    type: z.literal("inspa:state-captured"),
    version: VersionSchema,
    id: RequestIdSchema,
    ok: z.boolean(),
    recipe: StateRecipeSchema.optional(),
    title: z.string().max(120).optional(),
    url: z.string().optional(),
    reason: z.string().max(500).optional(),
  })
  .refine((m) => m.ok === (m.recipe !== undefined), { message: "a capture carries a recipe exactly when it is ok" });
export type StateCapturedMessage = z.infer<typeof StateCapturedMessageSchema>;

/** UI → app: put this recipe's state back (navigate to its route over its state, then replay its steps). */
export const RestoreStateMessageSchema = z.object({
  type: z.literal("inspa:restore-state"),
  version: VersionSchema,
  id: RequestIdSchema,
  recipe: StateRecipeSchema,
});
export type RestoreStateMessage = z.infer<typeof RestoreStateMessageSchema>;

/**
 * Why a restore failed: `unreachable` (a step's element is not on the page, `step` says which), `timeout` (the app
 * never drew the first target), `invalid` (the recipe did not parse).
 */
export const RESTORE_FAILURES = ["unreachable", "timeout", "invalid"] as const;
export const RestoreFailureSchema = z.enum(RESTORE_FAILURES);
export type RestoreFailure = z.infer<typeof RestoreFailureSchema>;

/** App → UI: the restore's outcome for the request `id`. */
export const StateRestoredMessageSchema = z
  .object({
    type: z.literal("inspa:state-restored"),
    version: VersionSchema,
    id: RequestIdSchema,
    ok: z.boolean(),
    reason: RestoreFailureSchema.optional(),
    /** The index of the step that could not run. */
    step: z
      .number()
      .int()
      .min(0)
      .max(MAX_RECIPE_STEPS - 1)
      .optional(),
  })
  .refine((m) => m.ok === (m.reason === undefined), { message: "a failed restore says why, and only a failed one" })
  .refine((m) => m.step === undefined || m.reason === "unreachable", { message: "only an unreachable step has an index" });
export type StateRestoredMessage = z.infer<typeof StateRestoredMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const StateRecipeToUiMessageSchema = z.discriminatedUnion("type", [StateCapturedMessageSchema, StateRestoredMessageSchema]);
export type StateRecipeToUiMessage = z.infer<typeof StateRecipeToUiMessageSchema>;
export const StateRecipeToOverlayMessageSchema = z.discriminatedUnion("type", [CaptureStateMessageSchema, RestoreStateMessageSchema]);
export type StateRecipeToOverlayMessage = z.infer<typeof StateRecipeToOverlayMessageSchema>;
