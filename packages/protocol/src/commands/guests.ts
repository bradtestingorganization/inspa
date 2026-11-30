/**
 * Guest commands (#198, master doc › Agentic features › AG-Features "Many people" › Guest runs on host files;
 * AG-Runtime "Multiplayer model" › Code; Decisions › Guest agents). In a shared session the code stays on the host:
 * a guest does not edit files, it sends a command, Cloud relays it to the host's daemon, and the daemon applies it
 * as a run or a direct edit inside the host's scope, locks and rules, credited to the guest.
 *
 * - The envelope ({@link GuestCommandEnvelopeSchema}) says who sent it (`from`) and what (`command`). `from` comes
 *   from Cloud's room membership, not from the guest's own words, and still counts as untrusted text: `person` is
 *   bounded and single-line because it ends up in commit metadata.
 * - Roles (Decisions › Guest agents, › Cloud price; E13 People › PP-10): editors prompt and edit directly; contributors
 *   prompt but make no direct edits (`contributor`), and the host approves each of their runs whatever
 *   `approveEachRun` says; a reviewer's `runs.enqueue` and direct edits are refused (`reviewer`; reviewers will ask
 *   through `@agent` proposals later). `runs.approve` / `runs.reject` are the host's alone: from a guest they are
 *   refused whatever the role.
 * - The host's settings ({@link GuestSettingsSchema}) are `guests` in `.inspa/controls.json` (core `GuestSettings`):
 *   `allowRuns` (default true) and `approveEachRun` (default **true**: "Approval per guest run is on by default").
 *
 * Schemas only, no exported types (as `agent-edit.ts`): `@inspa/ui` re-exports this package's types next to its own.
 */

import { z } from "zod";
import { EditReplySchema } from "./agent-edit.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { directEditCommands } from "./direct-edits.js";

/** A guest's role in the session (see the header): editors and contributors prompt; only editors edit directly. */
export const GuestRoleSchema = z.enum(["editor", "contributor", "reviewer"]);

/** At most this many characters in a guest's name (core `MAX_GUEST_PERSON`). */
const MAX_GUEST_PERSON = 120;

/** A control character (newlines included): a guest's name is one line. */
const isControl = (c: string) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f;

/** Who sent a guest command: one line of text, as Cloud's room names the person. */
export const GuestFromSchema = z.object({
  person: z
    .string()
    .min(1)
    .max(MAX_GUEST_PERSON)
    .refine((s) => s.trim().length > 0 && ![...s].some(isControl), "one line of text"),
  role: GuestRoleSchema,
});

/**
 * The command names a guest envelope may carry, an allow-list: `runs.enqueue` (prompt the guest's agent on the host's
 * files), the direct edits of `./direct-edits.ts`, and `runs.approve` / `runs.reject` / `edit.undo`, which are always
 * refused from a guest (named here so the refusal is an answer, not a parse error). Core `GUEST_DIRECT_EDITS` is the
 * same direct-edit list without `edit.undo`; `guests.test.ts` pins both.
 */
export const GUEST_COMMAND_NAMES: readonly string[] = ["runs.enqueue", "runs.approve", "runs.reject", ...directEditCommands.map((c) => c.name)];

export const GuestCommandNameSchema = z
  .string()
  .refine((name) => GUEST_COMMAND_NAMES.includes(name), "runs.enqueue, runs.approve, runs.reject or a direct edit command");

export const GuestCommandSchema = z.object({
  name: GuestCommandNameSchema,
  /** The command's own request, checked against that command's schema by the daemon. */
  input: z.record(z.string(), z.unknown()),
  /** `runs.enqueue`: the agent the guest chose (an adapter name, e.g. `claude`), credited as `author.agent`. */
  agent: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .optional(),
});

/** `{ from, command }`: a command a guest sent through Cloud, for the host's daemon to apply. */
export const GuestCommandEnvelopeSchema = z.object({
  from: GuestFromSchema,
  command: GuestCommandSchema,
});

