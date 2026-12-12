/**
 * The run scheduler (#13, docs/architecture.md › Agents: runs, leases and lanes; master doc › AG-Runtime): several
 * agent runs per project at once, each inside a write lease, each landing on the session as a commit.
 *
 * Life of a run here: **submit** (`queued`) → **lease** (its scope's files are free and fewer than `maxRuns` runs are
 * going: it starts; otherwise it stays `queued`, and a queued run also holds back later queued runs that overlap it,
 * so overlapping runs go in the order they were asked) → **work** (`running`: the caller's `work` drives the agent,
 * which writes the run's files in place; `ctx.commit()` records a step) → **commit** (each step a commit on
 * `refs/inspa/runs/<id>`, from the session checkpoint the run started on: that base's tree with the run's leased
 * files as they are on disk) → **land** (`landing`, one run at a time: fast-forward the session to the run's head
 * when the session has not moved since the run's base, else a three-way merge ({@link threeWay}: `git merge-tree`, or `read-tree -m` on older git); a conflict
 * leaves the session as it was and the run `conflict`, with both versions on its `merge` card, RN-7) → `landed`, the lease released and the next queued run
 * started.
 *
 * States: `queued` waits for a lease or a slot; `waiting` is a run waiting on a person: a question it asked
 * ({@link RunScheduler.ask}, the agent's `ask_designer`, RN-6) until {@link RunScheduler.answer}; it keeps its lease and
 * its slot, and never goes on past the question; `failed` is a run whose work threw, and whose one `fix` threw too when
 * it has one (its `failure` says which step was
 * held back and what the designer may pick, RN-10: the session never moves onto it; the held step is kept on
 * {@link heldStepRef} and the run's files go back to its last good step on disk, so no later run lands it) or whose lease expired (no
 * heartbeat for `leaseTtlMs`); `stopped` was stopped. Commits a run made stay on its ref whatever its end.
 *
 * Heartbeats: a run in this process (`heartbeat: "auto"`, the default) is alive while the scheduler drives it (its
 * `work`, then its last commit), and its lease is renewed on every sweep; a run driven from elsewhere (`"manual"`: an MCP agent's `claim_scope`) renews
 * only through `ctx.heartbeat()`. Once a run has ended, its `ctx.commit()` refuses, so a run that wakes up after its
 * lease expired can neither commit nor land.
 *
 * The queue (#14, master doc › AG-Features › Many prompts): {@link RunScheduler.enqueue} asks one prompt over many
 * targets, one run per target; {@link RunScheduler.reorder} moves queued runs ahead of others (running and ended runs
 * keep their place); {@link RunScheduler.subscribeQueue} hears the queued ids after every change of the queue.
 *
 * Budgets (#14, master doc › AG-Features › Staying in control › Budgets per run): a run's `budget` is a ceiling on its
 * tokens (`inputTokens + outputTokens`) and dollars (`costUsd`, only when the provider reports it). The usage a step
 * records (`ctx.commit(summary, usage)`, that step's share) adds up on `usage`; `work`'s own `usage`, when it hands one
 * back, is the run's total. Once the usage reaches the ceiling the run is `stopped` with `stopReason: "budget"`: its
 * steps stay on its ref and it does not land, also when only its final usage crossed the ceiling.
 *
 * The session's ceiling (#14, AG-Features › Budgets per run: "per run and per session"; AG-Runtime › Over budget):
 * {@link RunSchedulerOptions.sessionBudget} caps the usage of every run this scheduler has had, ended ones too, added
 * up ({@link RunScheduler.sessionUsage}). A run whose step takes the session to its ceiling stops there like a run at its
 * own ceiling (`stopped`, `stopReason: "budget"`, its steps kept); every other going run stops at its next step, and no
 * queued run starts while the session is at its ceiling (they stay queued, with no `waitingOn`). Lane runs that are done
 * working still land, and an MCP client's claim (`heartbeat: "manual"`, whose usage the scheduler does not see) is
 * still granted. A function is read each time, so raising or removing the ceiling starts the queue again (within one
 * lease sweep). The total lives as long as the scheduler: a daemon restart starts it from 0.
 *
 * Lanes (#144, master doc › AG-Runtime › Lease rules; AG-Features › Many agents › Lanes when work overlaps): when
 * {@link RunSchedulerOptions.lanes} allows them, a queued run whose files are under another run's write lease does not
 * wait: it works in its own git worktree (`lane`: `<root>/.inspa/worktrees/<id>`, git-ignored, detached at the session
 * checkpoint it starts from) that shares the project's `node_modules` (a symlink, no install) and, when a dev-server
 * starter is given, runs its own dev server on a free port. Its steps commit on its ref as any run's do. Once its work
 * is done it waits for the lease and lands like any run (fast-forward, else a three-way merge); landed, its files are
 * written into the main tree; a conflict ends it `conflict` with both heads kept on their refs and the main tree left
 * as the holder made it. The worktree and its dev server go when the run ends (its commits stay on its ref); a lane
 * left by a crash is removed when the next scheduler for the project starts. Lanes are on top of `maxRuns` (default 3
 * lanes); an overlapping run with no lane free queues. Only runs the scheduler drives (`heartbeat: "auto"`) get lanes.
 *
 * Not here yet (the rest of #13, #14 and their follow-ups): `runEdit` and the local API going through this scheduler
 * instead of the one-edit-per-root `running` map in `../edit/run.ts`, `run.*` events, element-level leases.
 * {@link RunRecord} mirrors `@inspa/protocol`'s `RunRecordSchema` by hand; a question is checked with its `RunQuestionSchema`.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LeaseTable, leaseKey, type Lease, type LeaseScope } from "@inspa/agents";
import { RunQuestionSchema } from "@inspa/protocol";
import { getFreePort, type DevServerStarter, type RunningDevServer } from "../devserver.js";
import type { NeedsApproval } from "../edit/events.js";
import { repoPaths } from "../edit/git.js";
import { RUN_REF_PREFIX } from "../edit/held-runs.js";
import { ensureScratchDir, SCRATCH_DIR } from "../scratch.js";
import { recordCheckpoint, SessionMovedError, type CheckpointInput, type Session } from "../session/session.js";
import { ACTIVE_RUN_STATES, type RunState } from "@inspa/agents";
import { mergeSnippets, whose, type RunMerge } from "./merge-card.js";
import type { AgentUsage, DrawnMark, MentionRefs } from "./types.js";

export type { RunState } from "@inspa/agents";
export type { RunMerge, RunMergeVersion } from "./merge-card.js";

/** Runs at once on the main tree (master doc › AG-Runtime › Lease rules › Limits). */
export const DEFAULT_MAX_RUNS = 3;
/** Lanes at once, when lanes are allowed (master doc › AG-Runtime › Lease rules › Limits). */
export const DEFAULT_MAX_LANES = 3;
/** Beside each lane's folder under `.inspa/worktrees/`: marks it a lane, so a crashed one is found and removed. */
const LANE_MARK = ".lane";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const IDENTITY = { GIT_AUTHOR_NAME: "Inspa", GIT_AUTHOR_EMAIL: "inspa@localhost", GIT_COMMITTER_NAME: "Inspa", GIT_COMMITTER_EMAIL: "inspa@localhost" };
/** How many times landing builds again when the session moved while it merged. */
const LAND_ATTEMPTS = 5;

/** Who asked for a run and what ran it (`RunAuthorSchema`). */
export interface RunAuthor {
  person?: string;
  agent: string;
  model?: string;
}

