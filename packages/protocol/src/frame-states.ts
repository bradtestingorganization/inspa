/**
 * Per-frame states (#314, #440; master doc › Canvas screens › E04 Frames › FR-3 State chip and menu, FR-10 Pinned
 * state; IDs from E02 Inventory): each frame on the canvas reports its own states, so its state chip ("Data 6") can
 * show the one it shows and how many there are, and its menu can switch them one frame at a time. This replaces the
 * one global Data / Empty / Error switch (`useDataStates`, #291).
 *
 * Where a state comes from (`FrameStateSource`):
 * - `live`: the app's own data, nothing replayed.
 * - `fixtures`: one fixtures file (`inspa/fixtures/<name>.json`, #242) replayed for this frame only. Its kind
 *   (Data, Empty, Loading or Error) is read from its fixtures (`fixturesStateKind` in `@inspa/core`).
 * - `declared`: a data state the app declared itself (`inspa({ dataStates })`, #291), shown with its query value.
 * - `held`: the app's requests held (#307): `loading` keeps them pending, `error` answers them with a failure, `not-found`
 *   and `no-access` with a 404 or a 403 (listed only when the app's code tells those apart and the page looks different). The
 *   frame loads with the overlay's request hold (`__inspa_requests`), as the editor's Loading and Request error rows do.
 * - A `fixtures` state is also one of the project's saved state folders (`inspa/fixtures/<name>/`, DA-7), Signed out
 *   among them: answered from that folder through the frame URL's `__inspa_state`.
 * - `pinned`: an open modal, drawer or wizard step the designer pinned with ⌘⇧S (FR-10), reopened by replaying its
 *   recipe (the route, the state it ran over, the clicks and keys since load: `StateRecipeSchema`) over a base state.
 *
 * A pinned state that can't be reached (its base state is gone, or its replay failed) stays in the report with
 * `reachable: false` and the reason, so the editor shows "Couldn't reach this state" with Re-record instead of
 * losing the pin.
 *
 * This file is the contract only. How a frame's report is built (a fixtures file's kind, the order, the names) is
 * engine policy: `frameStatesFromFixtures` in `@inspa/core`, served by the daemon's `frames.states` route.
 *
 * The commands are served by the daemon's `frame-states-api.ts` (routes in `commands/frames.ts`, in `COMMANDS`); a pin
 * or unpin also sends `frames.states.changed` on the event socket with the frame's whole report.
 */

import { z } from "zod";
import { FrameStateIdSchema, MAX_PIN_STEPS } from "./frame-state-id.js";
import { FixturesNameSchema } from "./fixtures.js";
import { RESTORE_FAILURES, StateRecipeSchema } from "./overlay/state-recipe.js";

export { FrameStateIdSchema, MAX_PIN_STEPS };

/**
 * The kinds the state menu and the Screens list tell apart (E04's menu: Data, Empty, Loading and Error from
 * fixtures; modal and drawer for pinned states).
 */
export const FRAME_STATE_KINDS = ["data", "empty", "loading", "error", "modal", "drawer"] as const;
export const FrameStateKindSchema = z.enum(FRAME_STATE_KINDS);
export type FrameStateKind = z.infer<typeof FrameStateKindSchema>;

/** The kinds a pinned state has, and only a pinned state has. */
export const PINNED_STATE_KINDS = ["modal", "drawer"] as const;
export const PinnedStateKindSchema = z.enum(PINNED_STATE_KINDS);
export type PinnedStateKind = z.infer<typeof PinnedStateKindSchema>;
/** Whether a kind is a pinned one (modal or drawer). */
export function isPinnedStateKind(kind: FrameStateKind): kind is PinnedStateKind {
  return (PINNED_STATE_KINDS as readonly string[]).includes(kind);
}

/** Most states one frame keeps (the header's switcher stays one short row). */
export const MAX_FRAME_STATES = 24;

