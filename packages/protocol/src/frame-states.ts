/**
 * Per-frame states (#314, master doc › Canvas screens › E00 Editor overhaul, and PANEL-Actions › P0-2 "States are
 * frames"): each frame on the canvas reports its own states, so its header can switch them one frame at a time and
 * stack the others behind it. This replaces the one global Data / Empty / Error switch (`useDataStates`, #291).
 *
 * Where a state comes from (`FrameStateSource`):
 * - `live`: the app's own data, nothing replayed.
 * - `fixtures`: one fixtures file (`inspa/fixtures/<name>.json`, #242) replayed for this frame only. Its kind
 *   (Data, Empty or Error) is read from its fixtures (`fixturesStateKind` in `@inspa/core`).
 * - `declared`: a data state the app declared itself (`inspa({ dataStates })`, #291), shown with its query value.
 * - `pinned`: an open modal, drawer or wizard step the designer pinned as a named state, reopened by replaying the
 *   clicks that opened it over a base state.
 *
 * This file is the contract only. How a frame's report is built (a fixtures file's kind, the order, the names) is
 * engine policy: `frameStatesFromFixtures` in `@inspa/core`, served by the daemon's `frames.states` route.
 *
 * The commands are the contract for the daemon's frame-state routes; no route serves them yet, so they are not in
 * `COMMANDS` (which `commands.test.ts` checks against the CLI's routes).
 */

import { z } from "zod";
import { FixturesNameSchema } from "./fixtures.js";
import { ThreadAnchorSchema } from "./overlay/anchors.js";

/** The kinds the frame header and the Screens list filter on (Data / Empty / Error / Modal). */
export const FRAME_STATE_KINDS = ["data", "empty", "error", "modal"] as const;
export const FrameStateKindSchema = z.enum(FRAME_STATE_KINDS);
export type FrameStateKind = z.infer<typeof FrameStateKindSchema>;

/** Most states one frame keeps (the header's switcher stays one short row). */
export const MAX_FRAME_STATES = 12;
/** Most clicks a pinned state replays to reopen its modal (wizard step 3 is three or four). */
export const MAX_PIN_STEPS = 8;

/** A state id, unique within its frame: `default`, `empty`, `pin-new-invoice`. */
export const FrameStateIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
/** A frame id: the canvas screen's id. */
export const FrameIdSchema = z.string().min(1).max(128);
/** The name in the header: "Data", "Empty", "New invoice modal". One line. */
export const FrameStateNameSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^\n\r]*$/);

/** The element a pinned state opens or clicks: the #178 anchor rules (src, then component, then text). */
export const StateAnchorSchema = ThreadAnchorSchema.pick({ src: true, component: true, cssPath: true, text: true }).refine(
  (a) => a.src !== null || a.component !== null || a.cssPath !== null || a.text !== null,
  { message: "an anchor needs at least one of src, component, cssPath or text" },
);
export type StateAnchor = z.infer<typeof StateAnchorSchema>;

export const FrameStateSourceSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("live") }),
  z.object({ from: z.literal("fixtures"), name: FixturesNameSchema }),
  z.object({ from: z.literal("declared"), query: z.string().regex(/^[\w.-]{1,64}$/), value: z.string().regex(/^[\w.-]{1,64}$/) }),
  z.object({
    from: z.literal("pinned"),
    /** The state the modal opens over (a non-modal state of the same frame). */
    base: FrameStateIdSchema,
    /** The clicks that reopen it, in order. */
    open: z
      .array(z.object({ action: z.literal("click"), target: StateAnchorSchema }))
      .min(1)
      .max(MAX_PIN_STEPS),
    /** The modal's own root element, outlined in the frame. */
    root: StateAnchorSchema,
  }),
]);
export type FrameStateSource = z.infer<typeof FrameStateSourceSchema>;

export const FrameStateSchema = z
  .object({
    id: FrameStateIdSchema,
    name: FrameStateNameSchema,
    kind: FrameStateKindSchema,
    source: FrameStateSourceSchema,
  })
  .refine((s) => (s.kind === "modal") === (s.source.from === "pinned"), {
    message: "a modal state is pinned, and a pinned state is a modal",
  });
export type FrameState = z.infer<typeof FrameStateSchema>;

/** What one frame reports: its states in header order and the one it shows. */
export const FrameStatesSchema = z
  .object({
    frameId: FrameIdSchema,
    route: z.string().startsWith("/"),
    states: z.array(FrameStateSchema).min(1).max(MAX_FRAME_STATES),
    current: FrameStateIdSchema,
  })
  .superRefine((f, ctx) => {
    const ids = f.states.map((s) => s.id);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "state ids repeat", path: ["states"] });
    if (!ids.includes(f.current)) ctx.addIssue({ code: "custom", message: "current is not one of the states", path: ["current"] });
    for (const [i, s] of f.states.entries()) {
      if (s.source.from !== "pinned") continue;
      const base = f.states.find((b) => b.id === (s.source as { base: string }).base);
      if (!base || base.kind === "modal")
        ctx.addIssue({ code: "custom", message: "a pinned state opens over a non-modal state of its frame", path: ["states", i, "source", "base"] });
    }
  });
export type FrameStates = z.infer<typeof FrameStatesSchema>;

const FrameRefSchema = z.object({ frameId: FrameIdSchema });

/** The frame-state commands (RPC names; routes follow with the daemon). Every answer is the frame's whole report. */
export const FRAME_STATE_COMMANDS = {
  "frames.states": {
    summary: "One frame's states (from fixtures, the app's declared data states and its pinned modals) and the one it shows.",
    request: FrameRefSchema,
    response: FrameStatesSchema,
  },
  "frames.state.show": {
    summary: "Show one of a frame's states in that frame only; other frames keep theirs.",
    request: FrameRefSchema.extend({ stateId: FrameStateIdSchema }),
    response: FrameStatesSchema,
  },
  "frames.state.pin": {
    summary: "Pin the modal, drawer or wizard step open in a frame as a named state, reopened by replaying its clicks.",
    request: FrameRefSchema.extend({
      name: FrameStateNameSchema,
      base: FrameStateIdSchema,
      open: z
        .array(z.object({ action: z.literal("click"), target: StateAnchorSchema }))
        .min(1)
        .max(MAX_PIN_STEPS),
      root: StateAnchorSchema,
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