/** The run record (`@inspa/protocol` `RunRecordSchema`), plus what the scheduler adds below `parentRunId`. */
export interface RunRecord {
  id: string;
  sessionId?: string;
  author: RunAuthor;
  prompt: string;
  /** The elements asked about, `file:line[:col]`. */
  targets: string[];
  marks: DrawnMark[];
  mentions?: MentionRefs;
  /** `files` is what the run holds a write lease on, root-relative. */
  scope: { files: string[]; elements: string[] };
  /** `main` (the one working tree), or the absolute path of the run's worktree lane. */
  lane: string;
  /** The session checkpoint it started from; absent while queued. */
  base?: string;
  /** The tip of `refs/inspa/runs/<id>`; absent until its first step. */
  head?: string;
  state: RunState;
  budget?: { tokens?: number; usd?: number };
  usage?: AgentUsage;
  needsApproval?: NeedsApproval;
  parentRunId?: string;
  /** Scheduler only (not in the protocol record yet): files it only reads (shared lease). */
  reads?: string[];
  /** Scheduler only: once `landed`, the session step it became and how. Absent for a run that changed nothing. */
  landed?: { step: number; sha: string; how: "fast-forward" | "merge" };
  /** Scheduler only: for `conflict`, the files both the session and the run changed. */
  conflict?: { files: string[] };
  /** While `waiting`: the question it asked, until it is answered. */
  question?: RunQuestion;
  /** For `failed` when its work threw: the step held back and the choices. */
  failure?: RunFailure;
  /** Scheduler only: for `failed` when its work threw, the held-back step's commit on {@link heldStepRef}; absent when it changed nothing. */
  heldStep?: string;
  /** Scheduler only: why it `failed` or was `stopped`. */
  error?: string;
  /** Why it was `stopped`: `budget` when it reached its ceiling; absent when a person (or the scheduler closing) stopped it. */
  stopReason?: "budget";
  /** For `conflict`: both versions of the element the run and the session clashed on (RN-7); absent when they could not be read. */
  merge?: RunMerge;
  /**
   * What it waits for (RN-3 Waiting card, `@inspa/protocol` `RunWaitSchema`): while `queued` because another run holds
   * (or is about to hold) its files, and while `running` in a lane whose work is done and waits for the holder's lease
   * to land. Absent while it waits only for a free slot, and once it goes.
   */
  waitingOn?: RunWait;
  /** Scheduler only: ISO times. */
  queuedAt: string;
  startedAt?: string;
  endedAt?: string;
}

/** What a waiting run waits for (`@inspa/protocol` `RunWaitSchema`): the run in its way, whose it is, and on what. */
export interface RunWait {
  runId?: string;
  /** The holder's name: the person who asked for it, else its agent ("Maya", "Claude Code"). */
  holder: string;
  /** The files it waits for, by name: "StatusPill.tsx", "StatusPill.tsx and 2 more files". */
  scope: string;
}

/** The longest one-line text a run event carries (`@inspa/protocol` `MAX_RUN_LINE`). */
const MAX_WAIT_LINE = 200;

/** What a run asks the designer (`@inspa/protocol` `RunQuestionSchema`, RN-6). */
export interface RunQuestion {
  questionId: string;
  text: string;
  /** Shown as buttons beside the answer field. At most `@inspa/protocol` `MAX_QUICK_ANSWERS`. */
  quickAnswers?: string[];
  /** The element it is about, `file:line[:col]`. */
  target?: string;
}

/** {@link RunScheduler.ask}: a question; its id is made up when absent. */
export type RunQuestionInput = Omit<RunQuestion, "questionId"> & { questionId?: string };

/** What a failure card offers (`@inspa/protocol` `RunFailureChoiceSchema`, RN-10). */
export type RunFailureChoice = "fix" | "undo-step" | "retry-from-last-good";

/** A step held back from the session because the run's work threw (`@inspa/protocol` `RunFailureSchema`, RN-10). */
export interface RunFailure {
  /** The step held back, 1-based. */
  step: number;
  error: { kind?: string; message: string; location?: string };
  /** The agent already tried one fix itself. */
  triedFix: boolean;
  /** `retry-from-last-good` only when an earlier step was committed. */
  choices: RunFailureChoice[];
  /** Where the held step is kept ({@link heldStepRef}, `refs/inspa/held-steps/<id>`), when it changed a file. Its last good step is the run's `head`. */
  ref?: string;
}

/** {@link RunScheduler.answer}: `ok`, no such run (404), or the run is not waiting on that question (409). */
export type RunAnswerResult = "ok" | "not-found" | "not-asked";

/** What the run's `work` gets. */
export interface RunContext {
  readonly id: string;
  /** Absolute project root: the run writes its files here, in place. */
  readonly root: string;
  /** The session checkpoint the run started from. */
  readonly base: string;
  /** Aborted when the run is stopped or its lease expires. */
  readonly signal: AbortSignal;
  /** The run is alive: renew its lease. Also call it on every agent event. */
  heartbeat(): void;
  /**
   * Record a step: a commit on `refs/inspa/runs/<id>` of the run's files as they are on disk. Undefined when they are
   * as the last step (or the base) left them. Throws once the run has ended. `usage` is what this step cost: it adds
   * up on the run's `usage`, and a run that reaches its budget stops there (its steps kept).
   */
  commit(summary?: string, usage?: AgentUsage): Promise<string | undefined>;
  /**
   * Ask the designer and wait (RN-6): the run is `waiting` until {@link RunScheduler.answer}, then `running` again.
   * Resolves with the answer; rejects when the run ends first (stopped, or the scheduler closed).
   */
  ask(question: RunQuestionInput): Promise<string>;
  /** The run's record as it is now. */
  record(): RunRecord;
}

/** What `work` may hand back: the step's summary and cost, and anything else the session step should record. */
export interface RunWorkResult {
  summary?: string;
  usage?: AgentUsage;
  step?: Partial<CheckpointInput>;
}

export type RunWork = (ctx: RunContext) => Promise<RunWorkResult | void>;

/** What {@link RunRequest.fix} is told about the step that threw (RN-10). */
export interface RunFixAttempt {
  /** The step that threw, 1-based. */
  step: number;
  error: RunFailure["error"];
}

/** The agent's one try at fixing a step that threw, with the broken files still on disk (RN-10). */
export type RunFix = (ctx: RunContext, failed: RunFixAttempt) => Promise<RunWorkResult | void>;

export interface RunRequest {
  /** Default: a random UUID. Must match `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$`. */
  id?: string;
  author: RunAuthor;
  prompt: string;
  targets?: string[];
  marks?: DrawnMark[];
  mentions?: MentionRefs;
  /** The files the run writes (its write lease) and the elements asked about. */
  scope: { files: string[]; elements?: string[] };
  /** Files it only reads: shared with other readers, held back from writers. */
  reads?: string[];
  budget?: RunRecord["budget"];
  parentRunId?: string;
  /** `auto` (default): alive while the scheduler drives it. `manual`: alive only through `ctx.heartbeat()` and its commits. */
  heartbeat?: "auto" | "manual";
  work: RunWork;
  /**
   * RN-10, master doc › E11 Runs › RN-10 (Simple): "The agent tries one fix itself first". When `work` throws, `fix`
   * runs once, on the same context, with the broken files still on disk. If it resolves, the run goes on as if `work`
   * had (its result is the run's: the step commits and lands). If it throws too, the step is held back and the failure
   * card says `triedFix: true`, with the fix's error. Absent: a throw holds the step back at once (`triedFix: false`).
   * The `usage` it hands back is the fix's own share: it adds up on the run's `usage` (unlike `work`'s, the total).
   */
  fix?: RunFix;
}

