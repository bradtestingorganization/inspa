/**
 * Guest runs on host files (#198, master doc › AG-Features "Many people" › Guest runs on host files; AG-Runtime
 * "Lease rules" › Locks win, "Multiplayer model" › Code; Decisions › Guest agents). An editor in a shared session
 * prompts their own agent on the host's files: Cloud relays the command (protocol `GuestCommandEnvelopeSchema`), and
 * the host's daemon applies it through the same path as a local one, inside the host's scope, locks and rules.
 *
 * This file is the admission decision only: given the project root, the host's controls and an envelope, may the
 * command go ahead, does it wait for the host first, and who is it credited to. It writes nothing; it reads the file
 * system only to resolve the paths a command names. The daemon (part 2 of #198) calls {@link admitGuestCommand}
 * before it starts anything, and runs an admitted command the way it runs its own.
 *
 *  - An allow-list: a guest may send `runs.enqueue` or one of {@link GUEST_DIRECT_EDITS}. `runs.approve`,
 *    `runs.reject` and `edit.undo` are the host's alone (`host-only`); any other name is refused (`unknown-command`).
 *  - Roles (Decisions › Guest agents, › Cloud price; E13 People › PP-10): editors prompt and edit directly.
 *    Contributors prompt, and each of their runs waits for the host whatever `approveEachRun` says; their direct edits
 *    are refused (`contributor`). A reviewer's `runs.enqueue` and direct edits are refused (`reviewer`; reviewers ask
 *    through `@agent` proposals later).
 *  - `guests.allowRuns: false` refuses every guest `runs.enqueue`.
 *  - A locked element is never leased: a command with a locked location anywhere in its input is refused, naming it.
 *    A direct edit is refused too when it would change a locked element without naming it (QA on PR #341): deleting,
 *    moving, wrapping or unwrapping the locked element's parent, or inserting into it. {@link guestEditTouchedLock}
 *    reads that from the source before anything is written: every JSX element starting on a line the edit names spans
 *    some lines (as guardrails `lockedSpan` reads a lock for `touchedLocks`), and any overlap with a locked element's
 *    span in the same file refuses the edit, naming the lock. It over-refuses rather than under-refuses.
 *    Every location is resolved the way the edit resolves it (`resolveInsideRoot`, then the real path) before it is
 *    compared, so `./src/App.tsx:6`, `src/x/../App.tsx:6`, an absolute path inside the root, a symlink and
 *    `SRC/App.tsx:6` (case-folded, for case-insensitive hosts) all meet the lock on `src/App.tsx:6`. Fail closed: a
 *    location that does not resolve inside the root refuses the command (`bad-location`).
 *  - `guests.approveEachRun` (default true) admits a run as waiting for the host (`needsApproval: "host"`): it does
 *    not start until the host approves it.
 *  - A guest run is sandboxed (`sandbox: "guest"` on the edit task, #240 `agent/guest-sandbox.ts`): edit tools only,
 *    no shell, network or env. An adapter that can't sandbox it throws `SandboxUnavailable`; show that to the guest.
 *  - Credit: `author.person` is the guest and `author.agent` the guest's chosen agent; the host's git identity is
 *    never used for a guest step (the session fills `person` from the host only when it is missing).
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { RunSandbox } from "@inspa/agents";
import ts from "typescript";
import { resolveInsideRoot } from "./context.js";
import type { AgentControls } from "./controls.js";

/** Editors prompt and edit directly; contributors only prompt, each run approved by the host; reviewers neither. */
export type GuestRole = "editor" | "contributor" | "reviewer";

/** Who sent a guest command (protocol `GuestFromSchema`). */
export interface GuestFrom {
  person: string;
  role: GuestRole;
}

/** What a guest sent (protocol `GuestCommandSchema`). */
export interface GuestCommand {
  /** `runs.enqueue` or one of {@link GUEST_DIRECT_EDITS}; anything else is refused. */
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
export type GuestRefusal = "reviewer" | "contributor" | "runs-off" | "host-only" | "locked" | "unknown-command" | "bad-location";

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
      /** `locked`: the lock (`file:line`, as the host saved it) that refused it. */
      lock?: string;
      /** `bad-location`: the location, as the guest sent it, that does not resolve inside the project. */
      location?: string;
    };

/** At most this many characters in a guest's name (protocol `GuestFromSchema`). */
export const MAX_GUEST_PERSON = 120;

/** Only the host approves or rejects a run, and only the host undoes a step (a guest's undo would take back the host's). */
const HOST_ONLY = new Set(["runs.approve", "runs.reject", "edit.undo"]);

/**
 * The direct edits a guest may send: protocol `directEditCommands` without `edit.undo` (host-only). Core can't import
 * `@inspa/protocol` yet, so this is a copy; protocol `GUEST_COMMAND_NAMES` and its test pin the same list.
 */
