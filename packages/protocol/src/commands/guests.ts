/**
 * Guest commands (#198, master doc › Agentic features › AG-Features "Many people" › Guest runs on host files;
 * AG-Runtime "Multiplayer model" › Code; Decisions › Guest agents). In a shared session the code stays on the host:
 * a guest does not edit files, it sends a command, Cloud relays it to the host's daemon, and the daemon applies it
 * as a run or a direct edit inside the host's scope, locks and rules, credited to the guest.
 *
 * - The envelope ({@link GuestCommandEnvelopeSchema}) says who sent it (`from`) and what (`command`). `from` comes
 *   from Cloud's room membership, not from the guest's own words, and still counts as untrusted text: `person` is
 *   bounded and single-line because it ends up in commit metadata.
 * - Only editors prompt (Decisions › Guest agents): a reviewer's `runs.enqueue` is refused (reviewers will ask
 *   through `@agent` proposals later). `runs.approve` / `runs.reject` are the host's alone: from a guest they are
 *   refused whatever the role.
 * - The host's settings ({@link GuestSettingsSchema}) are `guests` in `.inspa/controls.json` (core `GuestSettings`):
 *   `allowRuns` (default true) and `approveEachRun` (default **true**: "Approval per guest run is on by default").
 *
 * Schemas only, no exported types (as `agent-edit.ts`): `@inspa/ui` re-exports this package's types next to its own.
 */

import { z } from "zod";
import { directEditCommands } from "./direct-edits.js";

/** A guest's role in the session. Only editors prompt. */
export const GuestRoleSchema = z.enum(["editor", "reviewer"]);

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

export const GuestCommandNameSchema = z.string().refine((name) => GUEST_COMMAND_NAMES.includes(name), "runs.enqueue, runs.approve, runs.reject or a direct edit command");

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

/** Why a guest command was refused (core `GuestRefusal`). */
export const GuestRefusalCodeSchema = z.enum(["reviewer", "runs-off", "host-only", "locked", "unknown-command", "bad-location"]);

/** The host's settings for guests (core `GuestSettings`), `guests` in `.inspa/controls.json`. */
export const GuestSettingsSchema = z.object({
  /** Editors may prompt their own agents on the host's files. Default true. */
  allowRuns: z.boolean(),
  /** Each guest run waits for the host's approval before it starts. Default true. */
  approveEachRun: z.boolean(),
});