/** One target of {@link RunScheduler.enqueue}: the element asked about and the files its run writes. */
export interface RunTarget {
  id?: string;
  /** The element asked about, `file:line[:col]`. */
  target: string;
  scope: RunRequest["scope"];
  reads?: string[];
  work: RunWork;
}

/** {@link RunScheduler.enqueue}: one prompt (and author, marks, budget) over many targets. */
export type RunEnqueueRequest = Omit<RunRequest, "id" | "targets" | "scope" | "reads" | "work"> & { targets: RunTarget[] };

export interface RunHandle {
  readonly id: string;
  record(): RunRecord;
  /** Resolves with the record once the run has ended (`landed`, `conflict`, `failed` or `stopped`). Never rejects. */
  readonly done: Promise<RunRecord>;
  stop(reason?: string): void;
}

export interface RunSchedulerOptions {
  /** Project root (inside a git work tree). */
  root: string;
  /** The session runs start on and land on. */
  session: () => Session | Promise<Session>;
  /** Runs going at once (running or landing). Default 3. */
  maxRuns?: number;
  /** Lease lifetime without a heartbeat. Default 30 s. */
  leaseTtlMs?: number;
  /** How often expired leases are swept. Default a third of the lease lifetime, at most 1 s. */
  sweepMs?: number;
  /** The clock (epoch ms). */
  now?: () => number;
  isDesignSystemFile?: (file: string) => boolean;
  /** Every change of a run's record. */
  onChange?: (run: RunRecord) => void;
  /** Lanes are allowed (the user's setting): an overlapping run works in its own worktree. Absent: it queues. */
  lanes?: RunLaneOptions;
  /**
   * The session's ceiling: on the usage of all its runs added up. A function is read each time (a setting changed while
   * the scheduler runs applies at once; a throw counts as no ceiling). Absent: none.
   */
  sessionBudget?: RunRecord["budget"] | (() => RunRecord["budget"] | undefined);
}

/** {@link RunSchedulerOptions.lanes}. */
export interface RunLaneOptions {
  /**
   * Lanes at once. Default 3. The next overlapping run queues. A function is read each time a run may take a lane,
   * so a setting changed while the scheduler runs applies to the next run (0: lanes off for now).
   */
  max?: number | (() => number);
  /** Starts a lane's dev server in its app root on a free port; stopped when the lane closes. Absent: none. */
  startDevServer?: DevServerStarter;
}

/** A run's worktree lane. */
interface Lane {
  /** The worktree, `<root>/.inspa/worktrees/<id>`. */
  dir: string;
  /** The app root inside it (the worktree plus the project's path in the repo). */
  root?: string;
  server?: RunningDevServer;
  /** Settles once the worktree (and its dev server) are set up, or setting up failed. */
  ready?: Promise<unknown>;
  /** The worktree has been removed: the lane is free again. */
  closed: boolean;
}

const ENDED: readonly RunState[] = ["landed", "conflict", "failed", "stopped"];

interface Entry {
  run: RunRecord;
  req: RunRequest;
  scope: LeaseScope;
  controller: AbortController;
  /** Ended (or ending): nothing may commit or land any more. */
  over: boolean;
  steps: number;
  /** The tree of its leased files as they were on disk when it started (on its base): what a failure before its first step puts back. */
  start?: string;
  /** The question it waits on: its id and how to hand the answer back. */
  pending?: { questionId: string; answer: (a: string) => void; fail: (err: unknown) => void };
  /** Set when it works in a worktree lane. */
  lane?: Lane;
  /** A lane run whose work is done, waiting for its write lease to land: called once it holds it. */
  landWait?: () => void;
  resolve: (r: RunRecord) => void;
  done: Promise<RunRecord>;
}

class RunEnded extends Error {
  constructor(readonly state: RunState) {
    super(`The run has ended (${state}).`);
    this.name = "RunEnded";
  }
}

function git(
  cwd: string,
  args: string[],
  opts: { env?: Record<string, string>; input?: string; ok?: number[] } = {},
): Promise<{ code: number; out: string; raw: Buffer; err: string }> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-c", "core.quotepath=off", "-c", "core.splitIndex=false", ...args], {
      cwd,
      env: { ...process.env, ...opts.env },
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => fail(new Error(`Could not run git: ${e.message}`)));
    child.on("close", (code) => {
      const raw = Buffer.concat(out);
      const res = { code: code ?? -1, out: raw.toString(), raw, err: Buffer.concat(err).toString().trim() };
      if ((opts.ok ?? [0]).includes(res.code)) done(res);
      else fail(new Error(`git ${args[0]} failed: ${res.err}`));
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.input);
    }
  });
}

const text = async (cwd: string, args: string[], opts?: Parameters<typeof git>[2]) => (await git(cwd, args, opts)).out.trim();

/** Where a failed run's held-back step is kept (RN-10): off the run's ref, off the session and off disk. */
export const HELD_STEP_REF_PREFIX = "refs/inspa/held-steps/";

/** The ref a failed run's held-back step is kept on. */
export function heldStepRef(id: string): string {
  if (!ID_RE.test(id)) throw new Error(`Not a run id: ${JSON.stringify(id)}`);
  return `${HELD_STEP_REF_PREFIX}${id}`;
}

/** The ref a run's steps are committed on. */
export function runRef(id: string): string {
  if (!ID_RE.test(id)) throw new Error(`Not a run id: ${JSON.stringify(id)}`);
  return `${RUN_REF_PREFIX}${id}`;
}

export class RunScheduler {
  readonly root: string;
  readonly maxRuns: number;
  /** Lanes at once now; 0 when lanes are not allowed. */
  get maxLanes(): number {
    if (!this.opts.lanes) return 0;
    const max = this.opts.lanes.max ?? DEFAULT_MAX_LANES;
    let n: number;
    try {
      n = typeof max === "function" ? max() : max;
    } catch {
      n = 0; // a setting that can't be read: no new lane
    }
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  }
  private readonly leases: LeaseTable;
  /** Removing lanes a crash left behind: new lanes wait for it. */
  private readonly laneSweep: Promise<void>;
  private readonly entries = new Map<string, Entry>();
  private readonly order: string[] = [];
  private readonly listeners = new Set<(run: RunRecord) => void>();
  private readonly queueListeners = new Set<(queued: string[]) => void>();
  private lastQueue = "";
  private readonly sweeper: ReturnType<typeof setInterval>;
  private landing: Promise<unknown> = Promise.resolve();
  private closed = false;
  /** Queued runs are held because the session is at its ceiling: each sweep looks again (the ceiling may be raised). */
  private heldByBudget = false;

  constructor(private readonly opts: RunSchedulerOptions) {
    this.root = resolve(opts.root);
    this.maxRuns = Math.max(1, Math.floor(opts.maxRuns ?? DEFAULT_MAX_RUNS));
    // Lanes a crash left behind go whenever lanes may be used at all (the setting may turn them on later).
    this.laneSweep = opts.lanes
      ? cleanupLanes(this.root).then(
          () => undefined,
          () => undefined,
        )
      : Promise.resolve();
    this.leases = new LeaseTable({ ttlMs: opts.leaseTtlMs, now: opts.now, isDesignSystemFile: opts.isDesignSystemFile });
    if (opts.onChange) this.listeners.add(opts.onChange);
    const every = opts.sweepMs ?? Math.min(1000, Math.max(10, Math.floor(this.leases.ttlMs / 3)));
    this.sweeper = setInterval(() => this.sweep(), every);
    this.sweeper.unref?.();
  }