/** A frame id: the canvas screen's id. */
export const FrameIdSchema = z.string().min(1).max(128);
/** The name in the header: "Data", "Empty", "New invoice modal". One line. */
export const FrameStateNameSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^\n\r]*$/);

export const FrameStateSourceSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("live") }),
  z.object({ from: z.literal("fixtures"), name: FixturesNameSchema }),
  z.object({ from: z.literal("declared"), query: z.string().regex(/^[\w.-]{1,64}$/), value: z.string().regex(/^[\w.-]{1,64}$/) }),
  z.object({ from: z.literal("held"), mode: z.enum(["loading", "error", "not-found", "no-access"]) }),
  z.object({
    from: z.literal("pinned"),
    /** The state the modal or drawer opens over: a state of the same frame that is not itself pinned. */
    base: FrameStateIdSchema,
    /** What the overlay replays to reopen it (FR-10): the route, the state it ran over, the clicks and keys. */
    recipe: StateRecipeSchema,
  }),
]);
export type FrameStateSource = z.infer<typeof FrameStateSourceSchema>;

/**
 * Why a pinned state can't be reached: `missing-base` (the state it opens over is gone, e.g. its fixtures file was
 * deleted), or the overlay's restore failure (`unreachable` with the step, `timeout`, `invalid`).
 */
export const UNREACHABLE_REASONS = ["missing-base", ...RESTORE_FAILURES] as const;
export const UnreachableReasonSchema = z.enum(UNREACHABLE_REASONS);
export type UnreachableReason = z.infer<typeof UnreachableReasonSchema>;

/** A state thumbnail's size in px: 2× of the state menu's 132 × 90 box (FR-3, #1456). */
export const FRAME_STATE_THUMB_WIDTH = 264;
export const FRAME_STATE_THUMB_HEIGHT = 180;

/** What a page shows in a state it has no look for: the normal page, nothing at all, or what it shows while loading or empty. */
export const FRAME_STATE_MISSING = ["normal", "blank", "loading", "empty"] as const;
export type FrameStateMissing = (typeof FRAME_STATE_MISSING)[number];

export const FrameStateSchema = z
  .object({
    id: FrameStateIdSchema,
    name: FrameStateNameSchema,
    kind: FrameStateKindSchema,
    source: FrameStateSourceSchema,
    /** Absent: reachable. `false`: the frame says "Couldn't reach this state" with Re-record. Pinned states only. */
    reachable: z.literal(false).optional(),
    reason: UnreachableReasonSchema.optional(),
    /** With `reason: "unreachable"`: the recipe step whose element was gone. */
    step: z
      .number()
      .int()
      .min(0)
      .max(MAX_PIN_STEPS - 1)
      .optional(),
    /**
     * A picture of the frame in this state (FR-3 state menu, #1456): a daemon URL for an `<img>`
     * (`/api/frames/<frame>/states/<state>/thumb.png?v=<build>`), a PNG of {@link FRAME_STATE_THUMB_WIDTH} ×
     * {@link FRAME_STATE_THUMB_HEIGHT} (2× of the menu's 132 × 90 box). Absent: not rendered yet, never made up. Its
     * `v` changes when an edit lands on the frame's page, so a new picture is a new URL.
     */
    thumbnail: z
      .string()
      .max(512)
      .regex(/^\/api\/frames\/[^\s]+\/thumb\.png(\?[^\s]*)?$/)
      .optional(),
    /** The page can be in this state but has no look of its own for it: what it shows instead, read from its picture. */
    missing: z.enum(FRAME_STATE_MISSING).optional(),
  })
  .refine((s) => isPinnedStateKind(s.kind) === (s.source.from === "pinned"), {
    message: "a modal or drawer state is pinned, and a pinned state is a modal or drawer",
  })
  .refine((s) => (s.reachable === false) === (s.reason !== undefined), {
    message: "an unreachable state says why, and only an unreachable one has a reason",
  })
  .refine((s) => s.reachable === undefined || s.source.from === "pinned", { message: "only a pinned state can be unreachable" })
  .refine((s) => (s.step !== undefined) === (s.reason === "unreachable"), {
    message: "an unreachable replay says which step, and only it has a step index",
  });