export const GUEST_DIRECT_EDITS: readonly string[] = [
  "edit.insert",
  "edit.move",
  "edit.structure",
  "edit.text",
  "edit.textEdit",
  "edit.wrap",
  "edit.unwrap",
  "edit.link",
];
const DIRECT_EDITS = new Set(GUEST_DIRECT_EDITS);

/** How deep, and over how many values, {@link guestCommandTargets} looks into a command's input. */
const MAX_TARGET_DEPTH = 8;
const MAX_TARGET_NODES = 5000;

/** A string shaped like a source location: `file:line` or `file:line:column` (as core `parseSourceLocation` reads it). */
const LOCATION = /^(.+?):(\d+)(?::\d+)?$/;

/**
 * The file and line a location names, as one comparable key, resolved the way an edit resolves it:
 * `resolveInsideRoot`, then the real path (a symlink meets its target) relative to the real root, `/`-separated, NFC
 * and case-folded (macOS and Windows hosts open `SRC/App.tsx` as `src/App.tsx`; folding on every host only refuses
 * more). `undefined`: not a location. `null`: a location that does not resolve to a file inside the root.
 */
export function guestLocationKey(root: string, src: string): string | null | undefined {
  const at = resolveGuestLocation(root, src);
  return at ? at.key : at;
}

/** A location resolved inside the root: its {@link guestLocationKey}, its file's part of it, and the real file. */
interface GuestLocation {
  key: string;
  fileKey: string;
  line: number;
  /** The real path of the file, when it exists. */
  abs?: string;
}

function resolveGuestLocation(root: string, src: string): GuestLocation | null | undefined {
  const m = LOCATION.exec(src.trim());
  if (!m || !m[1]) return undefined;
  const file = m[1].replace(/\\/g, "/");
  let rel: string;
  let real: string | undefined;
  try {
    const abs = resolveInsideRoot(root, file);
    if (existsSync(abs)) {
      real = realpathSync(abs);
      rel = path.relative(realpathSync(root), real);
    } else rel = path.relative(path.resolve(root), abs);
  } catch {
    return null;
  }
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const fileKey = rel.split(path.sep).join("/").normalize("NFC").toLowerCase();
  const line = Number(m[2]);
  return { key: `${fileKey}:${line}`, fileKey, line, ...(real ? { abs: real } : {}) };
}

/** What {@link guestCommandTargets} found in a command's input. */
export interface GuestTargets {
  /** The {@link guestLocationKey} of every location, once each. */
  targets: string[];
  /** Locations, as sent, that do not resolve inside the root: admission refuses the command. */
  unresolved: string[];
}

/**
 * Every source location anywhere in a command's input, resolved against `root` ({@link guestLocationKey}): `src`,
 * `selection.also[].src`, `edit.structure`'s `srcs[]`, `edit.wrap`'s `items[].src`, a move's `from`, a run's
 * targets and marks. Fail closed: the walk does not trust field names, so a lock can't be stepped around through a
 * field this file does not know. Throws when the input is too deep or too big to check (the routes' own body limits
 * keep real commands far below it).
 */
export function guestCommandTargets(root: string, command: Pick<GuestCommand, "input">): GuestTargets {
  const { located, unresolved } = locateTargets(root, command);
  return { targets: located.map((l) => l.key), unresolved };
}