  /** Ask for a run. It starts at once when its files are free and a slot is open, else it queues. */
  submit(req: RunRequest): RunHandle {
    if (this.closed) throw new Error("The run scheduler is closed.");
    const id = req.id ?? randomUUID();
    runRef(id);
    if (this.entries.has(id)) throw new Error(`A run ${id} already exists.`);
    const files = [...new Set(req.scope.files.map(leaseKey))].sort();
    if (!files.length) throw new Error("A run needs at least one file in its scope.");
    const reads = [...new Set((req.reads ?? []).map(leaseKey))].filter((f) => !files.includes(f)).sort();
    const run: RunRecord = {
      id,
      author: { ...req.author },
      prompt: req.prompt,
      targets: [...(req.targets ?? [])],
      marks: [...(req.marks ?? [])],
      ...(req.mentions ? { mentions: req.mentions } : {}),
      scope: { files, elements: [...(req.scope.elements ?? [])] },
      lane: "main",
      state: "queued",
      ...(req.budget ? { budget: { ...req.budget } } : {}),
      ...(req.parentRunId ? { parentRunId: req.parentRunId } : {}),
      ...(reads.length ? { reads } : {}),
      queuedAt: new Date().toISOString(),
    };
    let resolveDone!: (r: RunRecord) => void;
    const done = new Promise<RunRecord>((r) => (resolveDone = r));
    const entry: Entry = {
      run,
      req,
      scope: { write: files, read: reads },
      controller: new AbortController(),
      over: false,
      steps: 0,
      resolve: resolveDone,
      done,
    };
    this.entries.set(id, entry);
    this.order.push(id);
    this.changed(entry);
    this.pump();
    return { id, record: () => this.snapshot(entry), done, stop: (reason) => this.stop(id, reason) };
  }

  /**
   * One prompt over many targets: one run per target, asked in the order given, each with its own scope and work.
   * Every target is checked before any run is asked, so a bad one asks none.
   */
  enqueue(req: RunEnqueueRequest): RunHandle[] {
    const { targets, ...shared } = req;
    if (this.closed) throw new Error("The run scheduler is closed.");
    if (!targets.length) throw new Error("Enqueue needs at least one target.");
    const ids = new Set<string>();
    for (const t of targets) {
      if (!t.scope.files.length) throw new Error(`The run for ${t.target} needs at least one file in its scope.`);
      if (t.id === undefined) continue;
      runRef(t.id);
      if (this.entries.has(t.id) || ids.has(t.id)) throw new Error(`A run ${t.id} already exists.`);
      ids.add(t.id);
    }
    return targets.map((t) =>
      this.submit({ ...shared, ...(t.id ? { id: t.id } : {}), targets: [t.target], scope: t.scope, ...(t.reads ? { reads: t.reads } : {}), work: t.work }),
    );
  }

  /** The queued runs' ids, in the order they will start. */
  queued(): string[] {
    return this.order.filter((id) => {
      const e = this.entries.get(id)!;
      return !e.over && e.run.state === "queued";
    });
  }

  /**
   * Put queued runs in a new order: `ids` (queued runs only) go first, in that order, then the other queued runs as
   * they were. Running and ended runs keep their place. False, and nothing moves, when an id is not a queued run.
   */
  reorder(ids: string[]): boolean {
    const queued = this.queued();
    if (new Set(ids).size !== ids.length || ids.some((id) => !queued.includes(id))) return false;
    const next = [...ids, ...queued.filter((id) => !ids.includes(id))];
    let i = 0;
    for (let k = 0; k < this.order.length; k++) if (queued.includes(this.order[k]!)) this.order[k] = next[i++]!;
    this.queueChanged();
    this.pump();
    return true;
  }

  /**
   * Run in a lane (`runs.runInLane`): a queued run waiting on another run's files starts now in its own worktree, ahead
   * of the queue, when lanes are allowed and one is free. False, and nothing changes, otherwise (not queued, not
   * waiting on a run, an MCP client's run, or no lane free).
   */
  runInLane(id: string): boolean {
    const e = this.entries.get(id);
    if (!e || e.over || e.run.state !== "queued" || !e.run.waitingOn || !this.laneFor(e)) return false;
    this.openLaneNow(e);
    this.pump();
    return true;
  }

  /** Listen to the queue: the queued ids in order, after every change of it. Returns the unsubscribe. */
  subscribeQueue(fn: (queued: string[]) => void): () => void {
    this.queueListeners.add(fn);
    return () => this.queueListeners.delete(fn);
  }

  get(id: string): RunRecord | undefined {
    const e = this.entries.get(id);
    return e && this.snapshot(e);
  }

  /** Every run, in the order they were asked. */
  list(): RunRecord[] {
    return this.order.map((id) => this.snapshot(this.entries.get(id)!));
  }

  /** The leases held now. */
  heldLeases(): Lease[] {
    return this.leases.list();
  }

  /** Listen to every change of a run's record. Returns the unsubscribe. */
  subscribe(fn: (run: RunRecord) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Heartbeat from outside `work` (an MCP agent's `report_progress`). False when the run holds no lease. */
  heartbeat(id: string): boolean {
    const e = this.entries.get(id);
    return !!e && !e.over && this.leases.renew(id);
  }

  /**
   * A going run asks the designer (RN-6, the agent's `ask_designer`): it is `waiting`, with `question` on its record,
   * until {@link answer}. Resolves with the answer; rejects when the run is not going, already waits on a question,
   * the question is not one the card can show, or the run ends before it is answered.
   */
  ask(id: string, input: RunQuestionInput): Promise<string> {
    const e = this.entries.get(id);
    if (!e) return Promise.reject(new Error(`No run ${id}.`));
    if (e.pending) return Promise.reject(new Error(`The run ${id} already waits on question ${e.pending.questionId}.`));
    if (e.over || e.run.state !== "running") return Promise.reject(new Error(`The run ${id} is ${e.run.state}: only a running run asks.`));
    let question: RunQuestion;
    try {
      question = checkQuestion(input);
    } catch (err) {
      return Promise.reject(err);
    }
    return new Promise<string>((answer, fail) => {
      e.pending = { questionId: question.questionId, answer, fail };
      e.run.state = "waiting";
      e.run.question = question;
      this.leases.renew(id);
      this.changed(e);
    });
  }

  /** Answer the question a waiting run asked (`runs.answer`): the run is `running` again and goes on. */
  answer(id: string, questionId: string, answer: string): RunAnswerResult {
    const e = this.entries.get(id);
    if (!e) return "not-found";
    const p = e.pending;
    if (e.over || !p || p.questionId !== questionId) return "not-asked";
    e.pending = undefined;
    delete e.run.question;
    e.run.state = "running";
    this.leases.renew(id);
    this.changed(e);
    p.answer(answer);
    return "ok";
  }

  /** Stop a run: a queued one never starts; a going one is aborted. Its commits stay on its ref. */
  stop(id: string, reason = "Stopped"): boolean {
    const e = this.entries.get(id);
    if (!e || e.over || e.run.state === "landing") return false;
    this.end(e, "stopped", { error: reason });
    return true;
  }

  /** Stop all: every queued and going run (runs landing finish landing). The ids it stopped. */
  stopAll(reason = "Stopped"): string[] {
    return [...this.order].filter((id) => this.stop(id, reason));
  }

  /** Cancel a run (`runs.cancel`): the same as {@link stop}, with its own reason. */
  cancel(id: string): boolean {
    return this.stop(id, "Cancelled");
  }

  /** Settles once every run asked so far has ended and its end is done (a lane's worktree and dev server gone). */
  settled(): Promise<void> {
    return Promise.all([...this.entries.values()].map((e) => e.done)).then(() => undefined);
  }

  /** Stop every run and the lease sweep. */
  close(): void {
    this.closed = true;
    clearInterval(this.sweeper);
    this.stopAll("The run scheduler closed.");
  }

  private snapshot(e: Entry): RunRecord {
    return structuredClone(e.run);
  }

  private changed(e: Entry): void {
    const snap = this.snapshot(e);
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // A listener never breaks the scheduler.
      }
    }
    this.queueChanged();
  }

