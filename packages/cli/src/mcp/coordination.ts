/**
 * Scope coordination for MCP clients (#199, master doc › AG-Runtime "MCP tools agents get for working together"):
 * an agent started outside inspa takes part like a run inspa started. Its first `claim_scope` gives it an external
 * run on the run scheduler (`author.agent` = its MCP client name) holding a write lease on the files it named; the
 * lease id is the run id. The run is `heartbeat: "manual"`: it stays alive only while the client calls tools (every
 * call renews its leases, {@link ScopeCoordinator.touch}), and its lease expires 30 s after the last one (the
 * scheduler's `leaseTtlMs`), the run ending `failed` with whatever it committed kept on its ref.
 *
 * `release_scope` ends the run's work: the scheduler records the leased files as they are on disk as the run's step
 * and lands it like any run, then starts the next queued one. A claim that overlaps a held lease is `queued`, naming
 * the holder; asking again with the same files says how it stands now. Locked elements are refused before anything
 * is leased.
 *
 * `ask_designer` and `post_comment` (master doc › AG-Runtime) reach the editor as events through `onEvent`:
 * `question.asked` puts a card on the canvas and the call waits until the designer's `questions.answer` comes back
 * ({@link ScopeCoordinator.answer}); `comment.created` pins a comment to an element. While a question waits, the
 * asking client's leases are kept alive: it is waiting on the designer, not dead.
 */
import { readAgentControls, type RunRecord, type RunScheduler } from "@inspa/core";
import {
  type AgentComment,
  type AgentQuestion,
  AnswerQuestionRequestSchema,
  type ClaimScopeOutput,
  type CoordinationEvent,
  type ListedRun,
  type RunProgress,
} from "@inspa/protocol";

export interface ScopeCoordinatorOptions {
  /** Project root: where the locks (`.inspa/controls.json`) are read. */
  root: string;
  /** The scheduler the daemon runs every run on. */
  scheduler: RunScheduler;
  /** Every `report_progress`, for the Runs dock. */
  onProgress?: (runId: string, progress: RunProgress) => void;
  /** `question.*` and `comment.*` events, for the editor (and the daemon's event socket). */
  onEvent?: (event: CoordinationEvent) => void;
  /** Keep a comment where the designer reads comments; answers with its id there. A throw refuses the comment. */
  saveComment?: (comment: { client: string; elementId: string; body: string }) => Promise<string>;
  /** How often a waiting `ask_designer` renews its client's leases (ms). Default 5 s, well inside the 30 s expiry. */
  keepAliveMs?: number;
  /** Clock for question and comment times (tests). */
  now?: () => number;
}

/** A client without a name in `initialize` is still someone. */
export const UNNAMED_CLIENT = "mcp-client";

interface Waiting {
  question: AgentQuestion;
  resolve: (answer: string | undefined) => void;
}

interface External {
  client: string;
  files: string[];
  release: () => void;
}

const GOING: readonly RunRecord["state"][] = ["running", "waiting", "landing"];
const ENDED: readonly RunRecord["state"][] = ["landed", "conflict", "failed", "stopped"];

export class ScopeCoordinator {
  private readonly externals = new Map<string, External>();
  private readonly progress = new Map<string, RunProgress>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly comments: AgentComment[] = [];
  private seq = 0;

  constructor(private readonly opts: ScopeCoordinatorOptions) {}

