/**
 * Guest runs on the host's files, the host side (#198 part 2; master doc › AG-Features "Many people" › Guest runs on
 * host files; AG-Runtime "Lease rules" › Locks win, "Multiplayer model" › Code, "When things go wrong" › Host leaves;
 * Decisions › Guest agents). {@link GuestHost} is what the host's daemon hands every guest envelope Cloud relays.
 *
 *  - Every envelope is parsed with protocol `GuestCommandEnvelopeSchema`, and a run's input with
 *    `EnqueueRunsRequestSchema`, then admitted by {@link admitGuestCommand} (allow-list, editors only, locks, host
 *    settings). Anything that fails is a refusal, never a throw and never an admit: an input too large or too deep for
 *    the lock check is refused as `bad-envelope`.
 *  - An admitted run goes through the host's own {@link RunScheduler}: one run per target, a write lease on the
 *    target's file (resolved the way the edit resolves it, so `./src/App.tsx` and `src/App.tsx` share one lease), its
 *    steps committed on `refs/inspa/runs/<id>` and landed on the host's session like any other run.
 *  - Credit: `author.person` is the guest and `author.agent` the guest's chosen agent (else the host's default agent);
 *    the host's git identity is never used for it.
 *  - Sandbox: the daemon's `work` gets `sandbox: "guest"` and must put it on the edit task (#240).
 *  - `guests.approveEachRun` (default true): the run is held here, not submitted, until the host calls
 *    {@link GuestHost.approve} (or {@link GuestHost.reject}). A guest's `runs.approve` is refused (`host-only`).
 *  - Host leaves ({@link GuestHost.hostLeaves}): every guest run still going is stopped, and every held one dropped.
 *    A stopped run keeps the steps it made on its ref. After that every envelope is refused (`host-left`).
 *  - {@link GuestHost.approve} admits the held command again first: a lock the host set while it waited still wins.
 *
 * Not here yet (the rest of #198): the daemon route Cloud's relay calls, wiring `work` to the daemon's edit path, and
 * guest direct edits. A direct edit is refused (`unknown-command`) until the daemon hands it to its edit route with
 * the guest's credit; admission already refuses one that would change a locked element it doesn't name
 * (guests.ts `guestEditTouchedLock`).
 */
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { RunSandbox } from "@inspa/agents";
import { EnqueueRunsRequestSchema, GuestCommandEnvelopeSchema } from "@inspa/protocol";
import type { RunAuthor, RunRecord, RunScheduler, RunWork } from "./agent/scheduler.js";
import { resolveInsideRoot } from "./context.js";
import { readAgentControls, type AgentControls } from "./controls.js";
import type { DrawnMark } from "./agent/types.js";
import { admitGuestCommand, type GuestAdmission, type GuestAuthor, type GuestCommandEnvelope, type GuestRefusal } from "./guests.js";

/** What the daemon's `work` builder gets for one guest run. */
export interface GuestRunTask {
  prompt: string;
  /** The element asked about, `file:line[:col]`, as the guest sent it. */
  target: string;
  /** The target's file, root-relative: the run's write lease. */
  file: string;
  author: RunAuthor;
  /** Always `"guest"`: put it on the edit task. */
  sandbox: RunSandbox;
}

export interface GuestHostOptions {
  root: string;
  scheduler: RunScheduler;
  /** The host's controls. Default: `.inspa/controls.json` read on every command. */
  controls?: () => Pick<AgentControls, "locks" | "guests">;
  /** The agent credited when the guest named none. */
  defaultAgent: string;
  /** The work of one guest run (the daemon's edit path, with the task's sandbox). */
  work: (task: GuestRunTask) => RunWork;
}

/** A guest run waiting for the host's approval before it starts. */
export interface HeldGuestRun {
  id: string;
  waitingFor: "host";
  author: RunAuthor;
  prompt: string;
  targets: string[];
  requestedAt: string;
}

/** Core-only codes on top of admission's: `bad-envelope` (not a command the host can read or check), `host-left`. */
export type GuestHostRefusal = GuestRefusal | "bad-envelope" | "host-left";

export type GuestReceipt =
  | { ok: true; state: "started"; runs: RunRecord[] }
  | { ok: true; state: "waiting-for-host"; held: HeldGuestRun }
  | { ok: false; code: GuestHostRefusal; reason: string; lock?: string; location?: string };

export type GuestDecision =
  | { ok: true; runs: RunRecord[] }
  | { ok: false; code: "not-found" }
  /** `approve` checks the held command again: the host may have locked its element, or turned guest runs off, since. */
  | { ok: false; code: GuestHostRefusal; reason: string; lock?: string; location?: string };

interface Held {
  record: HeldGuestRun;
  /** The parsed envelope, admitted again when the host approves. */
  envelope: GuestCommandEnvelope;
  plan: Planned[];
  budget?: RunRecord["budget"];
  marks?: RunRecord["marks"];
}

/** A mark as protocol `DrawnMarkSchema` parses it (`n` optional). */
type ProtocolMark = Omit<DrawnMark, "n"> & {
  n?: number | undefined;
  text?: string | undefined;
  src?: string | undefined;
  component?: string | undefined;
  tag?: string | undefined;
  rect?: DrawnMark["rect"] | undefined;
};

interface Planned {
  target: string;
  file: string;
}