  /** Tell queue listeners when the queued ids (or their order) changed. */
  private queueChanged(): void {
    const queued = this.queued();
    const key = queued.join(",");
    if (key === this.lastQueue) return;
    this.lastQueue = key;
    for (const fn of this.queueListeners) {
      try {
        fn([...queued]);
      } catch {
        // A listener never breaks the scheduler.
      }
    }
  }

  /** The usage of every run this scheduler has had (ended ones too), added up: what the session's ceiling is on. */
  sessionUsage(): { tokens: number; usd: number } {
    let tokens = 0;
    let usd = 0;
    for (const e of this.entries.values()) {
      const u = e.run.usage;
      if (!u) continue;
      tokens += (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
      usd += u.costUsd ?? 0;
    }
    return { tokens, usd };
  }

  /** The session's ceiling now, if any. */
  private get sessionBudget(): RunRecord["budget"] | undefined {
    const b = this.opts.sessionBudget;
    if (typeof b !== "function") return b;
    try {
      return b();
    } catch {
      return undefined; // a setting that can't be read: no ceiling
    }
  }

  /** Why the session's runs, added up, reached the session's ceiling, if they did. */
  private overSession(): string | undefined {
    const budget = this.sessionBudget;
    if (!budget || (budget.tokens === undefined && budget.usd === undefined)) return undefined;
    const used = this.sessionUsage();
    if (budget.tokens !== undefined && used.tokens >= budget.tokens)
      return `The session reached its budget of ${budget.tokens} tokens (${used.tokens} used by its runs).`;
    if (budget.usd !== undefined && used.usd >= budget.usd)
      return `The session reached its budget of $${budget.usd} ($${used.usd.toFixed(4)} used by its runs).`;
    return undefined;
  }

  /** Why the run's usage reached its ceiling, or the session's, if it did. */
  private overBudget(run: RunRecord): string | undefined {
    const { budget, usage } = run;
    if (budget && usage) {
      const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
      if (budget.tokens !== undefined && tokens >= budget.tokens) return `It reached its budget of ${budget.tokens} tokens (${tokens} used).`;
      if (budget.usd !== undefined && usage.costUsd !== undefined && usage.costUsd >= budget.usd)
        return `It reached its budget of $${budget.usd} ($${usage.costUsd.toFixed(4)} used).`;
    }
    return this.overSession();
  }

  /** Stop the run at its ceiling, its steps kept on its ref. True when it stopped. */
  private stopAtBudget(e: Entry): boolean {
    const why = this.overBudget(e.run);
    if (!why || e.over) return false;
    this.end(e, "stopped", { error: why, stopReason: "budget" });
    return true;
  }

  private going(): number {
    let n = 0;
    for (const e of this.entries.values()) if (!e.lane && !e.over && e.run.state !== "queued" && ACTIVE_RUN_STATES.includes(e.run.state)) n++;
    return n;
  }

  /** Lanes open now (a lane counts until its worktree is gone). */
  private lanesOpen(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.lane && !e.lane.closed) n++;
    return n;
  }

  /** Start every queued run that can start, oldest first. A run that can't go says what it waits for. */
  private pump(): void {
    if (this.closed) return;
    // At the session's ceiling no run inspa drives starts; they wait for the ceiling to be raised.
    const sessionOver = this.overSession() !== undefined;
    this.heldByBudget = false;
    const ahead: { id: string; scope: LeaseScope }[] = [];
    /** Lane runs still working: they hold no lease yet, but a later run on their files lands after them. */
    const lanesWorking: { id: string; scope: LeaseScope }[] = [];
    const overlapping = (list: { id: string; scope: LeaseScope }[], scope: LeaseScope) =>
      list.filter((o) => this.leases.overlaps(o.scope, scope)).map((o) => o.id);
    for (const id of this.order) {
      const e = this.entries.get(id)!;
      if (e.over) continue;
      if (e.lane && !e.landWait && e.run.state !== "queued" && e.run.state !== "landing") {
        lanesWorking.push({ id, scope: e.scope });
        continue;
      }
      const queuedAhead = overlapping(ahead, e.scope);
      if (e.landWait) {
        // A lane run done working takes the lease to land as soon as it is free, before later runs.
        if (!queuedAhead.length && this.leases.acquire(id, e.scope).ok) {
          const go = e.landWait;
          e.landWait = undefined;
          delete e.run.waitingOn; // its landing tells listeners
          go();
        } else {
          this.waitOn(e, [...this.leases.blockers(e.scope, id), ...queuedAhead]);
          ahead.push({ id, scope: e.scope });
        }
        continue;
      }
      if (e.run.state !== "queued") continue;
      if (sessionOver && (e.req.heartbeat ?? "auto") === "auto") {
        // Held for the session's budget, not by another run: it names none, and keeps its place.
        this.heldByBudget = true;
        this.waitOn(e, []);
        ahead.push({ id, scope: e.scope });
        continue;
      }
      if (queuedAhead.length) {
        // An earlier queued run takes these files first; the run that holds them now is the one to name, if any.
        this.waitOn(e, [...this.leases.blockers(e.scope, id), ...queuedAhead]);
        ahead.push({ id, scope: e.scope });
        continue;
      }
      const holders = [...this.leases.blockers(e.scope, id), ...overlapping(lanesWorking, e.scope)];
      const held = holders.length > 0;
      if (!held && this.going() < this.maxRuns && this.leases.acquire(id, e.scope).ok) this.start(e);
      else if (held && this.laneFor(e)) this.openLaneNow(e);
      else {
        // Held: it names the run in its way. Not held: it only waits for a free slot (Queued, no holder).
        this.waitOn(e, holders);
        ahead.push({ id, scope: e.scope });
      }
    }
  }

  /** Set what the run waits for: the first of `ids` still in the scheduler, or nothing. Tells listeners when it changed. */
  private waitOn(e: Entry, ids: string[]): void {
    let wait: RunWait | undefined;
    for (const id of ids) {
      const other = this.entries.get(id);
      if (!other || id === e.run.id) continue;
      wait = this.waitFor(e, other);
      break;
    }
    if (JSON.stringify(wait) === JSON.stringify(e.run.waitingOn)) return;
    if (wait) e.run.waitingOn = wait;
    else delete e.run.waitingOn;
    this.changed(e);
  }

  /** What `e` waits for while `other` holds (or is about to hold) some of its files. */
  private waitFor(e: Entry, other: Entry): RunWait {
    const files = [
      ...e.scope.write.filter((f) => this.leases.overlaps({ write: [f] }, other.scope)),
      ...(e.scope.read ?? []).filter((f) => this.leases.overlaps({ write: [], read: [f] }, other.scope)),
    ];
    const shown = files.length ? files : e.run.scope.files;
    const name = shown[0]!.split("/").pop() || shown[0]!;
    const more = shown.length - 1;
    const scope = more > 0 ? `${name} and ${more} more ${more === 1 ? "file" : "files"}` : name;
    const holder = (other.run.author.person?.trim() || other.run.author.agent.trim() || "Another run").replace(/[\r\n]+/g, " ");
    return { runId: other.run.id, holder: holder.slice(0, MAX_WAIT_LINE), scope: scope.slice(0, MAX_WAIT_LINE) };
  }

