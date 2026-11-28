/**
 * Per-frame states (#314, master doc › Canvas screens › E00 Editor overhaul, and PANEL-Actions › P0-2 "States are
 * frames"): each frame on the canvas reports its own states, so its header can switch them one frame at a time and
 * stack the others behind it. This replaces the one global Data / Empty / Error switch (`useDataStates`, #291).
 *
 * Where a state comes from (`FrameStateSource`):
 * - `live`: the app's own data, nothing replayed.
 * - `fixtures`: one fixtures file (`inspa/fixtures/<name>.json`, #242) replayed for this frame only. Its kind
 *   (Data, Empty or Error) is read from its fixtures by `fixturesStateKind`.
 * - `declared`: a data state the app declared itself (`inspa({ dataStates })`, #291), shown with its query value.
 * - `pinned`: an open modal, drawer or wizard step the designer pinned as a named state, reopened by replaying the
 *   clicks that opened it over a base state.
 *
 * `frameStatesFromFixtures` builds a frame's report from its fixtures files, the app's declaration and the pinned
 * states; it is pure (no file system), so the daemon and the editor give the same answer.
 *
 * The commands are the contract for the daemon's frame-state routes; no route serves them yet, so they are not in
 * `COMMANDS` (which `commands.test.ts` checks against the CLI's routes).
 */

import { z } from "zod";
import { type Fixture, FixturesNameSchema } from "./fixtures.js";
import { ThreadAnchorSchema } from "./overlay/anchors.js";
import type { DataStates } from "./overlay/routes.js";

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
    open: z.array(z.object({ action: z.literal("click"), target: StateAnchorSchema })).min(1).max(MAX_PIN_STEPS),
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
      if (!base || base.kind === "modal") ctx.addIssue({ code: "custom", message: "a pinned state opens over a non-modal state of its frame", path: ["states", i, "source", "base"] });
    }
  });
export type FrameStates = z.infer<typeof FrameStatesSchema>;

/** An empty answer: an empty array, null, an empty object or string, or an object whose lists are all empty. */
function isEmptyBody(body: unknown): boolean {
  if (body === null || body === undefined || body === "") return true;
  if (Array.isArray(body)) return body.length === 0;
  if (typeof body !== "object") return false;
  const values = Object.values(body as Record<string, unknown>);
  if (values.length === 0) return true;
  const lists = values.filter(Array.isArray);
  return lists.length > 0 && lists.every((l) => l.length === 0);
}

/**
 * The kind a fixtures file shows: `error` when any answer is 4xx or 5xx, `empty` when every answer's body is empty
 * (`isEmptyBody`), else `data`. A file with no fixtures is `empty`.
 */
export function fixturesStateKind(fixtures: readonly Pick<Fixture, "status" | "body">[]): Exclude<FrameStateKind, "modal"> {
  if (fixtures.some((f) => f.status >= 400)) return "error";
  return fixtures.every((f) => isEmptyBody(f.body)) ? "empty" : "data";
}

const KIND_ORDER: Record<FrameStateKind, number> = { data: 0, empty: 1, error: 2, modal: 3 };
const KIND_NAME: Record<FrameStateKind, string> = { data: "Data", empty: "Empty", error: "Error", modal: "Modal" };

/** "server-error" → "Server error"; `default` and a name equal to its kind take the kind's name. */
function stateName(name: string, kind: FrameStateKind): string {
  if (name === "default" || name === kind) return KIND_NAME[kind];
  const words = name.replace(/[-_.]+/g, " ").trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 40) || KIND_NAME[kind];
}

/** A declared value's kind: by its name (`empty`, `no-invoices` → empty; `error`, `failed` → error), else data. */
function declaredKind(value: string): Exclude<FrameStateKind, "modal"> {
  if (/error|fail|500|404|denied|offline/i.test(value)) return "error";
  if (/empty|none|no[-_]|zero|blank/i.test(value)) return "empty";
  return "data";
}

export interface FrameStatesInput {
  frameId: string;
  route: string;
  /** The project's fixtures files (`inspa/fixtures/*.json`). */
  files?: readonly { name: string; fixtures: readonly Pick<Fixture, "status" | "body">[] }[];
  /** What the app declared in `inspa:ready` (#291), if anything. */
  declared?: DataStates | null;
  /** The frame's pinned states, kept as they were pinned. */
  pinned?: readonly FrameState[];
  /** The state the frame shows; absent or unknown: the first state. */
  current?: string;
}

/**
 * A frame's states: Data first (the `default` fixtures file, else the live app), then the other fixtures files and
 * declared values by kind (Data, Empty, Error), then the pinned modals in pin order. At most `MAX_FRAME_STATES`;
 * a repeated id keeps its first state, a pinned state over a missing base is dropped.
 */
export function frameStatesFromFixtures(input: FrameStatesInput): FrameStates {
  const found: FrameState[] = [];
  for (const file of input.files ?? []) {
    const kind = fixturesStateKind(file.fixtures);
    found.push({ id: file.name, name: stateName(file.name, kind), kind, source: { from: "fixtures", name: file.name } });
  }
  const declared = input.declared;
  for (const value of declared ? declared.values : []) {
    if (!declared) continue;
    const kind = declaredKind(value);
    const id = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 64);
    if (!id) continue;
    found.push({ id, name: stateName(value, kind), kind, source: { from: "declared", query: declared.query, value } });
  }
  // `default` leads its kind; otherwise the order files and values came in.
  found.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || Number(b.id === "default") - Number(a.id === "default"));
  const states: FrameState[] = [];
  if (!found.some((s) => s.kind === "data")) states.push({ id: "live", name: "Data", kind: "data", source: { from: "live" } });
  for (const s of [...found, ...(input.pinned ?? [])]) {
    if (states.length === MAX_FRAME_STATES || states.some((x) => x.id === s.id)) continue;
    if (s.source.from === "pinned") {
      const base = s.source.base;
      if (!states.some((x) => x.id === base && x.kind !== "modal")) continue;
    }
    states.push(s);
  }
  const current = input.current && states.some((s) => s.id === input.current) ? input.current : (states[0] as FrameState).id;
  return { frameId: input.frameId, route: input.route, states, current };
}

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
      open: z.array(z.object({ action: z.literal("click"), target: StateAnchorSchema })).min(1).max(MAX_PIN_STEPS),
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