/** The root-relative file a target names, as the edit resolves it (real path, not case-folded), or null. */
export function guestTargetFile(root: string, target: string): string | null {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(target.trim());
  if (!m || !m[1]) return null;
  try {
    const abs = resolveInsideRoot(root, m[1].replace(/\\/g, "/"));
    const rel = existsSync(abs) ? path.relative(realpathSync(root), realpathSync(abs)) : path.relative(path.resolve(root), abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join("/");
  } catch {
    return null;
  }
}

export class GuestHost {
  private readonly held = new Map<string, Held>();
  /** Every guest run this host started, so {@link hostLeaves} can stop them. */
  private readonly guestRuns = new Set<string>();
  /** Set by {@link hostLeaves}: nothing more is received or approved. */
  private left = false;

  constructor(private readonly opts: GuestHostOptions) {}

  /** Apply one envelope from Cloud's relay. Never throws on a guest's input. */
  receive(envelope: unknown): GuestReceipt {
    if (this.left) return HOST_LEFT;
    const parsed = GuestCommandEnvelopeSchema.safeParse(envelope);
    if (!parsed.success) return { ok: false, code: "bad-envelope", reason: "The guest command is not one the host understands." };
    const env = parsed.data;
    const admitted = this.admit(env);
    if (!admitted.ok) return admitted;
    if (env.command.name !== "runs.enqueue") {
      return { ok: false, code: "unknown-command", reason: "Direct edits from guests are not available yet. Prompt an agent instead." };
    }
    const input = EnqueueRunsRequestSchema.safeParse(env.command.input);
    if (!input.success) return { ok: false, code: "bad-envelope", reason: "A guest run needs a prompt and at least one target." };
    const plan: Planned[] = [];
    for (const target of input.data.targets) {
      const file = guestTargetFile(this.opts.root, target);
      if (!file) return { ok: false, code: "bad-location", location: target, reason: `${target} is not a file in the host's project.` };
      plan.push({ target, file });
    }
    const author = runAuthor(admitted.author, this.opts.defaultAgent);
    const held: Held = {
      envelope: env,
      record: {
        id: randomUUID(),
        waitingFor: "host",
        author,
        prompt: input.data.prompt,
        targets: plan.map((p) => p.target),
        requestedAt: new Date().toISOString(),
      },
      plan,
      ...(input.data.budget ? { budget: input.data.budget } : {}),
      ...(input.data.marks ? { marks: input.data.marks.map((m, i) => drawnMark(m, i)) } : {}),
    };
    if (admitted.needsApproval === "host") {
      this.held.set(held.record.id, held);
      return { ok: true, state: "waiting-for-host", held: { ...held.record } };
    }
    return { ok: true, state: "started", runs: this.start(held) };
  }

  /** The guest runs waiting for the host, oldest first. */
  waiting(): HeldGuestRun[] {
    return [...this.held.values()].map((h) => ({ ...h.record }));
  }

  /** The host approves a held guest run: it starts now. Only the host's own UI calls this. */
  approve(id: string): GuestDecision {
    const h = this.held.get(id);
    if (!h) return { ok: false, code: "not-found" };
    this.held.delete(id);
    const again = this.admit(h.envelope);
    if (!again.ok) return again;
    return { ok: true, runs: this.start(h) };
  }

  /** The host rejects a held guest run: it never starts. */
  reject(id: string): GuestDecision {
    if (!this.held.delete(id)) return { ok: false, code: "not-found" };
    return { ok: true, runs: [] };
  }

  /** The ids of the guest runs this host started. */
  runIds(): string[] {
    return [...this.guestRuns];
  }

  /**
   * The host left (the shared session closed): stop every guest run still going and drop every held one. A stopped
   * run keeps its steps on `refs/inspa/runs/<id>`; the host's own runs go on.
   */
  hostLeaves(): { stopped: string[]; dropped: string[] } {
    this.left = true;
    const dropped = [...this.held.keys()];
    this.held.clear();
    const stopped = [...this.guestRuns].filter((id) => this.opts.scheduler.stop(id, "The host left the shared session"));
    return { stopped, dropped };
  }

  /** Admission against the host's controls as they are now. Input too large or too deep to check is a refusal. */
  private admit(env: GuestCommandEnvelope): GuestAdmission | Extract<GuestReceipt, { ok: false }> {
    const controls = this.opts.controls?.() ?? readAgentControls(this.opts.root);
    try {
      return admitGuestCommand(this.opts.root, controls, env);
    } catch {
      return { ok: false, code: "bad-envelope", reason: "The guest command is too large to check against the host's locks." };
    }
  }

  private start(h: Held): RunRecord[] {
    const { scheduler, work } = this.opts;
    const handles = scheduler.enqueue({
      author: h.record.author,
      prompt: h.record.prompt,
      ...(h.budget ? { budget: h.budget } : {}),
      ...(h.marks ? { marks: h.marks } : {}),
      targets: h.plan.map((p) => ({
        target: p.target,
        scope: { files: [p.file], elements: [p.target] },
        work: work({ prompt: h.record.prompt, target: p.target, file: p.file, author: { ...h.record.author }, sandbox: "guest" }),
      })),
    });
    for (const r of handles) this.guestRuns.add(r.id);
    return handles.map((r) => r.record());
  }
}

const HOST_LEFT = { ok: false, code: "host-left", reason: "The host has left the shared session." } as const;

/** A protocol mark as the run record keeps it: numbered in the order sent when the guest left `n` out. */
function drawnMark(m: ProtocolMark, i: number): DrawnMark {
  const out: DrawnMark = { n: m.n ?? i + 1, kind: m.kind };
  if (m.text !== undefined) out.text = m.text;
  if (m.src !== undefined) out.src = m.src;
  if (m.component !== undefined) out.component = m.component;
  if (m.tag !== undefined) out.tag = m.tag;
  if (m.rect !== undefined) out.rect = m.rect;
  return out;
}

function runAuthor(a: GuestAuthor, defaultAgent: string): RunAuthor {
  return { person: a.person, agent: a.agent ?? defaultAgent };
}