  /** Start a run in its own lane (its worktree is made when it starts). */
  private openLaneNow(e: Entry): void {
    e.lane = { dir: join(this.root, SCRATCH_DIR, "worktrees", e.run.id), closed: false };
    e.run.lane = e.lane.dir;
    this.start(e);
  }

  /** Whether a run whose files are held may open a lane now. */
  private laneFor(e: Entry): boolean {
    if ((e.req.heartbeat ?? "auto") !== "auto") return false;
    const max = this.maxLanes;
    return max > 0 && this.lanesOpen() < max;
  }

  private start(e: Entry): void {
    delete e.run.waitingOn;
    e.run.state = "running";
    e.run.startedAt = new Date().toISOString();
    this.changed(e);
    void this.drive(e);
  }

  /** Expired leases end their runs as failed; runs in this process that are still working renew theirs. */
  private sweep(): void {
    for (const e of this.entries.values()) {
      if (e.over) continue;
      // An in-process run is alive while the scheduler drives it (its work, then its last commit and its landing); a
      // run waiting on a person is alive however long they take.
      if (e.run.state === "landing" || e.run.state === "waiting" || (e.run.state === "running" && (e.req.heartbeat ?? "auto") === "auto"))
        this.leases.renew(e.run.id);
    }
    for (const id of this.leases.expired()) {
      const e = this.entries.get(id);
      if (!e || e.over) {
        this.leases.release(id);
        continue;
      }
      this.end(e, "failed", { error: `Its lease expired: no heartbeat for ${Math.round(this.leases.ttlMs / 1000)} s.` });
    }
    // Runs held for the session's budget start once the ceiling is raised or taken off.
    if (this.heldByBudget && this.overSession() === undefined) this.pump();
  }

  /** End a run: its state, its lease released, its work aborted, the next queued run started. */
  private end(e: Entry, state: RunState, extra: Partial<RunRecord> = {}): void {
    if (e.over) return;
    e.over = true;
    const pending = e.pending;
    e.pending = undefined;
    delete e.run.question;
    delete e.run.waitingOn;
    Object.assign(e.run, extra, { state, endedAt: new Date().toISOString() });
    this.leases.release(e.run.id);
    if (!e.controller.signal.aborted) e.controller.abort(new RunEnded(state));
    e.landWait = undefined;
    this.changed(e);
    const snap = this.snapshot(e);
    pending?.fail(new RunEnded(state));
    // A lane's run is done once its worktree and dev server are gone; its lane frees up then.
    if (e.lane)
      void this.closeLane(e).finally(() => {
        e.resolve(snap);
        this.pump();
      });
    else e.resolve(snap);
    this.pump();
  }

  /**
   * Open the run's lane: a worktree detached at `base` (the session checkpoint it starts from), the project's
   * `node_modules` linked in, and its dev server on a free port when a starter was given. Returns its app root.
   */
  private async openLane(e: Entry, base: string): Promise<string> {
    const lane = e.lane!;
    const ready = (async () => {
      await this.laneSweep;
      const { top, prefix } = await repoPaths(this.root);
      await ensureScratchDir(this.root);
      await mkdir(dirname(lane.dir), { recursive: true });
      await writeFile(lane.dir + LANE_MARK, `${e.run.id}\n`);
      await git(top, ["worktree", "add", "--detach", "--quiet", lane.dir, base]);
      const root = resolve(lane.dir, prefix);
      await mkdir(root, { recursive: true });
      // The lane shares the package store: no install.
      for (const [from, to] of [
        [this.root, root],
        [top, lane.dir],
      ] as const) {
        const src = join(from, "node_modules");
        const dst = join(to, "node_modules");
        if (existsSync(src) && !existsSync(dst)) await symlink(src, dst, "junction");
      }
      lane.root = root;
      const start = this.opts.lanes?.startDevServer;
      // A dev server that can't start leaves the lane without one: the run's work and landing don't need it.
      if (start && !e.over) lane.server = await start({ cwd: root, port: await getFreePort() }).catch(() => undefined);
      return root;
    })();
    lane.ready = ready.catch(() => undefined);
    return ready;
  }

  /** Close the run's lane: stop its dev server and remove its worktree. Its commits stay on its ref. Never throws. */
  private async closeLane(e: Entry): Promise<void> {
    const lane = e.lane!;
    await lane.ready;
    await lane.server?.stop().catch(() => undefined);
    lane.server = undefined;
    await removeLane(this.root, lane.dir).catch(() => undefined);
    lane.closed = true;
  }

  private async drive(e: Entry): Promise<void> {
    const { run } = e;
    try {
      const s = await this.opts.session();
      if (e.over) return;
      run.sessionId = s.id;
      const cur = s.checkpoints[s.cur];
      if (!cur) throw new Error("The session has no current checkpoint.");
      run.base = cur.sha;
      if (e.lane) {
        await this.openLane(e, cur.sha);
        if (e.over) return;
      }
      const root = this.rootOf(e);
      // A hand edit not yet on a checkpoint, or an untracked file, is part of where the run starts.
      const { top, prefix } = await repoPaths(root);
      e.start = await diskTree(
        top,
        cur.sha,
        run.scope.files.map((f) => prefix + f),
      );
      if (e.over) return;
      this.leases.renew(run.id);
      this.changed(e);

      const ctx: RunContext = {
        id: run.id,
        root,
        base: cur.sha,
        signal: e.controller.signal,
        heartbeat: () => void this.heartbeat(run.id),
        commit: async (summary, usage) => {
          const sha = await this.commitStep(e, summary);
          if (usage) {
            run.usage = addUsage(run.usage, usage);
            this.changed(e);
            this.stopAtBudget(e);
          }
          return sha;
        },
        ask: (q) => this.ask(run.id, q),
        record: () => this.snapshot(e),
      };
      let result: RunWorkResult | void = undefined;
      let failed: { err: unknown } | undefined;
      let triedFix = false;
      try {
        result = await raceAbort(e.req.work(ctx), e.controller.signal);
      } catch (err) {
        failed = { err };
      }
      // The agent tries one fix itself first (RN-10), on the broken files as they are.
      if (failed && e.req.fix && !e.over) {
        triedFix = true;
        const attempt: RunFixAttempt = { step: e.steps + 1, error: failureError(failed.err) };
        try {
          result = await raceAbort(e.req.fix(ctx, attempt), e.controller.signal);
          failed = undefined;
        } catch (err) {
          failed = { err };
        }
      }
      if (failed) {
        if (e.over) return;
        const { err } = failed;
        // The step it was on is held back (RN-10): the session stays where it was, and so do its files. Its lease is
        // kept until they are put back, so no other run commits the broken files from disk.
        let error = errorMessage(err);
        let heldStep: string | undefined;
        try {
          heldStep = await this.holdBack(e);
        } catch (holdErr) {
          error += ` Its files could not be put back as they were: ${errorMessage(holdErr)}`;
        }
        if (e.over) return;
        this.end(e, "failed", { error, failure: failureOf(e, err, triedFix, heldStep), ...(heldStep ? { heldStep } : {}) });
        return;
      }
      if (e.over) return;
      // `work`'s usage is the run's total; a fix's is only its own share, so it adds up.
      if (result?.usage) run.usage = triedFix ? addUsage(run.usage, result.usage) : result.usage;
      await this.commitStep(e, result?.summary);
      if (e.over || this.stopAtBudget(e)) return;
      if (e.lane) {
        // Done working in its lane: it lands once the holder's lease is released.
        await raceAbort(
          new Promise<void>((go) => {
            e.landWait = go;
            this.pump();
          }),
          e.controller.signal,
        );
        if (e.over) return;
      }
      run.state = "landing";
      this.leases.renew(run.id);
      this.changed(e);
      await this.serialLand(e, result ?? {});
    } catch (err) {
      if (e.over) return;
      this.end(e, "failed", { error: errorMessage(err) });
    }
  }