  /** Ask for a write lease on `files` (and the `elements` in them) for `client`. */
  claim(client: string | undefined, files: string[], elements: string[] = []): ClaimScopeOutput {
    const who = client || UNNAMED_CLIENT;
    const locks = new Set(readAgentControls(this.opts.root).locks);
    const locked = elements.filter((e) => locks.has(lineOf(e)));
    if (locked.length) {
      return {
        status: "refused",
        reason: `${locked.length === 1 ? "That element is" : "Those elements are"} locked from agents. Ask the designer to unlock it in Inspa.`,
        locked,
      };
    }
    const wanted = [...new Set(files)].sort();
    // Asking again for the same files: how that claim stands now.
    for (const [id, ext] of this.externals) {
      if (ext.client !== who || !sameFiles(ext.files, wanted)) continue;
      const run = this.opts.scheduler.get(id);
      if (run && !ENDED.includes(run.state)) return this.answer(run);
    }
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const handle = this.opts.scheduler.submit({
      author: { agent: who },
      prompt: `${who} (outside Inspa)`,
      targets: elements,
      scope: { files: wanted, elements },
      heartbeat: "manual",
      work: (ctx) =>
        new Promise<void>((done) => {
          void released.then(done);
          ctx.signal.addEventListener("abort", () => done(), { once: true });
        }),
    });
    this.externals.set(handle.id, { client: who, files: wanted, release });
    return this.answer(handle.record());
  }

  /** Give a lease back: a running one lands its work, a queued one is cancelled. Only its own client may. */
  release(client: string | undefined, leaseId: string): { ok: true; state: RunRecord["state"] } | { ok: false; error: string } {
    const ext = this.externals.get(leaseId);
    if (!ext) return { ok: false, error: `No lease ${leaseId}.` };
    if (ext.client !== (client || UNNAMED_CLIENT)) return { ok: false, error: `Lease ${leaseId} is ${ext.client}'s, not yours.` };
    const run = this.opts.scheduler.get(leaseId);
    if (!run || ENDED.includes(run.state)) return { ok: true, state: run?.state ?? "stopped" };
    if (run.state === "queued") this.opts.scheduler.cancel(leaseId);
    else ext.release();
    return { ok: true, state: this.opts.scheduler.get(leaseId)?.state ?? run.state };
  }

  /** A sign of life from `client` (any tool call): renew every lease its running runs hold. */
  touch(client: string | undefined): void {
    const who = client || UNNAMED_CLIENT;
    for (const [id, ext] of this.externals) if (ext.client === who) this.opts.scheduler.heartbeat(id);
  }

  /** `report_progress`: remember it, pass it on, renew the lease. False when the run is not this client's. */
  report(client: string | undefined, runId: string, progress: RunProgress): boolean {
    const ext = this.externals.get(runId);
    if (!ext || ext.client !== (client || UNNAMED_CLIENT)) return false;
    this.opts.scheduler.heartbeat(runId);
    this.progress.set(runId, progress);
    this.opts.onProgress?.(runId, progress);
    return true;
  }

  /** Every run the scheduler knows, inspa's and external ones, with owner, agent, scope and state. */
  list(): ListedRun[] {
    return this.opts.scheduler.list().map((r) => ({
      runId: r.id,
      ...(r.author.person ? { owner: r.author.person } : {}),
      agent: r.author.agent,
      scope: { files: r.scope.files, elements: r.scope.elements },
      state: r.state,
      external: this.externals.has(r.id),
      ...(this.progress.has(r.id) ? { progress: this.progress.get(r.id) } : {}),
    }));
  }