/** {@link guestCommandTargets} with each location resolved, once per key. Throws the same way. */
function locateTargets(root: string, command: Pick<GuestCommand, "input">): { located: GuestLocation[]; unresolved: string[] } {
  const located = new Map<string, GuestLocation>();
  const unresolved = new Set<string>();
  let nodes = 0;
  const walk = (v: unknown, depth: number): void => {
    if (++nodes > MAX_TARGET_NODES || depth > MAX_TARGET_DEPTH) throw new Error("A guest command too large to check against the host's locks");
    if (typeof v === "string") {
      const at = resolveGuestLocation(root, v);
      if (at) {
        if (!located.has(at.key)) located.set(at.key, at);
      } else if (at === null) unresolved.add(v);
    } else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(command.input ?? {}, 0);
  return { located: [...located.values()], unresolved: [...unresolved] };
}

/**
 * The first host lock, as saved, that a guest's direct edit would change although it does not name it, or null (see
 * the header): a location the edit names and a locked element in the same file whose JSX spans overlap. An element
 * holds its children, so the edit's element holding the locked one (delete, move, wrap or unwrap a parent) and the
 * locked one holding the edit's (insert into it, edit a child) both count. Fail closed: a file that can't be read
 * counts as touched. Reads only the files that hold both a lock and a location; writes nothing. Throws like
 * {@link guestCommandTargets} on input too large to check.
 */
export function guestEditTouchedLock(root: string, locks: readonly string[], command: Pick<GuestCommand, "input">): string | null {
  const named = locateTargets(root, command).located.filter((l) => l.abs);
  if (!named.length) return null;
  // One parse per file, however many locations name it.
  const spans = new Map<string, ((line: number) => [number, number]) | null>();
  const spansOf = (abs: string) => {
    if (!spans.has(abs)) {
      try {
        spans.set(abs, lineSpans(abs, readFileSync(abs, "utf8")));
      } catch {
        spans.set(abs, null);
      }
    }
    return spans.get(abs) ?? null;
  };
  for (const lock of locks) {
    const at = resolveGuestLocation(root, lock);
    if (!at?.abs) continue;
    const here = named.filter((l) => l.fileKey === at.fileKey);
    if (!here.length) continue;
    const span = spansOf(at.abs);
    if (!span) return lock;
    const [ls, le] = span(at.line);
    for (const l of here) {
      const [s, e] = span(l.line);
      if (s <= le && ls <= e) return lock;
    }
  }
  return null;
}

const JSX_FILE = /\.(?:[jt]sx|[cm]?js)$/i;

/**
 * The lines covered by every JSX element that starts on a line, for one file parsed once; just that line when none
 * does (or it isn't a JSX file). Every element on the line, not only the first (`lockedSpan`): a direct edit finds
 * its element by `line:column` (edit/text.ts `findJsxElement`), so any element starting on the named line may be
 * the one it changes.
 */
function lineSpans(file: string, text: string): (line: number) => [number, number] {
  const byLine = new Map<number, [number, number]>();
  if (JSX_FILE.test(file)) {
    const kind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.ts$/i.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node): void => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
        const had = byLine.get(start);
        byLine.set(start, [start, Math.max(end, had?.[1] ?? start)]);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return (line) => byLine.get(line) ?? [line, line];
}

/** The first host lock, as saved, that one of `targets` ({@link guestLocationKey} keys) meets, or null. */
function lockMet(root: string, locks: readonly string[], targets: readonly string[]): string | null {
  const byKey = new Map<string, string>();
  for (const lock of locks) {
    const k = guestLocationKey(root, lock);
    if (k && !byKey.has(k)) byKey.set(k, lock);
  }
  for (const t of targets) {
    const lock = byKey.get(t);
    if (lock) return lock;
  }
  return null;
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

/**
 * Whether the host's daemon may apply `envelope` to the project at `root`, whether it waits for the host first, and
 * its credit. Parse the envelope with protocol `GuestCommandEnvelopeSchema` first; this still refuses any command it
 * does not know.
 */
export function admitGuestCommand(root: string, controls: Pick<AgentControls, "locks" | "guests">, envelope: GuestCommandEnvelope): GuestAdmission {
  const { from, command } = envelope;
  if (HOST_ONLY.has(command.name)) {
    const what = command.name === "runs.approve" ? "approve a run" : command.name === "runs.reject" ? "reject a run" : "undo a step";
    return { ok: false, code: "host-only", reason: `Only the host can ${what}.` };
  }
  const run = command.name === "runs.enqueue";
  if (!run && !DIRECT_EDITS.has(command.name)) {
    return { ok: false, code: "unknown-command", reason: "A guest can prompt an agent or make a direct edit; only the host can do anything else." };
  }
  if (from.role === "reviewer") {
    return {
      ok: false,
      code: "reviewer",
      reason: run ? "Reviewers can't prompt agents in a shared session. Ask an editor, or leave a comment." : "Reviewers can't edit in a shared session.",
    };
  }
  if (from.role !== "editor" && !run) {
    return { ok: false, code: "contributor", reason: "Contributors can't edit directly. Prompt your agent, or ask an editor." };
  }
  if (run && !controls.guests.allowRuns) {
    return { ok: false, code: "runs-off", reason: "The host has turned off guest runs for this project." };
  }
  const { targets, unresolved } = guestCommandTargets(root, command);
  const location = unresolved[0];
  if (location !== undefined) return { ok: false, code: "bad-location", location, reason: `${location} is not a file in the host's project.` };
  const lock = lockMet(root, controls.locks, targets);
  if (lock) return { ok: false, code: "locked", lock, reason: `${lock} is locked by the host. Ask the host to unlock it to change it.` };
  const author = guestAuthor(from, run ? command.agent : undefined);
  if (!run) {
    const touched = guestEditTouchedLock(root, controls.locks, command);
    if (touched)
      return {
        ok: false,
        code: "locked",
        lock: touched,
        reason: `This edit would change ${touched}, which is locked by the host. Ask the host to unlock it to change it.`,
      };
    return { ok: true, author };
  }
  // A contributor's run always waits for the host (E13 People › PP-10, "the host approves each run").
  const hold = controls.guests.approveEachRun || from.role !== "editor";
  return hold ? { ok: true, author, sandbox: "guest", needsApproval: "host" } : { ok: true, author, sandbox: "guest" };
}