  /** A step on the run's ref: the parent's tree with the run's files as they are on disk. */
  private async commitStep(e: Entry, summary?: string): Promise<string | undefined> {
    if (e.over) throw new RunEnded(e.run.state);
    const { run } = e;
    if (!run.base) throw new Error("The run has not started.");
    this.heartbeat(run.id); // committing is a sign of life: the git work below must not outlast the lease
    const parent = run.head ?? run.base;
    const { top, prefix } = await repoPaths(this.rootOf(e));
    const tree = await diskTree(
      top,
      parent,
      run.scope.files.map((f) => prefix + f),
    );
    if (e.over) throw new RunEnded(e.run.state);
    if (tree === (await text(top, ["rev-parse", `${parent}^{tree}`]))) return undefined;
    const n = e.steps + 1;
    const message = `inspa run ${run.id}: step ${n}${summary ? ` - ${summary.split("\n")[0]!.slice(0, 200)}` : ""}\n`;
    const sha = await text(top, ["commit-tree", tree, "-p", parent], { env: IDENTITY, input: message });
    if (e.over) throw new RunEnded(e.run.state);
    // Compare-and-swap: only the run moves its ref, one step at a time.
    await git(top, run.head ? ["update-ref", runRef(run.id), sha, run.head] : ["update-ref", runRef(run.id), sha, ""]);
    e.steps = n;
    run.head = sha;
    this.heartbeat(run.id);
    this.changed(e);
    return sha;
  }

  /**
   * Hold a failed step back (RN-10): its leased files as they are on disk become a commit on {@link heldStepRef} (on
   * top of the run's last good step), and the files go back to that last good step: its head, else its base. A file
   * the last good step does not have is removed. Returns the held step's sha, or nothing when the step changed nothing.
   */
  private async holdBack(e: Entry): Promise<string | undefined> {
    const { run } = e;
    if (!run.base) return undefined;
    const parent = run.head ?? run.base;
    this.leases.renew(run.id); // putting the files back must not outlast the lease
    const root = this.rootOf(e); // a lane run puts back its lane's files, never the holder's in the main tree
    const { top, prefix } = await repoPaths(root);
    // The last good step: its head, else the files as they were on disk when it started (never just the checkpoint,
    // which would undo a hand edit made before the run).
    const good = run.head ? await text(top, ["rev-parse", `${run.head}^{tree}`]) : (e.start ?? (await text(top, ["rev-parse", `${run.base}^{tree}`])));
    const tree = await diskTree(
      top,
      parent,
      run.scope.files.map((f) => prefix + f),
    );
    if (tree === good) return undefined;
    const message = `inspa run ${run.id}: step ${e.steps + 1} held back, it failed\n`;
    const sha = await text(top, ["commit-tree", tree, "-p", parent], { env: IDENTITY, input: message });
    await git(top, ["update-ref", heldStepRef(run.id), sha]);
    for (const f of run.scope.files) {
      const file = join(root, f);
      const was = await git(top, ["cat-file", "blob", `${good}:${prefix}${f}`], { ok: [0, 128] });
      const now = await readFile(file).catch(() => undefined);
      if (was.code !== 0) {
        if (now !== undefined) await rm(file, { force: true });
      } else if (!now?.equals(was.raw)) {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, was.raw);
      }
    }
    return sha;
  }

  /** One landing at a time, across runs. */
  private serialLand(e: Entry, result: RunWorkResult): Promise<void> {
    const next = this.landing.then(() => this.land(e, result));
    this.landing = next.catch(() => undefined);
    return next;
  }

  private async land(e: Entry, result: RunWorkResult): Promise<void> {
    const { run } = e;
    if (e.over) return;
    if (!run.head) {
      this.end(e, "landed"); // nothing changed: nothing to land
      return;
    }
    const s = await this.opts.session();
    if (s.id !== run.sessionId) throw new Error(`The session changed while the run went (${run.sessionId} → ${s.id}); its steps are on ${runRef(run.id)}.`);
    const { top, prefix } = await repoPaths(this.root);
    const step: CheckpointInput = {
      kind: "prompt",
      prompt: run.prompt,
      author: { ...run.author },
      ...(run.targets[0] ? { src: run.targets[0] } : {}),
      ...(result.summary ? { summary: result.summary } : {}),
      ...(run.usage ? { usage: run.usage } : {}),
      ...result.step,
    };
    for (let attempt = 0; attempt < LAND_ATTEMPTS; attempt++) {
      const tip = s.checkpoints[s.cur]!.sha;
      if (e.lane) {
        // A lane's files reach the main tree by being written over it: a hand edit there not yet on a step would be
        // lost, so it is a conflict instead (never a silent overwrite).
        const files = run.scope.files.map((f) => prefix + f);
        if ((await diskTree(top, tip, files)) !== (await text(top, ["rev-parse", `${tip}^{tree}`]))) {
          this.end(e, "conflict", {
            conflict: { files: [...run.scope.files] },
            error: "A file it changed was edited in the project since; both versions are kept.",
          });
          return;
        }
      }
      let sha: string;
      let how: "fast-forward" | "merge";
      if (tip === run.base) {
        sha = run.head;
        how = "fast-forward";
      } else {
        const m = await threeWay(top, run.base!, tip, run.head);
        if ("conflict" in m) {
          const files = [...new Set(m.conflict)].map((p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p)).sort();
          // The card is a courtesy: when it cannot be built, the run still ends in conflict, never failed.
          const merge = await this.mergeCard(e, s, top, prefix, tip, files).catch(() => undefined);
          this.end(e, "conflict", { conflict: { files }, ...(merge ? { merge } : {}) });
          return;
        }
        sha = await text(top, ["commit-tree", m.tree, "-p", tip, "-p", run.head], { env: IDENTITY, input: `inspa run ${run.id}: land\n` });
        how = "merge";
      }
      if (e.over) return;
      try {
        await recordCheckpoint(s, step, sha, tip);
      } catch (err) {
        if (err instanceof SessionMovedError) continue;
        throw err;
      }
      // A lane's run wrote its files in its worktree: they reach the main tree as they landed, under its lease.
      if (e.lane) await this.writeLanded(top, prefix, run.scope.files, sha);
      this.end(e, "landed", { landed: { step: s.cur, sha: s.checkpoints[s.cur]!.sha, how } });
      return;
    }
    throw new Error(`The session kept moving while the run landed; its steps are on ${runRef(run.id)}.`);
  }

  /** `files` (root-relative) into the main tree as they are in commit `sha`: written, or removed when it has none. */
  private async writeLanded(top: string, prefix: string, files: string[], sha: string): Promise<void> {
    for (const f of files) {
      const file = join(this.root, f);
      const blob = await git(top, ["cat-file", "blob", `${sha}:${prefix}${f}`], { ok: [0, 128] });
      if (blob.code !== 0) await rm(file, { force: true });
      else {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, blob.raw);
      }
    }
  }

  /** Where the run writes its files: its lane's app root, else the project root. */
  private rootOf(e: Entry): string {
    return e.lane?.root ?? this.root;
  }

  /**
   * The merge card of a run that ended in conflict (RN-7): the element in the run's target file (else the first
   * file that clashed), as the run has it (`ours`) and as the session has it (`theirs`), with whose change each is.
   */
  private async mergeCard(e: Entry, s: Session, top: string, prefix: string, tip: string, files: string[]): Promise<RunMerge | undefined> {
    const { run } = e;
    const target = run.targets[0];
    const file = files.find((f) => target?.startsWith(`${f}:`)) ?? files[0];
    if (!file || !run.base || !run.head) return undefined;
    const path = prefix + file;
    const read = async (sha: string) => {
      const r = await git(top, ["cat-file", "blob", `${sha}:${path}`], { ok: [0, 128] });
      return r.code === 0 ? r.out : undefined;
    };
    const texts = { base: await read(run.base), ours: await read(run.head), theirs: await read(tip) };
    const { element, ours, theirs } = mergeSnippets(file, texts, target);
    // Whose the session's version is: the latest step since the run's base that changed the file. Leases keep other
    // runs of this scheduler off the run's files, so it is a hand edit, a direct write or an edit made outside it.
    let by: CheckpointInput["author"];
    let after = texts.theirs;
    for (let k = s.cur; k > 0 && s.checkpoints[k]!.sha !== run.base; k--) {
      const before = await read(s.checkpoints[k - 1]!.sha);
      if (before !== after) {
        by = s.checkpoints[k]!.author;
        break;
      }
      after = before;
    }
    return {
      element,
      ours: { who: whose(run.author.person, "This run's"), runId: run.id, ...ours },
      theirs: { who: whose(by?.person, by?.agent ? "Another agent's" : "The session's"), ...theirs },
    };
  }
}

