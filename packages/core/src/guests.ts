/**
 * Guest runs on host files (#198, master doc › AG-Features "Many people" › Guest runs on host files; AG-Runtime
 * "Lease rules" › Locks win, "Multiplayer model" › Code; Decisions › Guest agents). An editor in a shared session
 * prompts their own agent on the host's files: Cloud relays the command (protocol `GuestCommandEnvelopeSchema`), and
 * the host's daemon applies it through the same path as a local one, inside the host's scope, locks and rules.
 *
 * This file is the admission decision only, and pure: given the host's controls and an envelope, may the command go
 * ahead, does it wait for the host first, and who is it credited to. The daemon (part 2 of #198) calls
 * {@link admitGuestCommand} before it starts anything, and runs an admitted command the way it runs its own.
 *
 *  - Only editors prompt: a reviewer's `runs.enqueue` is refused (reviewers ask through `@agent` proposals later).
 *  - `runs.approve` / `runs.reject` and `edit.undo` are the host's alone: from any guest they are refused.
 *  - `guests.allowRuns: false` refuses every guest `runs.enqueue`.
 *  - A locked element is never leased: a command with a locked location anywhere in its input is refused, naming it.
 *  - `guests.approveEachRun` (default true) admits a run as waiting for the host (`needsApproval: "host"`): it does
 *    not start until the host approves it.
 *  - A guest run is sandboxed (`sandbox: "guest"` on the edit task, #240 `agent/guest-sandbox.ts`): edit tools only,
 *    no shell, network or env. An adapter that can't sandbox it throws `SandboxUnavailable`; show that to the guest.
 *  - Credit: `author.person` is the guest and `author.agent` the guest's chosen agent; the host's git identity is
 *    never used for a guest step (the session fills `person` from the host only when it is missing).
 */
import type { RunSandbox } from "./agent/guest-sandbox.js";
import { lockedAmong, lockKey, type AgentControls } from "./controls.js";

export type GuestRole = "editor" | "reviewer";

/** Who sent a guest command (protocol `GuestFromSchema`). */
export interface GuestFrom {
  person: string;
  role: GuestRole;
}

/** What a guest sent (protocol `GuestCommandSchema`). */
export interface GuestCommand {
  /** `runs.enqueue`, `runs.approve`, `runs.reject` or a direct edit (`edit.*`). */
  name: string;
  input: Record<string, unknown>;
  /** `runs.enqueue`: the agent the guest chose. */
  agent?: string;
}

export interface GuestCommandEnvelope {
  from: GuestFrom;
  command: GuestCommand;
}

/** Why a guest command was refused (protocol `GuestRefusalCodeSchema`). */
export type GuestRefusal = "reviewer" | "runs-off" | "host-only" | "locked";

/** The credit a guest's step carries (session `CheckpointAuthor`). */
export interface GuestAuthor {
  person: string;
  agent?: string;
}

export type GuestAdmission =
  | {
      ok: true;
      /** Credit for every step the command makes. */
      author: GuestAuthor;
      /** `"host"`: the run waits for the host's `runs.approve` before it starts. Absent: it may start now. */
      needsApproval?: "host";
      /** `runs.enqueue`: always `"guest"`, for the edit task's `sandbox`. Absent for a direct edit (no agent runs). */
      sandbox?: RunSandbox;
    }
  | {
      ok: false;
      code: GuestRefusal;
      /** A sentence for the guest. */
      reason: string;
      /** `locked`: the lock (`file:line`) that refused it. */
      lock?: string;
    };

/** At most this many characters in a guest's name (protocol `GuestFromSchema`). */
export const MAX_GUEST_PERSON = 120;

/** Only the host approves or rejects a run, and only the host undoes a step (a guest's undo would take back the host's). */
const HOST_ONLY = new Set(["runs.approve", "runs.reject", "edit.undo"]);

/** How deep, and over how many values, {@link guestCommandTargets} looks into a command's input. */
const MAX_TARGET_DEPTH = 8;
const MAX_TARGET_NODES = 5000;

/**
 * Every source location (`file:line`, as {@link lockKey} reads it) anywhere in a command's input: `src`,
 * `selection.also[].src`, `srcs[]`, `items[].src`, a move's `from`, a run's targets and marks. Fail closed: the walk
 * does not trust field names, so a lock can't be stepped around through a field this file does not know. Throws
 * when the input is too deep or too big to check (the routes' own body limits keep real commands far below it).
 */
export function guestCommandTargets(command: Pick<GuestCommand, "input">): string[] {
  const out: string[] = [];
  let nodes = 0;
  const walk = (v: unknown, depth: number): void => {
    if (++nodes > MAX_TARGET_NODES || depth > MAX_TARGET_DEPTH) throw new Error("A guest command too large to check against the host's locks");
    if (typeof v === "string") {
      const k = lockKey(v);
      if (k) out.push(k);
    } else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(command.input ?? {}, 0);
  return [...new Set(out)];
}

/** A guest's name as one bounded line, or null when there is nothing usable. */
export function cleanGuestPerson(person: unknown): string | null {
  if (typeof person !== "string") return null;
  const one = [...person]
    .map((c) => (c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return one ? one.slice(0, MAX_GUEST_PERSON) : null;
}

/** Credit for a guest's step: the guest, and the agent they chose. Never the host. */
export function guestAuthor(from: Pick<GuestFrom, "person">, agent?: string): GuestAuthor {
  const person = cleanGuestPerson(from.person);
  if (!person) throw new Error("A guest command must name the person who sent it");
  return { person, ...(agent ? { agent } : {}) };
}

/** Whether the host's daemon may apply `envelope`, whether it waits for the host first, and its credit. */
export function admitGuestCommand(controls: Pick<AgentControls, "locks" | "guests">, envelope: GuestCommandEnvelope): GuestAdmission {
  const { from, command } = envelope;
  if (HOST_ONLY.has(command.name)) {
    const what = command.name === "runs.approve" ? "approve a run" : command.name === "runs.reject" ? "reject a run" : "undo a step";
    return { ok: false, code: "host-only", reason: `Only the host can ${what}.` };
  }
  const run = command.name === "runs.enqueue";
  if (from.role !== "editor") {
    return { ok: false, code: "reviewer", reason: run ? "Reviewers can't prompt agents in a shared session. Ask an editor, or leave a comment." : "Reviewers can't edit in a shared session." };
  }
  if (run && !controls.guests.allowRuns) {
    return { ok: false, code: "runs-off", reason: "The host has turned off guest runs for this project." };
  }
  const lock = lockedAmong(controls, guestCommandTargets(command));
  if (lock) return { ok: false, code: "locked", lock, reason: `${lock} is locked by the host. Ask the host to unlock it to change it.` };
  const author = guestAuthor(from, run ? command.agent : undefined);
  if (!run) return { ok: true, author };
  return controls.guests.approveEachRun ? { ok: true, author, sandbox: "guest", needsApproval: "host" } : { ok: true, author, sandbox: "guest" };
}