  /**
   * `ask_designer`: send `question.asked` and wait for the designer's answer (`undefined` when `signal` aborts first,
   * e.g. the client went away). The client's going run, if any, is the question's `runId`.
   */
  ask(client: string | undefined, input: { question: string; options?: string[]; elementId?: string }, signal?: AbortSignal): Promise<string | undefined> {
    const who = client || UNNAMED_CLIENT;
    const runId = this.runOf(who);
    const question: AgentQuestion = {
      id: this.nextId("q"),
      agent: who,
      ...(runId ? { runId } : {}),
      question: input.question,
      ...(input.options?.length ? { options: input.options } : {}),
      ...(input.elementId ? { elementId: input.elementId } : {}),
      at: this.now(),
    };
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise<string | undefined>((resolve) => {
      const keepAlive = setInterval(() => this.touch(who), this.opts.keepAliveMs ?? 5_000);
      const settle = (answer: string | undefined) => {
        clearInterval(keepAlive);
        signal?.removeEventListener("abort", onAbort);
        this.waiting.delete(question.id);
        resolve(answer);
      };
      const onAbort = () => {
        settle(undefined);
        this.opts.onEvent?.({ type: "question.answered", questionId: question.id });
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.set(question.id, { question, resolve: settle });
      this.opts.onEvent?.({ type: "question.asked", question });
    });
  }

  /** `questions.answer`: the waiting `ask_designer` call returns `answer`. False when no such question is waiting. */
  answerQuestion(questionId: string, answer: string): boolean {
    const w = this.waiting.get(questionId);
    if (!w) return false;
    w.resolve(answer);
    this.opts.onEvent?.({ type: "question.answered", questionId, answer });
    return true;
  }

  /** The questions waiting on the designer now, oldest first (for an editor that opened after they were asked). */
  questions(): AgentQuestion[] {
    return [...this.waiting.values()].map((w) => w.question);
  }

  /** `post_comment`: pin `body` to `elementId`, keep it and send `comment.created`. Also renews the client's leases. */
  async comment(client: string | undefined, elementId: string, body: string): Promise<AgentComment> {
    const who = client || UNNAMED_CLIENT;
    const id = (await this.opts.saveComment?.({ client: who, elementId, body })) ?? this.nextId("c");
    const runId = this.runOf(who);
    const comment: AgentComment = { id, agent: who, ...(runId ? { runId } : {}), elementId, body, at: this.now() };
    this.comments.push(comment);
    this.opts.onEvent?.({ type: "comment.created", comment });
    return comment;
  }

  /** Every comment agents pinned, oldest first. */
  listComments(): AgentComment[] {
    return [...this.comments];
  }

  /** The client's going (or queued) external run: the one its questions and comments belong to. */
  private runOf(who: string): string | undefined {
    for (const [id, ext] of this.externals) {
      if (ext.client !== who) continue;
      const run = this.opts.scheduler.get(id);
      if (run && !ENDED.includes(run.state)) return id;
    }
    return undefined;
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.now().toString(36)}-${this.seq}`;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private answer(run: RunRecord): ClaimScopeOutput {
    if (run.state === "queued") return { status: "queued", leaseId: run.id, holder: this.holderOf(run) };
    return { status: "granted", leaseId: run.id };
  }

  /** Who holds a lease overlapping `run`'s files: a going run's agent, else the first queued run ahead of it. */
  private holderOf(run: RunRecord): string {
    const files = new Set(run.scope.files);
    const others = this.opts.scheduler.list().filter((r) => r.id !== run.id && r.scope.files.some((f) => files.has(f)));
    const holder = others.find((r) => GOING.includes(r.state)) ?? others.find((r) => r.state === "queued");
    return holder?.author.agent ?? "another run";
  }
}

/** `file:line[:col]` → `file:line`, the shape locks are kept in. */
function lineOf(element: string): string {
  const m = /^(.+?:\d+)(?::\d+)?$/.exec(element);
  return m ? m[1]! : element;
}

function sameFiles(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((f, i) => f === b[i]);
}

/**
 * The `questions.answer` command (`@inspa/protocol` `answerQuestionCommand`) on a coordinator: the body checked against
 * its request schema, then the waiting `ask_designer` call answered. The daemon's route serves this as it is.
 */
export function answerQuestionCommandHandler(
  coordinator: ScopeCoordinator,
  body: unknown,
): { status: 200; body: { ok: true; questionId: string } } | { status: 400 | 404; body: { error: string; reason: string } } {
  const parsed = AnswerQuestionRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: { error: parsed.error.issues[0]?.message ?? "invalid request", reason: "invalid-request" } };
  const { questionId, answer } = parsed.data;
  if (!coordinator.answerQuestion(questionId, answer)) return { status: 404, body: { error: `No question ${questionId} is waiting.`, reason: "not-found" } };
  return { status: 200, body: { ok: true, questionId } };
}