/**
 * The three-way merge of `ours` and `theirs` from `base`: a tree, or the repo paths that conflict. It works on every
 * git the product supports (`MIN_GIT_VERSION` in packages/cli/src/launcher/git-preflight.ts, 2.23):
 * - When `base` is an ancestor of `ours`, `git merge-tree --write-tree` (git 2.38) without `--merge-base` (git 2.40,
 *   newer than stock macOS git 2.39.5): `theirs` is the run's commits on `base`, so git finds `base` as the merge base.
 * - Otherwise (the session was undone behind the run's base), or on a git older than 2.38 (merge-tree exits 129 on
 *   `--write-tree`), a tree-level merge with `read-tree -m` into a temporary index from the explicit `base`. Leases
 *   keep two runs off the same file, so a tree-level merge is enough for runs; a file both sides changed differently
 *   (a hand edit under a run's lease) is a conflict there, where merge-tree would try a content merge.
 */
async function threeWay(top: string, base: string, ours: string, theirs: string): Promise<{ tree: string } | { conflict: string[] }> {
  const ancestor = await git(top, ["merge-base", "--is-ancestor", base, ours], { ok: [0, 1] });
  if (ancestor.code === 0) {
    const r = await git(top, ["merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs], { ok: [0, 1, 129] });
    if (r.code !== 129) {
      const [tree = "", ...rest] = r.out.split("\n");
      if (r.code === 1) return { conflict: rest.map((l) => l.trim()).filter(Boolean) };
      return { tree: tree.trim() };
    }
  }
  const dir = await mkdtemp(join(tmpdir(), "inspa-land-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    await git(top, ["read-tree", "-i", "-m", "--aggressive", base, ours, theirs], { env });
    const unmerged = await git(top, ["ls-files", "-u", "-z"], { env });
    // `<mode> <sha> <stage>\t<path>`, one per stage of each unmerged path.
    const conflict = unmerged.out
      .split("\0")
      .filter(Boolean)
      .map((l) => l.slice(l.indexOf("\t") + 1));
    if (conflict.length) return { conflict };
    return { tree: await text(top, ["write-tree"], { env }) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Remove a lane's worktree (and its mark). Its commits stay on its ref. */
async function removeLane(root: string, dir: string): Promise<void> {
  const { top } = await repoPaths(root);
  const removed = existsSync(dir) && (await git(top, ["worktree", "remove", "--force", dir], { ok: [0, 128] })).code === 0;
  if (!removed) {
    await rm(dir, { recursive: true, force: true });
    await git(top, ["worktree", "prune"], { ok: [0, 128] });
  }
  await rm(dir + LANE_MARK, { force: true });
}

/**
 * Remove the lanes a crashed daemon left under `<root>/.inspa/worktrees/` (only folders marked as lanes: never a
 * compare-base or option worktree). Their commits stay on their refs. The lanes it removed, by run id.
 */
export async function cleanupLanes(root: string): Promise<string[]> {
  const dir = join(resolve(root), SCRATCH_DIR, "worktrees");
  const names = await readdir(dir).catch(() => [] as string[]);
  const ids = names.filter((n) => n.endsWith(LANE_MARK)).map((n) => n.slice(0, -LANE_MARK.length));
  for (const id of ids) await removeLane(root, join(dir, id));
  return ids;
}

/** `parent`'s tree with `paths` (repo-relative) as they are on disk, written to the object store; its sha. */
async function diskTree(top: string, parent: string, paths: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "inspa-run-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    await git(top, ["read-tree", parent], { env });
    // `--add --remove`: new files join, files the run deleted leave; git-ignored files are taken too (drafts).
    await git(top, ["update-index", "--add", "--remove", "-z", "--stdin"], { env, input: paths.join("\0") + "\0" });
    return await text(top, ["write-tree"], { env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A thrown error as the failure card shows it. */
function failureError(err: unknown): RunFailure["error"] {
  const message = errorMessage(err).trim().slice(0, 2000) || "The agent's step failed.";
  const kind = err instanceof Error && err.name && err.name !== "Error" ? err.name : undefined;
  return { ...(kind ? { kind } : {}), message };
}

/** The failure card of a run whose work (and its one fix, when it has one) threw: the step after its last commit, and what the designer may pick. */
function failureOf(e: Entry, err: unknown, triedFix: boolean, heldStep?: string): RunFailure {
  return {
    step: e.steps + 1,
    error: failureError(err),
    triedFix,
    choices: e.steps > 0 ? ["fix", "undo-step", "retry-from-last-good"] : ["fix", "undo-step"],
    ...(heldStep ? { ref: heldStepRef(e.run.id) } : {}),
  };
}

/** A question as the card can show it (`RunQuestionSchema`), or a throw saying why not. */
function checkQuestion(q: RunQuestionInput): RunQuestion {
  const parsed = RunQuestionSchema.safeParse({ ...q, questionId: q.questionId ?? `q-${randomUUID()}` });
  if (!parsed.success) {
    const why = parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
    throw new Error(`Not a question the card can show (${why}).`);
  }
  const { questionId, text, quickAnswers, target } = parsed.data;
  return { questionId, text, ...(quickAnswers?.length ? { quickAnswers } : {}), ...(target ? { target } : {}) };
}

/** `p`, or a rejection as soon as `signal` aborts (the work may never settle: a hung agent). */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((ok, fail) => {
    const onAbort = () => fail(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        ok(v);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        fail(err);
      },
    );
  });
}

/** Two usages summed (the provider `a+b` when they differ). */
function addUsage(a: AgentUsage | undefined, b: AgentUsage): AgentUsage {
  if (!a) return { ...b };
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  const out: AgentUsage = { provider: a.provider === b.provider ? a.provider : `${a.provider}+${b.provider}` };
  if (a.model !== undefined && a.model === b.model) out.model = a.model;
  const input = sum(a.inputTokens, b.inputTokens);
  const output = sum(a.outputTokens, b.outputTokens);
  const cost = sum(a.costUsd, b.costUsd);
  if (input !== undefined) out.inputTokens = input;
  if (output !== undefined) out.outputTokens = output;
  if (cost !== undefined) out.costUsd = cost;
  return out;
}

export function isRunEnded(state: RunState): boolean {
  return ENDED.includes(state);
}