export type FrameState = z.infer<typeof FrameStateSchema>;

/** What one frame reports: its states in menu order and the one it shows. The chip's count is `states.length`. */
export const FrameStatesSchema = z
  .object({
    frameId: FrameIdSchema,
    route: z.string().startsWith("/"),
    states: z.array(FrameStateSchema).min(1).max(MAX_FRAME_STATES),
    current: FrameStateIdSchema,
    /** Whether the page asks for data when it loads. Absent: it was never loaded. */
    loads: z.boolean().optional(),
    /** The list may still change: which states the page has is read from their pictures, and some aren't taken yet. */
    pending: z.literal(true).optional(),
  })
  .superRefine((f, ctx) => {
    const ids = f.states.map((s) => s.id);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "state ids repeat", path: ["states"] });
    if (!ids.includes(f.current)) ctx.addIssue({ code: "custom", message: "current is not one of the states", path: ["current"] });
    for (const [i, s] of f.states.entries()) {
      if (s.source.from !== "pinned") continue;
      const baseId = s.source.base;
      const base = f.states.find((b) => b.id === baseId);
      // A pin whose base is gone is still reported, as unreachable (`missing-base`), never dropped.
      if (!base && s.reason === "missing-base") continue;
      if (!base || isPinnedStateKind(base.kind))
        ctx.addIssue({ code: "custom", message: "a pinned state opens over an unpinned state of its frame", path: ["states", i, "source", "base"] });
    }
  });
export type FrameStates = z.infer<typeof FrameStatesSchema>;

const FrameRefSchema = z.object({ frameId: FrameIdSchema });

/** The frame-state commands (RPC names; routes follow with the daemon). Every answer is the frame's whole report. */
export const FRAME_STATE_COMMANDS = {
  "frames.states": {
    summary: "One frame's states (from fixtures, the app's declared data states and its pinned modals and drawers) and the one it shows.",
    request: FrameRefSchema,
    response: FrameStatesSchema,
  },
  "frames.state.show": {
    summary: "Show one of a frame's states in that frame only; other frames keep theirs.",
    request: FrameRefSchema.extend({ stateId: FrameStateIdSchema }),
    response: FrameStatesSchema,
  },
  "frames.state.pin": {
    summary: "Pin the modal, drawer or wizard step open in a frame as a named state, reopened by replaying its recipe.",
    /**
     * `recipe` is the overlay's `inspa:state-captured` answer. The pin opens over the state the recipe ran over
     * (`recipe.state`, or `live` when it is null).
     */
    request: FrameRefSchema.extend({
      name: FrameStateNameSchema,
      kind: PinnedStateKindSchema.default("modal"),
      recipe: StateRecipeSchema.refine((r) => r.steps.length > 0, { message: "a pinned state replays at least one step" }),
    }),
    response: FrameStatesSchema,
  },
  "frames.state.unpin": {
    summary: "Remove a pinned state from a frame; a frame showing it goes back to the state it opened over.",
    request: FrameRefSchema.extend({ stateId: FrameStateIdSchema }),
    response: FrameStatesSchema,
  },
} as const;
export type FrameStateCommandName = keyof typeof FRAME_STATE_COMMANDS;

/** The event socket's `frames.states.changed`: a frame's states changed (a pin or an unpin); the whole report. */
export const FrameStatesChangedEventSchema = z.object({
  type: z.literal("frames.states.changed"),
  frameId: FrameIdSchema,
  report: FrameStatesSchema,
});
export type FrameStatesChangedEvent = z.infer<typeof FrameStatesChangedEventSchema>;