/**
 * Why a guest command was refused: core `GuestRefusal` (admission) plus core `GuestHostRefusal`'s two. `contributor`:
 * a contributor's direct edit. `bad-envelope`: not a command the host can read, or check against its locks (an input
 * too large or too deep). `host-left`: the host has left the shared session.
 */
export const GuestRefusalCodeSchema = z.enum([
  "reviewer",
  "contributor",
  "runs-off",
  "host-only",
  "locked",
  "unknown-command",
  "bad-location",
  "bad-envelope",
  "host-left",
]);

/** The host's settings for guests (core `GuestSettings`), `guests` in `.inspa/controls.json`. */
export const GuestSettingsSchema = z.object({
  /** Editors may prompt their own agents on the host's files. Default true. */
  allowRuns: z.boolean(),
  /** Each guest run waits for the host's approval before it starts. Default true. */
  approveEachRun: z.boolean(),
});

/** A refused guest command (403), from core `admitGuestCommand`. */
export const GuestRefusalSchema = z.object({
  ok: z.literal(false),
  code: GuestRefusalCodeSchema,
  /** A sentence for the guest. */
  reason: z.string(),
  /** `locked`: the lock, as the host saved it. */
  lock: z.string().optional(),
  /** `bad-location`: the location, as sent, that is not a file in the host's project. */
  location: z.string().optional(),
});

/**
 * A guest run the host's daemon holds (`waiting` for the host) or is running: the held-run record the host's approval
 * card reads (E13 People › PP-8, "Maya's Codex wants to edit StatusPill.tsx"). A guest run is not a scheduler run, so
 * this is not `RunRecordSchema`, and its `needsApproval` is `"host"`, not Ask first's object.
 */
export const GuestRunSchema = z.object({
  id: z.string().min(1),
  state: z.enum(["waiting", "running"]),
  /** Who asked: the guest, as Cloud's room names them. */
  person: z.string(),
  role: GuestRoleSchema,
  /** The agent the guest chose (`command.agent`); absent: the host's. */
  agent: z.string().optional(),
  prompt: z.string(),
  /** The elements the run is asked about (`file:line[:col]`, as sent): the selection, then the rest of it. */
  targets: z.array(z.string()),
  /** The root-relative files those targets are in, once each: what the run may write. */
  files: z.array(z.string()),
  /** Set while `waiting`: the host approves (`runs.approve`) or rejects (`runs.reject`) it before it starts. */
  needsApproval: z.literal("host").optional(),
  /** When the guest sent it (ISO 8601). */
  at: z.string(),
});

/**
 * `POST /api/guest/command` (#198): Cloud relays a guest's envelope to the host's daemon. 403 with
 * {@link GuestRefusalSchema}; 202 `waiting` when the host approves each guest run (the host starts it with
 * `runs.approve` and drops it with `runs.reject`); otherwise the run's answer, as `edit.run` gives it.
 */
export const guestCommandCommand = defineCommand({
  name: "runs.guestCommand",
  group: "runs",
  method: "POST",
  path: "/api/guest/command",
  summary: "Apply a guest's command (relayed by Cloud) inside the host's scope and locks, credited to the guest. 403 refused, 202 waiting for the host.",
  request: GuestCommandEnvelopeSchema,
  response: z.union([
    z.object({ ok: z.literal(true), id: z.string().min(1), state: z.literal("waiting"), needsApproval: z.literal("host"), run: GuestRunSchema }),
    EditReplySchema,
  ]),
});

export const listGuestRunsCommand = defineCommand({
  name: "runs.guestRuns",
  group: "runs",
  method: "GET",
  path: "/api/guest/runs",
  summary: "The guest runs waiting for the host or running now.",
  request: NoRequestSchema,
  response: z.object({ runs: z.array(GuestRunSchema) }),
});

export const guestHostLeftCommand = defineCommand({
  name: "runs.guestHostLeft",
  group: "runs",
  method: "POST",
  path: "/api/guest/host-left",
  summary: "The host left the shared session: stop every guest run (a waiting one is dropped); each keeps its ref.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), stopped: z.array(z.string()) }),
});

export const guestCommands = [guestCommandCommand, listGuestRunsCommand, guestHostLeftCommand] as const;
